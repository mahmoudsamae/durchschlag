import { fileUrl, fileUrlSecret, signFileToken } from '../intake/signing';

// Signed URLs for a real company's files (ADR-0013, ADR-0017). Short lived (5 minutes) and made on demand: the page
// never embeds a download link that could be copied around; a click asks the server for a fresh one. The tenant is
// not in the URL: each route verifies against the tenant of the request's session.

const now = (): number => Math.floor(Date.now() / 1000);

export const DOCUMENT_ROUTE = '/api/invoices/files';
export const ARTIFACT_ROUTE = '/api/invoices/artifacts';
export const EXPORT_ROUTE = '/api/invoices/exports';

/** The review PDF of an uploaded document. */
export const documentUrl = (tenantId: string, documentId: string): string =>
  fileUrl(signFileToken(fileUrlSecret(), { tenantId, documentId }, now()), DOCUMENT_ROUTE);

/** A final XML or PDF of a finalized invoice. A token of this scope opens nothing else. */
export const artifactUrl = (tenantId: string, artifactId: string): string =>
  fileUrl(
    signFileToken(
      fileUrlSecret(),
      { tenantId, documentId: artifactId },
      now(),
      undefined,
      'artifact',
    ),
    ARTIFACT_ROUTE,
  );

/** A finished export file. A token of this scope opens nothing else. */
export const exportUrl = (tenantId: string, exportId: string): string =>
  fileUrl(
    signFileToken(fileUrlSecret(), { tenantId, documentId: exportId }, now(), undefined, 'export'),
    EXPORT_ROUTE,
  );
