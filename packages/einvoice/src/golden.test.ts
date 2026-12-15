import { computeTotals, runChecks } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { checkFormat } from './format-checks.js';
import { FORMAT_SPECS } from './formats.js';
import { renderInvoiceHtml } from './html.js';
import { at, parseXml } from './safe-xml.js';
import {
  FIXTURE_FORMATS,
  FIXTURE_NAMES,
  fixture,
  SELLER_CONTACT,
} from './test-support/fixtures.js';
import { golden } from './test-support/golden.js';
import { generateXml } from './xml.js';

// Golden files (packages/einvoice/golden): byte-compared. Regenerate only with UPDATE_GOLDEN=1 and review the diff.
// The same files are what the services test sends to KoSIT and finds embedded in the PDF.

const options = { sellerContact: SELLER_CONTACT };

describe.each(FIXTURE_NAMES)('fixture %s', (name) => {
  const invoice = fixture(name);

  it('passes the core checks and the format checks', () => {
    expect(runChecks(invoice).filter((f) => f.severity === 'error')).toEqual([]);
    for (const format of FIXTURE_FORMATS[name]) {
      expect(checkFormat(invoice, format, options)).toEqual([]);
    }
  });

  it.each(FIXTURE_FORMATS[name])(
    'generates the golden %s XML with that GuidelineID',
    async (format) => {
      const xml = await generateXml(invoice, format, options);
      if (!xml.ok) throw new Error(xml.error.message);
      expect(xml.value).toBe(golden(`${name}.${format}.xml`, xml.value));

      const root = parseXml(xml.value);
      if (!root.ok) throw new Error(root.error.message);
      const guideline = at(root.value, [
        'ExchangedDocumentContext',
        'GuidelineSpecifiedDocumentContextParameter',
        'ID',
      ]);
      expect(guideline?.text).toBe(FORMAT_SPECS[format].customizationId);
    },
  );

  it('renders the golden HTML, the same bytes every time', () => {
    const totals = computeTotals(invoice);
    const html = renderInvoiceHtml(invoice, totals);
    expect(renderInvoiceHtml(invoice, totals)).toBe(html);
    expect(html).toBe(golden(`${name}.html.golden`, html));
  });
});
