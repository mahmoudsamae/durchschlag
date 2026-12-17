import { type HttpError, type HttpOptions, request } from './http.js';

// Client for Gotenberg, route A of ADR-0009: one call renders the HTML with Chromium and the `remediate` stage with
// profile Factur-X embeds the XML as factur-x.xml and produces PDF/A-3b. Gotenberg checks the XML's syntax family,
// not its business rules, so the pipeline sends only XML that KoSIT has already accepted.

export interface GotenbergResult {
  readonly pdf: Uint8Array;
  /** Value of Gotenberg-Remediation-Residual; ADR-0009 requires "0". */
  readonly residual: string | null;
}

export interface GotenbergResponseError {
  readonly kind: 'gotenberg-response';
  readonly status: number;
  readonly message: string;
}

export type GotenbergError = HttpError | GotenbergResponseError;

export interface GotenbergClientOptions extends HttpOptions {
  readonly baseUrl: string;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/**
 * `documentDate` (YYYY-MM-DD, the issue date) becomes the PDF's creation and modification date. Without it Gotenberg
 * stamps the current time, and the same invoice would give different bytes on every render.
 */
export async function renderFacturX(
  html: string,
  xml: string,
  documentDate: string,
  options: GotenbergClientOptions,
): Promise<{ ok: true; value: GotenbergResult } | { ok: false; error: GotenbergError }> {
  const form = new FormData();
  form.append('files', new Blob([html], { type: 'text/html' }), 'index.html');
  form.append('files', new Blob([xml], { type: 'application/xml' }), 'invoice.xml');
  // A4 portrait in inches (Chromium's unit), margins from the template's own CSS.
  form.append('paperWidth', '8.27');
  form.append('paperHeight', '11.7');
  form.append('marginTop', '0');
  form.append('marginBottom', '0');
  form.append('marginLeft', '0');
  form.append('marginRight', '0');
  form.append('printBackground', 'true');
  const pdfDate = `D:${documentDate.replaceAll('-', '')}000000Z`;
  form.append(
    'stages',
    JSON.stringify([
      { op: 'set-metadata', creationDate: pdfDate, modDate: pdfDate },
      // Gotenberg runs remediate after every other stage, so the PDF/A-3b and Factur-X result is what comes back.
      { op: 'remediate', profile: 'Factur-X', xml: 'invoice.xml', level: 'EN 16931' },
    ]),
  );

  const res = await request(
    'gotenberg',
    `${options.baseUrl.replace(/\/$/, '')}/forms/chromium/convert/html`,
    { method: 'POST', body: form },
    { timeoutMs: 60_000, ...options },
  );
  if (!res.ok) return res;
  const { status, body, headers } = res.value;
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'gotenberg-response' as const, status, message },
  });
  if (status !== 200) return fail(`unexpected HTTP ${String(status)}`);
  if (!PDF_MAGIC.every((b, i) => body[i] === b)) return fail('response is not a PDF');
  return {
    ok: true,
    value: { pdf: body, residual: headers.get('Gotenberg-Remediation-Residual') },
  };
}

// --- intake (ADR-0013) ----------------------------------------------------------------------------------------------
// LibreOffice route: an uploaded DOCX or XLSX (already checked by the web app: no macros, no external relationships)
// becomes the PDF a person reviews. Gotenberg runs without internet access (compose.yaml), so a document cannot
// fetch anything while it is converted. The page count is read by Gotenberg as well, so the untrusted PDF object
// graph is parsed only inside the isolated container.

export type OfficeKind = 'docx' | 'xlsx';

/** Converts one DOCX or XLSX to PDF. A 4xx answer means LibreOffice could not convert it (never retried). */
export async function convertOfficeToPdf(
  file: Uint8Array,
  kind: OfficeKind,
  options: GotenbergClientOptions,
): Promise<{ ok: true; value: Uint8Array } | { ok: false; error: GotenbergError }> {
  const form = new FormData();
  // A fixed name: the uploaded name never reaches the converter. The extension tells LibreOffice the filter.
  form.append('files', new Blob([file]), `document.${kind}`);
  const res = await request(
    'gotenberg',
    `${options.baseUrl.replace(/\/$/, '')}/forms/libreoffice/convert`,
    { method: 'POST', body: form },
    { timeoutMs: 60_000, ...options },
  );
  if (!res.ok) return res;
  const { status, body } = res.value;
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'gotenberg-response' as const, status, message },
  });
  if (status !== 200) return fail(`unexpected HTTP ${String(status)}`);
  if (!PDF_MAGIC.every((b, i) => body[i] === b)) return fail('response is not a PDF');
  return { ok: true, value: body };
}

export interface PdfInfo {
  readonly pages: number;
  readonly encrypted: boolean;
}

/** Page count and encryption of a PDF, read by Gotenberg (POST /forms/pdf/info). */
export async function readPdfInfo(
  pdf: Uint8Array,
  options: GotenbergClientOptions,
): Promise<{ ok: true; value: PdfInfo } | { ok: false; error: GotenbergError }> {
  const form = new FormData();
  form.append(
    'files',
    new Blob([pdf], { type: 'application/pdf' }),
    'document.pdf',
  );
  const res = await request(
    'gotenberg',
    `${options.baseUrl.replace(/\/$/, '')}/forms/pdf/info`,
    { method: 'POST', body: form },
    { timeoutMs: 30_000, maxResponseBytes: 64 * 1024, ...options },
  );
  if (!res.ok) return res;
  const { status, body } = res.value;
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'gotenberg-response' as const, status, message },
  });
  if (status !== 200) return fail(`unexpected HTTP ${String(status)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return fail('PDF info is not JSON');
  }
  const entry = (parsed as Record<string, unknown> | null)?.['document.pdf'] as
    { pages?: unknown; encrypted?: unknown } | undefined;
  if (
    !entry ||
    typeof entry.pages !== 'number' ||
    !Number.isInteger(entry.pages) ||
    entry.pages < 0 ||
    typeof entry.encrypted !== 'boolean'
  ) {
    return fail('PDF info has an unexpected shape');
  }
  return { ok: true, value: { pages: entry.pages, encrypted: entry.encrypted } };
}
