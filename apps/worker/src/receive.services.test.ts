import { fileURLToPath } from 'node:url';

import { buildEInvoice, localServices, parseIncomingXml } from '@durchschlag/einvoice';
import {
  INCOMING_FIXTURE_FORMATS,
  incomingInvoiceOf,
  incomingXml,
} from '@durchschlag/einvoice/testing';
import { describe, expect, it } from 'vitest';

import { readPdfInvoiceXml } from './extract/pdf-attachments.js';
import { judgeIncoming } from './incoming-validate.js';

// Received invoices against the REAL KoSIT validator and Gotenberg of compose.yaml (ADR-0021). Prints what
// docs/evidence.md records: verdict, scenario and number of findings per fixture.

const services = localServices({ timeoutMs: 60_000 });
const script = fileURLToPath(new URL('../dist/extract/pdf-attachments-child.js', import.meta.url));

async function judge(name: string, xml: Uint8Array) {
  const parsed = parseIncomingXml(xml);
  if (!parsed.ok) throw new Error(parsed.code);
  const profile = /urn:cen\.eu:en16931[^<]*|urn:factur-x\.eu[^<]*/.exec(parsed.text)?.[0] ?? null;
  const judged = await judgeIncoming(xml, profile, services.kosit);
  if (!judged) throw new Error('KoSIT is not reachable');
  const errors = judged.findings.filter((f) => f.level === 'error').map((f) => f.ruleId);
  console.log(
    `incoming ${name}: ${judged.verdict}, ${judged.scenario ?? 'no scenario'}, findings ${String(judged.findings.length)} ${errors.join(' ')}`,
  );
  return { ...judged, errors };
}

describe('incoming fixtures against KoSIT', () => {
  it.each(INCOMING_FIXTURE_FORMATS)('%s is valid', async (format) => {
    const result = await judge(format, Buffer.from(await incomingXml(format)));
    expect(result.verdict).toBe('valid');
    expect(result.errors).toEqual([]);
  });

  it.each(['CII', 'UBL'] as const)(
    '%s with a wrong amount due is invalid: BR-CO-16',
    async (format) => {
      const xml = await incomingXml(format, {}, { wrongPayable: true });
      const result = await judge(`${format} wrong payable`, Buffer.from(xml));
      expect(result.verdict).toBe('invalid');
      expect(result.errors).toContain('BR-CO-16');
    },
  );

  it('a ZUGFeRD PDF: the XML comes out of the PDF and is valid', async () => {
    const built = await buildEInvoice(incomingInvoiceOf(), 'zugferd', { services });
    if (!built.ok || !built.value.pdf) throw new Error('no ZUGFeRD PDF');
    const attachment = await readPdfInvoiceXml(built.value.pdf.bytes, { script });
    if (!attachment.ok) throw new Error(attachment.code);
    expect(attachment).toMatchObject({ name: 'factur-x.xml', otherXml: 0 });
    const result = await judge('ZUGFeRD PDF', attachment.xml);
    expect(result).toMatchObject({ verdict: 'valid', scenario: 'EN16931 (CII)' });
  });

  it('a profile without a scenario is not checkable, a document without a profile is invalid', async () => {
    const cii = await incomingXml('CII');
    const extended = cii.replace(
      'urn:cen.eu:en16931:2017<',
      'urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended<',
    );
    expect((await judge('Factur-X EXTENDED', Buffer.from(extended))).verdict).toBe('not_checkable');
    const without = cii.replace(
      /<ram:GuidelineSpecifiedDocumentContextParameter>.*?<\/ram:GuidelineSpecifiedDocumentContextParameter>/s,
      '',
    );
    const result = await judge('no profile', Buffer.from(without));
    expect(result.verdict).toBe('invalid');
    expect(result.errors).toContain('BR-01');
  });

  it('ISO-8859-1 bytes are judged as they are', async () => {
    const xml = (await incomingXml('CII')).replace(/encoding="[^"]+"/, 'encoding="ISO-8859-1"');
    expect((await judge('CII in ISO-8859-1', Buffer.from(xml, 'latin1'))).verdict).toBe('valid');
  });
});
