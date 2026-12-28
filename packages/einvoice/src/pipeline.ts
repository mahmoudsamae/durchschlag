import { createHash } from 'node:crypto';

import {
  computeTotals,
  DEMO_WATERMARK,
  type Finding,
  type Invoice,
  runChecks,
} from '@durchschlag/core';

import { checkFormat, type FormatFinding } from './format-checks.js';
import { type EInvoiceFormat, FORMAT_SPECS } from './formats.js';
import { type GotenbergClientOptions, type GotenbergError, renderFacturX } from './gotenberg.js';
import type { HttpOptions } from './http.js';
import { renderInvoiceHtml } from './html.js';
import {
  type KositClientOptions,
  type KositError,
  type KositReport,
  validateWithKosit,
} from './kosit.js';
import type { SellerContact } from './mapping.js';
import {
  type MustangClientOptions,
  type MustangError,
  mustangAccepts,
  type MustangReport,
  validateWithMustang,
} from './mustang.js';
import { generateXml, type XmlError } from './xml.js';

// buildEInvoice: the release path of ADR-0009, in this order and nothing skipped:
//   core checks -> XML -> KoSIT must accept -> (zugferd only) Gotenberg Factur-X -> Mustang must accept.
// The result is all or nothing: on any failure the caller gets a typed error with rule ids, never an XML without
// its verdict or a PDF that was not validated. XRechnung is an XML-only format, so it stops after KoSIT.

export interface EInvoiceServices {
  readonly kosit: KositClientOptions;
  readonly mustang: MustangClientOptions;
  readonly gotenberg: GotenbergClientOptions;
}

export interface BuildOptions {
  /** Seller contact (BG-6) from tenant master data; required for XRechnung (BR-DE-2). */
  readonly sellerContact?: SellerContact;
  readonly services: EInvoiceServices;
  /**
   * An invoice of a demo sandbox (ADR-0006): "DEMO – keine gültige Rechnung" across every page of the PDF and as the
   * first line of the note (BT-22) in the XML. The worker decides it from the tenant.
   */
  readonly demo?: boolean;
}

export interface EInvoiceArtifact {
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface EInvoiceResult {
  readonly format: EInvoiceFormat;
  readonly xml: EInvoiceArtifact;
  /** The hybrid PDF/A-3 (ZUGFeRD / Factur-X). Absent for XRechnung, which is XML only. */
  readonly pdf?: EInvoiceArtifact;
  readonly reports: { readonly kosit: KositReport; readonly mustang?: MustangReport };
}

export type BuildError =
  | {
      readonly stage: 'checks';
      readonly ruleIds: readonly string[];
      readonly findings: readonly (Finding | FormatFinding)[];
    }
  | { readonly stage: 'xml'; readonly ruleIds: readonly []; readonly error: XmlError }
  | {
      readonly stage: 'kosit';
      /** rejected: KoSIT said no (rule ids below). wrong-scenario: the wrong rule set ran (risk R1). */
      readonly reason: 'rejected' | 'wrong-scenario' | 'unavailable';
      readonly ruleIds: readonly string[];
      readonly report?: KositReport;
      readonly error?: KositError;
    }
  | {
      readonly stage: 'gotenberg';
      readonly reason: 'residual' | 'unavailable';
      readonly ruleIds: readonly [];
      readonly residual?: string | null;
      readonly error?: GotenbergError;
    }
  | {
      readonly stage: 'mustang';
      readonly reason: 'rejected' | 'unavailable';
      readonly ruleIds: readonly string[];
      readonly report?: MustangReport;
      readonly error?: MustangError;
    };

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const artifact = (bytes: Uint8Array): EInvoiceArtifact => ({ bytes, sha256: sha256(bytes) });
const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

/** The mark goes into the data before anything is built, so every check runs on what the file will say. */
const markDemo = (invoice: Invoice): Invoice => ({
  ...invoice,
  note: invoice.note === undefined ? DEMO_WATERMARK : `${DEMO_WATERMARK}\n${invoice.note}`,
});

export async function buildEInvoice(
  source: Invoice,
  format: EInvoiceFormat,
  options: BuildOptions,
): Promise<{ ok: true; value: EInvoiceResult } | { ok: false; error: BuildError }> {
  const invoice = options.demo ? markDemo(source) : source;
  const mapping = { sellerContact: options.sellerContact };

  // 1. Deterministic checks: core rules (errors only block; warnings are KoSIT's to judge) and format rules.
  const findings = [
    ...runChecks(invoice).filter((f) => f.severity === 'error'),
    ...checkFormat(invoice, format, mapping),
  ];
  if (findings.length > 0) {
    return {
      ok: false,
      error: { stage: 'checks', ruleIds: unique(findings.map((f) => f.ruleId)), findings },
    };
  }

  // 2. XML from core totals.
  const totals = computeTotals(invoice);
  const xml = await generateXml(invoice, format, mapping, totals);
  if (!xml.ok) return { ok: false, error: { stage: 'xml', ruleIds: [], error: xml.error } };

  // 3. KoSIT must accept, with the scenario of the requested format.
  const kosit = await validateWithKosit(xml.value, options.services.kosit);
  if (!kosit.ok) {
    return {
      ok: false,
      error: { stage: 'kosit', reason: 'unavailable', ruleIds: [], error: kosit.error },
    };
  }
  const report = kosit.value;
  if (!report.accepted) {
    const ruleIds = unique(report.findings.filter((f) => f.level === 'error').map((f) => f.id));
    return { ok: false, error: { stage: 'kosit', reason: 'rejected', ruleIds, report } };
  }
  if (report.scenario !== FORMAT_SPECS[format].kositScenario) {
    return { ok: false, error: { stage: 'kosit', reason: 'wrong-scenario', ruleIds: [], report } };
  }
  const xmlBytes = new TextEncoder().encode(xml.value);

  if (!FORMAT_SPECS[format].hybridPdf) {
    return { ok: true, value: { format, xml: artifact(xmlBytes), reports: { kosit: report } } };
  }

  // 4. Gotenberg builds the PDF/A-3b with the accepted XML embedded; residual must be 0.
  const rendered = await renderFacturX(
    renderInvoiceHtml(invoice, totals, options.demo ? DEMO_WATERMARK : undefined),
    xml.value,
    invoice.issueDate,
    options.services.gotenberg,
  );
  if (!rendered.ok) {
    return {
      ok: false,
      error: { stage: 'gotenberg', reason: 'unavailable', ruleIds: [], error: rendered.error },
    };
  }
  if (rendered.value.residual !== '0') {
    return {
      ok: false,
      error: {
        stage: 'gotenberg',
        reason: 'residual',
        ruleIds: [],
        residual: rendered.value.residual,
      },
    };
  }

  // 5. The Mustang wrapper must accept the finished PDF.
  const mustang = await validateWithMustang(rendered.value.pdf, options.services.mustang);
  if (!mustang.ok) {
    return {
      ok: false,
      error: { stage: 'mustang', reason: 'unavailable', ruleIds: [], error: mustang.error },
    };
  }
  if (!mustangAccepts(mustang.value)) {
    const ruleIds = unique(
      mustang.value.findings.filter((f) => f.level === 'error').map((f) => f.id),
    );
    return {
      ok: false,
      error: { stage: 'mustang', reason: 'rejected', ruleIds, report: mustang.value },
    };
  }

  return {
    ok: true,
    value: {
      format,
      xml: artifact(xmlBytes),
      pdf: artifact(rendered.value.pdf),
      reports: { kosit: report, mustang: mustang.value },
    },
  };
}

/** Service endpoints of the local stack (compose.yaml, 127.0.0.1 only). */
export function localServices(http: HttpOptions = {}): EInvoiceServices {
  return {
    kosit: { baseUrl: 'http://127.0.0.1:8081', ...http },
    mustang: { baseUrl: 'http://127.0.0.1:8082', ...http },
    gotenberg: { baseUrl: 'http://127.0.0.1:3000', ...http },
  };
}
