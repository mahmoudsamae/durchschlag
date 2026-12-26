import { type HttpError, type HttpOptions, request } from './http.js';
import { findAll, parseXml, type XmlElement } from './safe-xml.js';

// Client for the KoSIT validator daemon (spike 01, ADR-0009): POST the raw XML, 200 = acceptable, 406 = not
// acceptable, both with a VARL report (namespace below). Anything else is an infrastructure failure.

const REP = 'http://www.xoev.de/de/validator/varl/1';
const SCENARIOS = 'http://www.xoev.de/de/validator/framework/1/scenarios';

export interface KositFinding {
  /** Rule id, e.g. "BR-CO-15"; the message id ("val-xsd.1") for schema errors that carry no code. */
  readonly id: string;
  readonly level: 'error' | 'warning' | 'information';
  readonly text: string;
  readonly location?: string;
}

export interface KositReport {
  /** The daemon's verdict: true for HTTP 200 + <rep:accept>. */
  readonly accepted: boolean;
  /** Name of the scenario KoSIT matched, e.g. "EN16931 XRechnung (CII)"; undefined if none matched. */
  readonly scenario: string | undefined;
  readonly findings: readonly KositFinding[];
  /** The raw report (contains a timestamp: evidence only, never a golden file). */
  readonly raw: string;
}

export interface KositReportError {
  readonly kind: 'kosit-report';
  readonly status: number;
  readonly message: string;
}

export type KositError = HttpError | KositReportError;

const LEVELS = new Set(['error', 'warning', 'information']);

/** Parses a VARL report. Exported for tests (XXE, malformed input). */
export function parseKositReport(
  raw: string,
  status: number,
): { ok: true; value: KositReport } | { ok: false; error: KositReportError } {
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'kosit-report' as const, status, message },
  });
  const parsed = parseXml(raw);
  if (!parsed.ok) return fail(`unreadable report: ${parsed.error.message}`);
  const root = parsed.value;
  if (root.name !== 'report' || root.uri !== REP) return fail('not a KoSIT report');

  const assessment = root.children.find((c) => c.name === 'assessment' && c.uri === REP);
  const verdict = assessment?.children.find((c) => c.uri === REP)?.name;
  if (verdict !== 'accept' && verdict !== 'reject') return fail('report has no assessment');
  // The HTTP status and the report must agree; a disagreement is not something to guess about.
  if ((status === 200) !== (verdict === 'accept')) {
    return fail(`HTTP ${String(status)} contradicts assessment "${verdict}"`);
  }

  const matched = root.children.find((c) => c.name === 'scenarioMatched' && c.uri === REP);
  const scenarioName = matched ? findAll(matched, 'name', SCENARIOS)[0]?.text.trim() : undefined;

  const findings = findAll(root, 'message', REP).map((m: XmlElement): KositFinding => {
    const level = m.attributes.level ?? 'error';
    return {
      id: m.attributes.code ?? m.attributes.id ?? 'unknown',
      level: LEVELS.has(level) ? (level as KositFinding['level']) : 'error',
      text: m.text.replace(/\s+/g, ' ').trim(),
      ...(m.attributes.xpathLocation === undefined ? {} : { location: m.attributes.xpathLocation }),
    };
  });

  return {
    ok: true,
    value: { accepted: verdict === 'accept', scenario: scenarioName, findings, raw },
  };
}

export interface KositClientOptions extends HttpOptions {
  readonly baseUrl: string;
}

export async function validateWithKosit(
  /** Text, or the bytes exactly as received (their XML declaration names the encoding). */
  xml: string | Uint8Array,
  options: KositClientOptions,
): Promise<{ ok: true; value: KositReport } | { ok: false; error: KositError }> {
  // The last path segment only names the input in the report; it never contains invoice data.
  const res = await request(
    'kosit',
    `${options.baseUrl.replace(/\/$/, '')}/invoice.xml`,
    { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml },
    { maxResponseBytes: 5 * 1024 * 1024, ...options },
  );
  if (!res.ok) return res;
  const { status, body } = res.value;
  if (status !== 200 && status !== 406) {
    return {
      ok: false,
      error: { kind: 'kosit-report', status, message: `unexpected HTTP ${String(status)}` },
    };
  }
  return parseKositReport(new TextDecoder().decode(body), status);
}
