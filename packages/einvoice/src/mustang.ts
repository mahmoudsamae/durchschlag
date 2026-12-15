import { z } from 'zod';

import { type HttpError, type HttpOptions, request } from './http.js';

// Client for the Mustang validation wrapper (services/java-tools, ADR-0009): POST /validate with the PDF, 200 with a
// JSON verdict. The JSON is checked against a schema before use; a shape we do not expect is an error, not a guess.

const FindingSchema = z.object({
  id: z.string(),
  level: z.enum(['error', 'warning', 'notice']),
  text: z.string(),
});

const VerdictSchema = z.object({
  valid: z.boolean(),
  pdfaProfile: z.string().nullable(),
  pdfaCompliant: z.boolean().nullable(),
  xmlValid: z.boolean().nullable(),
  findings: z.array(FindingSchema),
});

export type MustangFinding = z.infer<typeof FindingSchema>;
export type MustangReport = z.infer<typeof VerdictSchema>;

export interface MustangResponseError {
  readonly kind: 'mustang-response';
  readonly status: number;
  readonly message: string;
}

export type MustangError = HttpError | MustangResponseError;

export interface MustangClientOptions extends HttpOptions {
  readonly baseUrl: string;
}

/** Same limit as the wrapper's MAX_BYTES (compose.yaml), so we never send what it would refuse with 413. */
export const MUSTANG_MAX_BYTES = 20 * 1024 * 1024;

export async function validateWithMustang(
  document: Uint8Array,
  options: MustangClientOptions,
): Promise<{ ok: true; value: MustangReport } | { ok: false; error: MustangError }> {
  // Validation of a 35 kB PDF takes about 200 ms warm; the wrapper itself gives up after 60 s (504).
  const res = await request(
    'mustang',
    `${options.baseUrl.replace(/\/$/, '')}/validate`,
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: document },
    {
      timeoutMs: 70_000,
      maxRequestBytes: MUSTANG_MAX_BYTES,
      maxResponseBytes: 1024 * 1024,
      ...options,
    },
  );
  if (!res.ok) return res;
  const { status, body } = res.value;
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'mustang-response' as const, status, message },
  });
  if (status !== 200) return fail(`unexpected HTTP ${String(status)}`);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return fail('response is not JSON');
  }
  const parsed = VerdictSchema.safeParse(json);
  if (!parsed.success) return fail('response does not match the expected verdict shape');
  return { ok: true, value: parsed.data };
}

/** The release condition of ADR-0009: overall valid, PDF/A compliant and the embedded XML valid. */
export const mustangAccepts = (r: MustangReport): boolean =>
  r.valid && r.pdfaCompliant === true && r.xmlValid === true;
