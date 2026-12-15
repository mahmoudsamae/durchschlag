import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeTotals } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { EINVOICE_FORMATS, FORMAT_SPECS } from './formats.js';
import { toLibraryInput } from './mapping.js';
import { at, findAll, parseXml } from './safe-xml.js';
import { fixture, SELLER_CONTACT } from './test-support/fixtures.js';
import { generateXml, libraryCustomizationId } from './xml.js';

// AGENTS.md rule 8: the CustomizationID comes from the target format, never from input (spike 01, risk R1).

describe('format table', () => {
  it('matches the identifiers @e-invoice-eu/core declares for its formats', () => {
    for (const format of EINVOICE_FORMATS) {
      expect(libraryCustomizationId(format)).toBe(FORMAT_SPECS[format].customizationId);
    }
  });

  it('pins the exact GuidelineIDs', () => {
    expect(FORMAT_SPECS.zugferd.customizationId).toBe('urn:cen.eu:en16931:2017');
    expect(FORMAT_SPECS.xrechnung.customizationId).toBe(
      'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    );
  });
});

describe('GuidelineID of the generated XML', () => {
  it.each(EINVOICE_FORMATS)('is the %s identifier, set by the mapping itself', async (format) => {
    const invoice = fixture('spike-mixed-vat');
    // The library input carries the target format's id: there is no other source it could be copied from.
    const input = toLibraryInput(invoice, computeTotals(invoice), format, {
      sellerContact: SELLER_CONTACT,
    });
    expect(input['ubl:Invoice']['cbc:CustomizationID']).toBe(FORMAT_SPECS[format].customizationId);

    const xml = await generateXml(invoice, format, { sellerContact: SELLER_CONTACT });
    if (!xml.ok) throw new Error(xml.error.message);
    const root = parseXml(xml.value);
    if (!root.ok) throw new Error(root.error.message);
    const ids = findAll(root.value, 'GuidelineSpecifiedDocumentContextParameter');
    expect(ids).toHaveLength(1);
    expect(
      at(root.value, [
        'ExchangedDocumentContext',
        'GuidelineSpecifiedDocumentContextParameter',
        'ID',
      ])?.text,
    ).toBe(FORMAT_SPECS[format].customizationId);
  });

  it('differs between the two formats for the same invoice', async () => {
    const invoice = fixture('spike-mixed-vat');
    const a = await generateXml(invoice, 'zugferd', { sellerContact: SELLER_CONTACT });
    const b = await generateXml(invoice, 'xrechnung', { sellerContact: SELLER_CONTACT });
    if (!a.ok || !b.ok) throw new Error('generation failed');
    expect(a.value).toContain('<ram:ID>urn:cen.eu:en16931:2017</ram:ID>');
    expect(b.value).toContain('xrechnung_3.0</ram:ID>');
  });
});

describe('money conversion (AGENTS.md rule 6)', () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const sources = readdirSync(src)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ f, text: readFileSync(join(src, f), 'utf8') }));

  it('happens in exactly one place per output format: mapping.ts (XML) and html.ts (page)', () => {
    expect(sources.filter((s) => /\bformatCents\b/.test(s.text)).map((s) => s.f)).toEqual([
      'mapping.ts',
    ]);
    expect(sources.filter((s) => /\bformatCentsDe\b/.test(s.text)).map((s) => s.f)).toEqual([
      'html.ts',
    ]);
  });

  it('writes every amount of the XML with exactly two decimals', async () => {
    const xml = await generateXml(fixture('rounding-edge'), 'zugferd');
    if (!xml.ok) throw new Error(xml.error.message);
    const amounts = [...xml.value.matchAll(/<ram:(\w*Amount)[^>]*>([^<]*)</g)];
    expect(amounts.length).toBeGreaterThan(10);
    for (const [, tag, value] of amounts) {
      // ChargeAmount inside a price is BT-146 (up to 4 decimals); everything else is money.
      if (tag === 'ChargeAmount') continue;
      expect(value, tag).toMatch(/^-?\d+\.\d{2}$/);
    }
  });
});
