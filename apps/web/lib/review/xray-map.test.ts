import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { annotateXml, lineOf, type XmlLine } from './xray-map';

// Against the golden ZUGFeRD files of packages/einvoice: the same XML the X-ray shows for the demos.
const golden = (name: string): XmlLine[] =>
  annotateXml(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'einvoice', 'golden', name),
      'utf8',
    ),
  );

const at = (lines: readonly XmlLine[], path: string): XmlLine => {
  const i = lineOf(lines, path);
  expect(i, path).toBeGreaterThanOrEqual(0);
  return lines[i] as XmlLine;
};

describe('annotateXml (bakery demo, spike-mixed-vat)', () => {
  const lines = golden('spike-mixed-vat.zugferd.xml');

  it('keeps every line of the document, in order', () => {
    expect(lines[0]?.text).toContain('<?xml');
    expect(lines.at(-1)?.text.trim()).toBe('</rsm:CrossIndustryInvoice>');
  });

  it('links the document head', () => {
    expect(at(lines, 'number').bt).toBe('BT-1');
    expect(at(lines, 'number').text).toContain('<ram:ID>');
    expect(at(lines, 'documentType').bt).toBe('BT-3');
    expect(at(lines, 'issueDate').bt).toBe('BT-2');
    expect(lines.find((l) => l.bt === 'BT-24')?.text).toContain('urn:cen.eu:en16931:2017');
  });

  it('links each invoice line to its own index', () => {
    const q0 = at(lines, 'lines[0].quantity');
    const q1 = at(lines, 'lines[1].quantity');
    expect(q0.bt).toBe('BT-129 · BT-130');
    expect(q1.paths).toEqual(['lines[1].quantity', 'lines[1].unitCode']);
    expect(lineOf(lines, 'lines[1].quantity')).toBeGreaterThan(lineOf(lines, 'lines[0].quantity'));
    expect(at(lines, 'lines[1].name').bt).toBe('BT-153');
    expect(at(lines, 'lines[1].unitPrice').bt).toBe('BT-146');
    expect(at(lines, 'lines[1].vatRate').bt).toBe('BT-152');
    expect(at(lines, 'lines[1].category').bt).toBe('BT-151');
  });

  it('links the buyer, not the seller, for shared element names', () => {
    expect(at(lines, 'buyer.name').bt).toBe('BT-44');
    expect(at(lines, 'buyer.vatId').bt).toBe('BT-48');
    expect(at(lines, 'buyer.postalCode').bt).toBe('BT-53');
    expect(lineOf(lines, 'buyer.postalCode')).toBeGreaterThan(lineOf(lines, 'buyer.name'));
    expect(at(lines, 'seller').bt).toBe('BT-27');
    expect(lineOf(lines, 'seller')).toBeLessThan(lineOf(lines, 'buyer.name'));
  });

  it('links the document-level allowance by its indicator', () => {
    expect(at(lines, 'allowances[0].amount').bt).toBe('BT-92');
    expect(at(lines, 'allowances[0].reason').bt).toBe('BT-97');
    expect(at(lines, 'allowances[0].vatRate').bt).toBe('BT-96');
    expect(lineOf(lines, 'charges[0].amount')).toBe(-1);
  });

  it('links the totals to the printed totals they correspond to', () => {
    expect(at(lines, 'printed.taxExclusive').bt).toBe('BT-109');
    expect(at(lines, 'printed.taxTotal').bt).toBe('BT-110');
    expect(at(lines, 'printed.taxInclusive').bt).toBe('BT-112');
    expect(at(lines, 'printed.payable').bt).toBe('BT-115');
    expect(at(lines, 'deliveryDate').bt).toBe('BT-72');
  });
});

describe('annotateXml (other demos)', () => {
  it('links the exemption text of the Kleinunternehmer and reverse-charge invoices', () => {
    for (const name of ['kleinunternehmer-e.zugferd.xml', 'reverse-charge-ae.zugferd.xml']) {
      expect(at(golden(name), 'exemptionText').bt, name).toBe('BT-120');
    }
  });

  it('counts charges separately from allowances', () => {
    // Has a line-level charge (not a form field) and a document-level charge of 45.00.
    const lines = golden('line-allowance-charge.zugferd.xml');
    const charge = at(lines, 'charges[0].amount');
    expect(charge.bt).toBe('BT-99');
    expect(charge.text).toContain('45.00');
    expect(lines.filter((l) => l.paths.some((p) => p.startsWith('charges'))).length).toBe(
      new Set(lines.flatMap((l) => l.paths.filter((p) => p.startsWith('charges')))).size,
    );
  });
});
