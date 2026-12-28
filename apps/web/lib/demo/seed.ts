import { createHash } from 'node:crypto';

import { DEMO_LIMITS, germanToday } from '@durchschlag/core';
import {
  createCustomer,
  demoSandbox,
  finishDemoSeed,
  getIncomingFile,
  getInvoice,
  getMasterData,
  type InvoiceRecord,
  intakeInvoiceOf,
  saveMasterData,
  takeSeedSlot,
  type Tx,
} from '@durchschlag/db';

import type { Member } from '../auth/context';
import { acceptIncoming } from '../incoming/upload';
import { acceptUpload, type IntakeDeps } from '../intake/service';
import { confirmReviewCommand, finalizeCommand, stornoCommand } from '../invoices/commands';
import { tenantSubject } from '../invoices/subject';
import { formFromDemo } from '../review/model';
import {
  DEMO_CUSTOMERS,
  DEMO_FINALIZED,
  DEMO_MASTER,
  DEMO_STORNO_REASON,
  type DemoFile,
  demoIncoming,
  demoOriginals,
} from './content';

// Filling a sandbox (ADR-0006). Nothing here writes a finished row: files go through the upload, invoices through
// review, validation and finalization, with the visitor's own rights and the ordinary worker jobs.
//
// `advanceDemoSeed` is called again and again by the page that waits. Each call does everything that is possible right
// now and returns; what a job still has to do is left for the next call. Every step looks at the data first, so a call
// that is repeated, interrupted or runs twice at the same time changes nothing a second time.

/** A caller that stops asking loses its place after this long; the next visitor may start. */
const SLOT_SECONDS = 30;
/** After this long the sandbox opens with what is there (a service is down). */
const GIVE_UP_MS = 3 * 60 * 1000;

type InTenant = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export interface SeedProgress {
  /** `waiting`: other sandboxes are being filled. `ready`: done, or nothing to do. */
  readonly state: 'waiting' | 'seeding' | 'ready';
  readonly done: number;
  readonly total: number;
  /** Ended without everything. */
  readonly incomplete: boolean;
}

/** Master data; five invoices readable; three finalized; the cancellation; four sets of files; two received. */
const TOTAL = 1 + 5 + DEMO_FINALIZED + 1 + (DEMO_FINALIZED + 1) + 2;

export async function advanceDemoSeed(
  member: Member,
  deps: IntakeDeps,
  nowMs: number = Date.now(),
): Promise<SeedProgress> {
  const inTenant: InTenant = (fn) => deps.withTenant(fn);
  const { slot, sandbox } = await inTenant(async (tx) => ({
    slot: await takeSeedSlot(tx, SLOT_SECONDS),
    sandbox: await demoSandbox(tx),
  }));
  if (sandbox === null || slot === 'none' || slot === 'ready') {
    return {
      state: 'ready',
      done: TOTAL,
      total: TOTAL,
      incomplete: sandbox?.seedIncomplete === true,
    };
  }
  if (slot === 'waiting') return { state: 'waiting', done: 0, total: TOTAL, incomplete: false };

  const day = germanToday(sandbox.expiresAt.getTime() - DEMO_LIMITS.ttlSeconds * 1000);
  await inTenant(seedCompany);
  let done = 1;
  let broken = false;

  // The spreadsheets, as uploads. Then the worker converts and reads them.
  const documents: string[] = [];
  for (const file of demoOriginals(day)) {
    const id = await put(inTenant, file, () =>
      acceptUpload(deps, body(file), encodeURIComponent(file.name)),
    );
    if (id === null) broken = true;
    else documents.push(id);
  }

  // Received invoices: the second only after the first is recorded, or it would not be a CHANGE of the account.
  const [first, second] = await demoIncoming(day);
  let recorded = true;
  for (const file of [first, second]) {
    if (!recorded) break;
    const id = await put(inTenant, file, () =>
      acceptIncoming(deps, body(file), encodeURIComponent(file.name)),
    );
    const state = id === null ? null : await inTenant((tx) => getIncomingFile(tx, id));
    if (state === null || state.outcome === 'refused') broken = true;
    recorded = state?.outcome === 'recorded';
    if (recorded) done += 1;
  }

  // Review, validation and finalization, in number order: an invoice waits for the one before it.
  const invoices: InvoiceRecord[] = [];
  let previousFinal = true;
  for (const [i, documentId] of documents.entries()) {
    const invoice = await inTenant(async (tx) => {
      const found = await intakeInvoiceOf(tx, documentId);
      if (!found) return null;
      if (i < DEMO_FINALIZED && previousFinal) await stepInvoice(member, tx, found.id);
      return getInvoice(tx, found.id);
    });
    if (invoice && !['uploaded', 'extracting', 'extracted'].includes(invoice.status)) done += 1;
    if (i >= DEMO_FINALIZED) continue;
    previousFinal = invoice?.invoiceNumber != null;
    if (invoice && previousFinal) {
      invoices.push(invoice);
      done += 1;
    }
    if (invoice && isStuck(invoice)) broken = true;
  }

  // The cancellation of the first one. The visitor may have cancelled it already: the same correction is found.
  const original = invoices[0];
  if (invoices.length === DEMO_FINALIZED && original) {
    const correction = await inTenant(async (tx) => {
      const r = await tx.query<{ id: string }>(
        'SELECT id FROM invoices WHERE corrects_invoice_id = $1',
        [original.id],
      );
      const id = r.rows[0]?.id ?? (await stornoCommand(tx, original.id, DEMO_STORNO_REASON));
      await stepInvoice(member, tx, id);
      return getInvoice(tx, id);
    });
    if (correction?.invoiceNumber) {
      invoices.push(correction);
      done += 1;
    }
    if (correction && isStuck(correction)) broken = true;
  }

  done += invoices.filter((i) => i.artifactsStatus === 'ready').length;
  const complete = done === TOTAL;
  if (!complete && !broken && !(await inTenant((tx) => gaveUp(tx, nowMs)))) {
    return { state: 'seeding', done, total: TOTAL, incomplete: false };
  }
  await inTenant((tx) =>
    finishDemoSeed(tx, {
      invoices: invoices.filter((i) => i.documentType === '380').length,
      incomplete: !complete,
    }),
  );
  return { state: 'ready', done, total: TOTAL, incomplete: !complete };
}

const body = (file: DemoFile): ReadableStream<Uint8Array> =>
  new Blob([new Uint8Array(file.bytes)]).stream();

/** Master data and customers in one transaction, once: two calls at the same moment take turns. */
async function seedCompany(tx: Tx): Promise<void> {
  if ((await getMasterData(tx)) !== null) return;
  await tx.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('demo-company:' || app.current_tenant_id()::text, 0))`,
  );
  if ((await getMasterData(tx)) !== null) return;
  await saveMasterData(tx, DEMO_MASTER);
  for (const customer of DEMO_CUSTOMERS) await createCustomer(tx, customer);
}

/** The document of a file, storing the file first if this sandbox does not have it. Null: it was refused. */
async function put(
  inTenant: InTenant,
  file: DemoFile,
  store: () => Promise<{ ok: true; documentId: string } | { ok: false }>,
): Promise<string | null> {
  const sha256 = createHash('sha256').update(file.bytes).digest('hex');
  const known = await inTenant(async (tx) => {
    const r = await tx.query<{ id: string }>('SELECT id FROM documents WHERE sha256 = $1', [
      sha256,
    ]);
    return r.rows[0]?.id;
  });
  if (known !== undefined) return known;
  const stored = await store();
  return stored.ok ? stored.documentId : null;
}

/** The next thing a person would do with the invoice, if there is one: confirm the review, or finalize. */
async function stepInvoice(member: Member, tx: Tx, id: string): Promise<void> {
  const invoice = await getInvoice(tx, id);
  if (invoice?.status === 'in_review') {
    const found = await tenantSubject(member, tx, id);
    if (!found) return;
    const form = formFromDemo(found.subject);
    await confirmReviewCommand(tx, found.subject, {
      ...form,
      customerId: form.customerId || (found.subject.tenant?.suggestion?.id ?? ''),
    });
  } else if (invoice?.status === 'validated') {
    await finalizeCommand(tx, id);
  }
}

/** It will not get further without a person. */
const isStuck = (invoice: InvoiceRecord): boolean =>
  invoice.status === 'failed' ||
  invoice.status === 'validation_failed' ||
  invoice.artifactsStatus === 'failed';

async function gaveUp(tx: Tx, nowMs: number): Promise<boolean> {
  const r = await tx.query<{ at: Date | null }>('SELECT min(created_at) AS at FROM documents');
  const at = r.rows[0]?.at;
  return at != null && nowMs - at.getTime() > GIVE_UP_MS;
}
