import { describe, expect, it } from 'vitest';

import { parseKositReport, validateWithKosit } from './kosit.js';

const report = (verdict: 'accept' | 'reject', messages = '', scenario = 'EN16931 (CII)') =>
  `<?xml version="1.0" encoding="UTF-8"?><rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1" xmlns:s="http://www.xoev.de/de/validator/framework/1/scenarios" valid="${String(verdict === 'accept')}"><rep:scenarioMatched><s:scenario><s:name>${scenario}</s:name></s:scenario><rep:validationStepResult id="val-sch.1" valid="false">${messages}</rep:validationStepResult></rep:scenarioMatched><rep:assessment><rep:${verdict}/></rep:assessment></rep:report>`;

const msg = (code: string, level = 'error') =>
  `<rep:message id="val-sch.1.1" level="${level}" xpathLocation="/x" code="${code}">[${code}] text   with
  spaces</rep:message>`;

describe('parseKositReport', () => {
  it('reads verdict, scenario and findings', () => {
    const r = parseKositReport(report('reject', msg('BR-CO-15') + msg('BR-DE-21', 'warning')), 406);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.accepted).toBe(false);
    expect(r.value.scenario).toBe('EN16931 (CII)');
    expect(r.value.findings).toEqual([
      { id: 'BR-CO-15', level: 'error', text: '[BR-CO-15] text with spaces', location: '/x' },
      { id: 'BR-DE-21', level: 'warning', text: '[BR-DE-21] text with spaces', location: '/x' },
    ]);
  });

  it('accepts an accept report with HTTP 200', () => {
    const r = parseKositReport(report('accept'), 200);
    expect(r.ok && r.value.accepted).toBe(true);
  });

  it('falls back to the message id when a finding has no code (schema errors)', () => {
    const r = parseKositReport(
      report('reject', '<rep:message id="val-xsd.1" level="error">bad</rep:message>'),
      406,
    );
    expect(r.ok && r.value.findings[0]?.id).toBe('val-xsd.1');
  });

  it('refuses a report whose HTTP status contradicts its assessment', () => {
    expect(parseKositReport(report('accept'), 406).ok).toBe(false);
    expect(parseKositReport(report('reject'), 200).ok).toBe(false);
  });

  it('refuses something that is not a KoSIT report, or has no assessment', () => {
    expect(parseKositReport('<html/>', 200).ok).toBe(false);
    expect(
      parseKositReport('<rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1"/>', 200).ok,
    ).toBe(false);
  });

  it('refuses a report that smuggles an external entity (XXE)', () => {
    const xxe = report('accept').replace(
      '<rep:report',
      '<!DOCTYPE rep:report [<!ENTITY x SYSTEM "file:///etc/passwd">]><rep:report',
    );
    const r = parseKositReport(xxe, 200);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/document type declarations are not accepted/);
  });
});

describe('validateWithKosit', () => {
  it('posts the XML and maps 406 to a rejected report', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const r = await validateWithKosit('<x/>', {
      baseUrl: 'http://kosit/',
      fetch: (url, init) => {
        seen = { url, init };
        return Promise.resolve(new Response(report('reject', msg('BR-16')), { status: 406 }));
      },
    });
    expect(seen?.url).toBe('http://kosit/invoice.xml');
    expect(seen?.init.method).toBe('POST');
    expect(r.ok && r.value.accepted).toBe(false);
    expect(r.ok && r.value.findings.map((f) => f.id)).toEqual(['BR-16']);
  });

  it('treats 422 (configuration error) as an error, not a verdict', async () => {
    const r = await validateWithKosit('<x/>', {
      baseUrl: 'http://k',
      fetch: () => Promise.resolve(new Response('no', { status: 422 })),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('kosit-report');
  });

  it('passes transport errors through unchanged', async () => {
    const r = await validateWithKosit('<x/>', {
      baseUrl: 'http://k',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ kind: 'http', code: 'network', service: 'kosit' });
  });
});
