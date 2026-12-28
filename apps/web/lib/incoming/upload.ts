import { open } from 'node:fs/promises';

import {
  INCOMING_MAX_XML_BYTES,
  type IncomingRefusalCode,
  INTAKE_LIMITS,
  INTAKE_MIME,
} from '@durchschlag/core';
import { getIncomingFile, registerDocument, registerIncoming } from '@durchschlag/db';

import { checkPdf } from '../intake/pdf';
import { displayName, receiveUpload } from '../intake/receive';
import type { IntakeDeps } from '../intake/service';
import { originalKey } from '../intake/storage';
import { sniff } from '../intake/validate';

// Intake of a received e-invoice (ADR-0021). Same rules as the upload of an invoice to convert (ADR-0013): a byte cap
// while streaming, the type decided by the content, an encrypted PDF refused. The file is kept byte for byte and
// write-once; the database row and the `receive` job are one transaction. Reading the XML is the worker's job: this
// process never parses a received file.

export type IncomingUpload =
  | {
      readonly ok: true;
      readonly documentId: string;
      /** True when this tenant had received the same bytes before. */
      readonly duplicate: boolean;
      /** For a duplicate: when it arrived, and the invoice if there is one already. */
      readonly receivedAt?: string;
      readonly incomingId?: string;
    }
  | { readonly ok: false; readonly code: IncomingRefusalCode };

/** XML by its first bytes: optional BOM and white space, then `<`; or a UTF-16 byte order mark. */
export function looksLikeXml(head: Uint8Array): boolean {
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return true;
  let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
  while (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d) i += 1;
  return head[i] === 0x3c;
}

async function readHead(path: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const head = new Uint8Array(64);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

type Checked =
  | { readonly ok: true; readonly mime: string; readonly activeContent: boolean }
  | { readonly ok: false; readonly code: IncomingRefusalCode };

export async function checkIncomingFile(path: string, size: number): Promise<Checked> {
  const head = await readHead(path);
  if (sniff(head) === 'pdf') {
    const pdf = await checkPdf(path);
    if (pdf.ok) return { ok: true, mime: INTAKE_MIME.pdf, activeContent: pdf.activeContent };
    return { ok: false, code: pdf.code === 'pdf_encrypted' ? 'pdf_encrypted' : 'pdf_malformed' };
  }
  if (!looksLikeXml(head)) return { ok: false, code: 'type_not_allowed' };
  if (size > INCOMING_MAX_XML_BYTES) return { ok: false, code: 'file_too_large' };
  return { ok: true, mime: 'application/xml', activeContent: false };
}

export async function acceptIncoming(
  deps: IntakeDeps,
  body: ReadableStream<Uint8Array> | null,
  fileNameHeader: string | null,
  maxBytes: number = INTAKE_LIMITS.maxUploadBytes,
): Promise<IncomingUpload> {
  const received = await receiveUpload(body, { maxBytes });
  if (!received.ok) return received;
  try {
    const checked = await checkIncomingFile(received.path, received.size);
    if (!checked.ok) return checked;
    const storageKey = originalKey(deps.tenantId, received.sha256);
    await deps.storage.put(storageKey, received.path);
    return await deps.withTenant(async (tx) => {
      const document = await registerDocument(tx, {
        sha256: received.sha256,
        mime: checked.mime,
        sizeBytes: received.size,
        displayName: displayName(fileNameHeader),
        storageKey,
        activeContent: checked.activeContent,
      });
      if (await registerIncoming(tx, document.id)) {
        return { ok: true, documentId: document.id, duplicate: false };
      }
      const file = await getIncomingFile(tx, document.id);
      return {
        ok: true,
        documentId: document.id,
        duplicate: true,
        ...(file ? { receivedAt: file.receivedAt.toISOString() } : {}),
        ...(file?.incomingId ? { incomingId: file.incomingId } : {}),
      };
    });
  } finally {
    await received.cleanup();
  }
}
