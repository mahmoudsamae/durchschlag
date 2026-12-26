import { fileUrlSecret, signFileToken } from '../intake/signing';

// Signed URLs for the files of a received invoice (ADR-0021), made on demand like the other downloads. The kind is
// part of what is signed: a link to the XML opens nothing else.

export const INCOMING_FILE_KINDS = ['original', 'xml', 'report'] as const;
export type IncomingFileKind = (typeof INCOMING_FILE_KINDS)[number];

export function incomingFileUrl(
  tenantId: string,
  incomingId: string,
  kind: IncomingFileKind,
): string {
  const token = signFileToken(
    fileUrlSecret(),
    { tenantId, documentId: incomingId },
    Math.floor(Date.now() / 1000),
    undefined,
    `incoming-${kind}`,
  );
  return `/api/incoming/files/${incomingId}/${kind}?e=${String(token.expires)}&s=${token.signature}`;
}
