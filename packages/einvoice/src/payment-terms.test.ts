import { computeTotals, runChecks } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { checkFormat } from './format-checks.js';
import { renderInvoiceHtml } from './html.js';
import { at, parseXml } from './safe-xml.js';
import { fixture, SELLER_CONTACT, variant } from './test-support/fixtures.js';
import { generateXml } from './xml.js';

const NBSP = String.fromCharCode(0xa0);
const FORMATS = ['zugferd', 'xrechnung'] as const;
const options = { sellerContact: SELLER_CONTACT };

/** BT-20 as it stands in the XML. */
async function bt20(invoice: ReturnType<typeof fixture>, format: (typeof FORMATS)[number]) {
  const xml = await generateXml(invoice, format, options);
  if (!xml.ok) throw new Error(xml.error.message);
  const raw = /<ram:SpecifiedTradePaymentTerms>\s*<ram:Description>([^<]*)<\/ram:Description>/.exec(
    xml.value,
  )?.[1];
  const root = parseXml(xml.value);
  if (!root.ok) throw new Error(root.error.message);
  return { raw, xml: xml.value, root: root.value, at };
}

describe('BT-20 with Skonto', () => {
  it.each(FORMATS)(
    '%s: sentence, due date, entry and a final line break, exactly',
    async (format) => {
      const { raw } = await bt20(fixture('skonto'), format);
      expect(raw).toBe(
        `Bei Zahlung bis zum 28.12.2026 gewähren wir 2${NBSP}% Skonto (5,13${NBSP}€).\n` +
          'Zahlbar bis zum 28.12.2026 ohne Abzug.\n' +
          '#SKONTO#TAGE=14#PROZENT=2.00#\n',
      );
    },
  );

  it.each(FORMATS)('%s: two levels, with the invoice’s own terms', async (format) => {
    const { raw } = await bt20(fixture('skonto-two-levels'), format);
    expect(raw?.split('\n')).toEqual([
      expect.stringContaining('21.12.2026 gewähren wir 3'),
      expect.stringContaining(`24.12.2026 gewähren wir 1,5${NBSP}%`),
      'Sonst zahlbar bis zum 28.12.2026 ohne Abzug.',
      '#SKONTO#TAGE=7#PROZENT=3.00#',
      '#SKONTO#TAGE=10#PROZENT=1.50#',
      '',
    ]);
  });

  it('without Skonto the invoice’s own terms replace the company default', async () => {
    const own = variant('spike-mixed-vat', (d) => {
      d.paymentTerms = 'Zahlbar sofort.';
    });
    expect((await bt20(own, 'zugferd')).raw).toBe('Zahlbar sofort.');
  });

  it('shows the sentences on the page and leaves the machine entries to the XML', () => {
    const invoice = fixture('skonto');
    const html = renderInvoiceHtml(invoice, computeTotals(invoice));
    expect(html).toContain(`Skonto (5,13${NBSP}€).`);
    expect(html).not.toContain('#SKONTO#');
    expect(html).not.toContain('Zahlbar innerhalb');
  });

  it('changes no amount: lines, VAT, totals and the core findings are those without Skonto', () => {
    for (const percent of ['0.01', '1', '2.5', '33.33', '99.99']) {
      for (const days of [1, 7, 14]) {
        const withSkonto = variant('spike-mixed-vat', (d) => {
          d.skonto = [{ days, percent }];
        });
        const without = fixture('spike-mixed-vat');
        expect(computeTotals(withSkonto)).toEqual(computeTotals(without));
        expect(runChecks(withSkonto)).toEqual(runChecks(without));
      }
    }
  });

  it('writes the same monetary summation and VAT breakdown with and without', async () => {
    const amounts = (xml: string) => xml.match(/<ram:(\w*Amount)[^>]*>[^<]*<\/ram:\1>/g);
    const without = await bt20(fixture('spike-mixed-vat'), 'xrechnung');
    const withSkonto = await bt20(
      variant('spike-mixed-vat', (d) => {
        d.skonto = [{ days: 14, percent: '2' }];
      }),
      'xrechnung',
    );
    expect(amounts(withSkonto.xml)).toEqual(amounts(without.xml));
  });

  it.each(FORMATS)('%s: refuses "#" in free text and a period beyond the due date', (format) => {
    const hash = variant('spike-mixed-vat', (d) => {
      d.payment = { ...(d.payment as NonNullable<typeof d.payment>), paymentTerms: '#1' };
    });
    const late = variant('spike-mixed-vat', (d) => {
      d.skonto = [{ days: 30, percent: '2' }];
    });
    expect(checkFormat(hash, format, options).map((f) => f.ruleId)).toContain('DS-SKONTO-TEXT');
    expect(checkFormat(late, format, options).map((f) => f.ruleId)).toContain('DS-SKONTO-DAYS');
  });
});
