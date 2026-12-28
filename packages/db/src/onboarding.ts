import { getMasterData, InvalidMasterDataError } from './auth.js';
import type { Tx } from './db.js';

// Guided tour and onboarding checklist (migration 0022). Every tick is read from the data itself; only "the number
// ranges are fine as they are" and "do not show this again" are stored, because nothing else knows them.

/** Has the user of the transaction seen (or closed) the tour? */
export async function tourDone(tx: Tx): Promise<boolean> {
  const r = await tx.query<{ done: boolean }>('SELECT app.tour_done() AS done');
  return r.rows[0]?.done !== false;
}

export async function finishTour(tx: Tx): Promise<void> {
  await tx.query('SELECT app.finish_tour()');
}

export interface TourExamples {
  /** An invoice that waits for its review. */
  readonly reviewId: string | null;
  /** A finalized invoice (380) with its files. */
  readonly finalizedId: string | null;
  /** A received invoice whose bank details changed, or else any received one. */
  readonly incomingId: string | null;
}

/** Documents of the current company the tour can point at. */
export async function tourExamples(tx: Tx): Promise<TourExamples> {
  const r = await tx.query<{
    review: string | null;
    final: string | null;
    incoming: string | null;
  }>(
    `SELECT (SELECT id FROM invoices WHERE status = 'in_review' AND source_document_id IS NOT NULL
              ORDER BY created_at LIMIT 1) AS review,
            (SELECT id FROM invoices WHERE status IN ('finalized', 'sent') AND document_type = '380'
              ORDER BY (artifacts_status = 'ready') DESC, created_at LIMIT 1) AS final,
            (SELECT id FROM incoming_invoices ORDER BY bank_warning DESC, received_at DESC LIMIT 1) AS incoming`,
  );
  const row = r.rows[0];
  return {
    reviewId: row?.review ?? null,
    finalizedId: row?.final ?? null,
    incomingId: row?.incoming ?? null,
  };
}

export interface OnboardingState {
  readonly masterData: boolean;
  /** Changed, confirmed as they are, or already in use. */
  readonly numbers: boolean;
  readonly customer: boolean;
  readonly finalized: boolean;
  /** A second person, or an open invitation (which only owners can see). */
  readonly team: boolean;
  /** The current user closed the checklist of this company. */
  readonly dismissed: boolean;
}

export async function onboardingState(tx: Tx): Promise<OnboardingState> {
  const r = await tx.query<Omit<OnboardingState, 'masterData'>>(
    `SELECT EXISTS (SELECT 1 FROM onboarding_marks WHERE kind = 'numbers_confirmed')
              OR EXISTS (SELECT 1 FROM number_range_prefixes)
              OR EXISTS (SELECT 1 FROM number_range_starts)
              OR EXISTS (SELECT 1 FROM invoice_counters) AS numbers,
            EXISTS (SELECT 1 FROM customers) AS customer,
            EXISTS (SELECT 1 FROM invoices WHERE document_type = '380' AND invoice_number IS NOT NULL) AS finalized,
            (SELECT count(*) FROM memberships) > 1
              OR EXISTS (SELECT 1 FROM invites WHERE accepted_at IS NULL AND expires_at > now()) AS team,
            EXISTS (SELECT 1 FROM onboarding_marks
                     WHERE kind = 'dismissed' AND user_id = app.current_user_id()) AS dismissed`,
  );
  const row = r.rows[0];
  return {
    masterData: await hasMasterData(tx),
    numbers: row?.numbers === true,
    customer: row?.customer === true,
    finalized: row?.finalized === true,
    team: row?.team === true,
    dismissed: row?.dismissed === true,
  };
}

/** Complete means: what finalizing needs. Stored data that no longer matches the contract is not. */
async function hasMasterData(tx: Tx): Promise<boolean> {
  try {
    return (await getMasterData(tx)) !== null;
  } catch (error) {
    if (error instanceof InvalidMasterDataError) return false;
    throw error;
  }
}

/** Idempotent. `numbers_confirmed` is for owners; the database refuses anybody else (42501). */
export async function markOnboarding(
  tx: Tx,
  kind: 'numbers_confirmed' | 'dismissed',
): Promise<void> {
  await tx.query(
    `INSERT INTO onboarding_marks (tenant_id, user_id, kind)
     VALUES (app.current_tenant_id(), app.current_user_id(), $1) ON CONFLICT DO NOTHING`,
    [kind],
  );
}
