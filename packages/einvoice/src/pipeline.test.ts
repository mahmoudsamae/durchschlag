/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { createHash } from 'node:crypto';

import { DEMO_WATERMARK, type InvoiceInput } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import type { FetchFn } from './http.js';
import { buildEInvoice, type BuildError, type EInvoiceServices } from './pipeline.js';
import { fixture, SELLER_CONTACT, variant } from './test-support/fixtures.js';

// The pipeline against mocked services. The order and the "all or nothing" rule are the point of these tests; the
// real services are exercised by fixtures.services.test.ts.

const SCENARIO = { zugferd: 'EN16931 (CII)', xrechnung: 'EN16931 XRechnung (CII)' } as const;

const kositReport = (accept: boolean, scenario: string, codes: string[] = []) =>
  `<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1" xmlns:s="http://www.xoev.de/de/validator/framework/1/scenarios"><rep:scenarioMatched><s:scenario><s:name>${scenario}</s:name></s:scenario>${codes
    .map((c) => `<rep:message id="m" level="error" code="${c}">[${c}]</rep:message>`)
    .join(
      '',
    )}</rep:scenarioMatched><rep:assessment>${accept ? '<rep:accept/>' : '<rep:reject/>'}</rep:assessment></rep:report>`;

const PDF = new TextEncoder().encode('%PDF-1.7 fake hybrid');

interface Behaviour {
  kosit?: () => Response;
  gotenberg?: () => Response;
  mustang?: () => Response;
}

const mustangJson = (over: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      valid: true,
      pdfaProfile: 'PDF/A-3b',
      pdfaCompliant: true,
      xmlValid: true,
      findings: [{ id: 'BR-DE-21', level: 'notice', text: 'n' }],
      ...over,
    }),
  );

function fakeServices(format: 'zugferd' | 'xrechnung', b: Behaviour = {}) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  const route =
    (name: string, respond: () => Response): FetchFn =>
    (_url, init) => {
      calls.push(name);
      bodies[name] = init.body;
      return Promise.resolve(respond());
    };
  const http = { sleep: () => Promise.resolve(), attempts: 2 };
  const services: EInvoiceServices = {
    kosit: {
      baseUrl: 'http://kosit',
      ...http,
      fetch: route(
        'kosit',
        b.kosit ?? (() => new Response(kositReport(true, SCENARIO[format]), { status: 200 })),
      ),
    },
    gotenberg: {
      baseUrl: 'http://gotenberg',
      ...http,
      fetch: route(
        'gotenberg',
        b.gotenberg ??
          (() => new Response(PDF, { headers: { 'Gotenberg-Remediation-Residual': '0' } })),
      ),
    },
    mustang: {
      baseUrl: 'http://mustang',
      ...http,
      fetch: route('mustang', b.mustang ?? (() => mustangJson())),
    },
  };
  return { services, calls, bodies };
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function expectNoHalfResult(error: BuildError) {
  for (const key of ['xml', 'pdf', 'value', 'bytes']) expect(error).not.toHaveProperty(key);
}

describe('buildEInvoice: success', () => {
  it('zugferd: KoSIT, then Gotenberg with the same XML, then Mustang; returns both artifacts with hashes', async () => {
    const { services, calls, bodies } = fakeServices('zugferd');
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(calls).toEqual(['kosit', 'gotenberg', 'mustang']);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const { xml, pdf, reports } = r.value;
    expect(xml.sha256).toBe(sha(xml.bytes));
    expect(pdf?.sha256).toBe(sha(PDF));
    expect(reports.mustang?.valid).toBe(true);
    // What Gotenberg embeds is byte for byte what KoSIT accepted.
    const form = bodies.gotenberg as FormData;
    const embedded = form
      .getAll('files')
      .find((f) => f instanceof File && f.name === 'invoice.xml');
    expect(embedded).toBeInstanceOf(File);
    expect(new Uint8Array(await (embedded as File).arrayBuffer())).toEqual(xml.bytes);
    expect(new TextDecoder().decode(xml.bytes)).toBe(bodies.kosit);
    expect(JSON.parse(form.get('stages') as string)).toEqual([
      { op: 'set-metadata', creationDate: 'D:20261214000000Z', modDate: 'D:20261214000000Z' },
      { op: 'remediate', profile: 'Factur-X', xml: 'invoice.xml', level: 'EN 16931' },
    ]);
  });

  it('xrechnung: XML only, no PDF services called', async () => {
    const { services, calls } = fakeServices('xrechnung');
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'xrechnung', {
      services,
      sellerContact: SELLER_CONTACT,
    });
    expect(calls).toEqual(['kosit']);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.pdf).toBeUndefined();
      expect(r.value.reports.mustang).toBeUndefined();
    }
  });
});

describe('buildEInvoice: failures are typed, complete and early', () => {
  it('core check failure: no service is called', async () => {
    const { services, calls } = fakeServices('zugferd');
    const invoice = variant('spike-mixed-vat', (d) => {
      d.lines[0] = { ...d.lines[0]!, vat: { category: 'S', rate: '0' } };
    });
    const r = await buildEInvoice(invoice, 'zugferd', { services });
    expect(calls).toEqual([]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.stage).toBe('checks');
      expect(r.error.ruleIds).toContain('BR-S-05');
      expectNoHalfResult(r.error);
    }
  });

  it.each([
    [
      'BR-02',
      'zugferd',
      (d: InvoiceInput) => {
        delete d.number;
      },
    ],
    ['BR-DE-2', 'xrechnung', () => undefined],
    [
      'BR-DE-15',
      'xrechnung',
      (d: InvoiceInput) => {
        delete d.buyerReference;
      },
    ],
  ] as const)('format rule %s stops %s before any service', async (rule, format, mutate) => {
    const { services, calls } = fakeServices(format);
    const r = await buildEInvoice(variant('spike-mixed-vat', mutate), format, {
      services,
      ...(rule === 'BR-DE-2' ? {} : { sellerContact: SELLER_CONTACT }),
    });
    expect(calls).toEqual([]);
    expect(!r.ok && r.error.ruleIds).toEqual([rule]);
  });

  it('KoSIT rejects: nothing is rendered (ADR-0009), rule ids come back', async () => {
    const { services, calls } = fakeServices('zugferd', {
      kosit: () =>
        new Response(kositReport(false, SCENARIO.zugferd, ['BR-CO-15', 'BR-CO-15', 'BR-CO-16']), {
          status: 406,
        }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(calls).toEqual(['kosit']);
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.stage === 'kosit') {
      expect(r.error.reason).toBe('rejected');
      expect(r.error.ruleIds).toEqual(['BR-CO-15', 'BR-CO-16']);
      expectNoHalfResult(r.error);
    } else throw new Error('expected a KoSIT rejection');
  });

  it('KoSIT accepts under the wrong scenario: refused (spike 01, risk R1)', async () => {
    const { services, calls } = fakeServices('xrechnung', {
      kosit: () => new Response(kositReport(true, SCENARIO.zugferd), { status: 200 }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'xrechnung', {
      services,
      sellerContact: SELLER_CONTACT,
    });
    expect(calls).toEqual(['kosit']);
    expect(!r.ok && r.error.stage === 'kosit' && r.error.reason).toBe('wrong-scenario');
  });

  it('KoSIT unavailable after retries: typed infrastructure error', async () => {
    const { services, calls } = fakeServices('zugferd', {
      kosit: () => new Response('busy', { status: 503 }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(calls).toEqual(['kosit', 'kosit']);
    expect(!r.ok && r.error.stage === 'kosit' && r.error.reason).toBe('unavailable');
  });

  it('Gotenberg residual is not 0: Mustang is not called, no PDF returned', async () => {
    const { services, calls } = fakeServices('zugferd', {
      gotenberg: () => new Response(PDF, { headers: { 'Gotenberg-Remediation-Residual': '2' } }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(calls).toEqual(['kosit', 'gotenberg']);
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.stage === 'gotenberg') {
      expect(r.error.reason).toBe('residual');
      expect(r.error.residual).toBe('2');
      expectNoHalfResult(r.error);
    } else throw new Error('expected a Gotenberg failure');
  });

  it('Gotenberg answers something that is not a PDF', async () => {
    const { services } = fakeServices('zugferd', {
      gotenberg: () => new Response('<html>error</html>', { status: 200 }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(!r.ok && r.error.stage === 'gotenberg' && r.error.reason).toBe('unavailable');
  });

  it.each([
    [
      'invalid overall',
      { valid: false, findings: [{ id: 'BR-CO-15', level: 'error', text: 't' }] },
    ],
    ['PDF/A not compliant', { pdfaCompliant: false }],
    ['XML part invalid', { xmlValid: false }],
    ['PDF/A unknown', { pdfaCompliant: null }],
  ])('Mustang: %s is a rejection', async (_label, over) => {
    const { services } = fakeServices('zugferd', { mustang: () => mustangJson(over) });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.stage === 'mustang') {
      expect(r.error.reason).toBe('rejected');
      expectNoHalfResult(r.error);
    } else throw new Error('expected a Mustang rejection');
  });

  it('Mustang rejection carries the error rule ids, not notices', async () => {
    const { services } = fakeServices('zugferd', {
      mustang: () =>
        mustangJson({
          valid: false,
          findings: [
            { id: 'BR-CO-15', level: 'error', text: 't' },
            { id: 'BR-DE-21', level: 'notice', text: 'n' },
          ],
        }),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(!r.ok && r.error.ruleIds).toEqual(['BR-CO-15']);
  });

  it('Mustang answer of an unexpected shape is an error, not a guess', async () => {
    const { services } = fakeServices('zugferd', {
      mustang: () => new Response(JSON.stringify({ valid: 'yes' })),
    });
    const r = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', { services });
    expect(!r.ok && r.error.stage === 'mustang' && r.error.reason).toBe('unavailable');
    const garbage = fakeServices('zugferd', { mustang: () => new Response('not json') });
    const g = await buildEInvoice(fixture('spike-mixed-vat'), 'zugferd', {
      services: garbage.services,
    });
    expect(!g.ok && g.error.stage === 'mustang' && g.error.reason).toBe('unavailable');
  });
});

describe('an invoice of a demo sandbox (ADR-0006)', () => {
  const build = async (demo: boolean, note?: string) => {
    const { services, bodies } = fakeServices('zugferd');
    const invoice = variant('spike-mixed-vat', (d) => {
      if (note === undefined) delete d.note;
      else d.note = note;
    });
    const r = await buildEInvoice(invoice, 'zugferd', {
      services,
      sellerContact: SELLER_CONTACT,
      demo,
    });
    if (!r.ok) throw new Error(r.error.stage);
    const html = (bodies['gotenberg'] as FormData).get('files');
    return {
      xml: new TextDecoder().decode(r.value.xml.bytes),
      html: html instanceof Blob ? await html.text() : '',
    };
  };

  it('carries the mark on the page and in the note of the XML, in front of the own note', async () => {
    const { xml, html } = await build(true, 'Danke für Ihren Einkauf.');
    expect(html).toContain(`<div class="watermark">${DEMO_WATERMARK}</div>`);
    expect(xml).toContain(`${DEMO_WATERMARK}\nDanke für Ihren Einkauf.`);
    expect((await build(true)).xml).toContain(DEMO_WATERMARK);
  });

  it('a real invoice says nothing of it', async () => {
    const { xml, html } = await build(false, 'Danke für Ihren Einkauf.');
    expect(xml + html).not.toContain('DEMO');
    expect(html).not.toContain('watermark');
  });
});
