/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into arrays under noUncheckedIndexedAccess; a missing element fails the test anyway */
import { computeTotals } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { renderInvoiceHtml } from './html.js';
import { fixture, variant } from './test-support/fixtures.js';

const render = (invoice = fixture('spike-mixed-vat')) =>
  renderInvoiceHtml(invoice, computeTotals(invoice));

describe('renderInvoiceHtml', () => {
  it('escapes every value taken from the invoice', () => {
    const html = render(
      variant('spike-mixed-vat', (d) => {
        d.buyer = { ...d.buyer, name: '<script>alert("x")</script> & Co' };
        d.lines[0] = { ...d.lines[0]!, name: `<img src=x onerror='y'>` };
        d.note = '</p><iframe>';
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<iframe>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co');
    expect(html).toContain('&lt;img src=x onerror=&#39;y&#39;&gt;');
  });

  it('is deterministic and contains no clock: only dates of the invoice', () => {
    const html = render();
    expect(render()).toBe(html);
    const dates = [...html.matchAll(/\d{2}\.\d{2}\.\d{4}/g)].map((m) => m[0]);
    expect(new Set(dates)).toEqual(new Set(['14.12.2026', '12.12.2026', '28.12.2026']));
    expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}T|\d{2}:\d{2}:\d{2}/);
  });

  it('loads nothing from the network', () => {
    expect(render()).not.toMatch(/\b(src|href)=|@import|url\(/);
  });

  it('shows the German money format and the totals from core', () => {
    const html = render();
    expect(html).toContain('256,30 €');
    expect(html).toContain('Zahlbetrag');
    expect(html).toContain('DE89 3704 0044 0532 0130 00');
  });

  it('names the VAT rate of a document-level allowance or charge as such', () => {
    expect(render()).toContain('<td>Nachlass: Mengenrabatt (USt 7\u00a0%)</td>');
    expect(render(fixture('line-allowance-charge'))).toContain(
      // rateDe keeps number and % together with a no-break space.
      '<td>Zuschlag: Lieferung und Aufbau (USt 19\u00a0%)</td>',
    );
    expect(render()).not.toMatch(/Mengenrabatt \(\d/);
  });

  it('titles a 381 "Rechnungskorrektur", never "Gutschrift" (§ 14 Abs. 2 Satz 5 UStG)', () => {
    const html = render(fixture('credit-note-381'));
    expect(html).toContain('<h1>Rechnungskorrektur</h1>');
    expect(html).not.toContain('Gutschrift');
    expect(html).toContain('Erstattungsbetrag');
  });

  it('prints the exemption reason of a 0 % category', () => {
    expect(render(fixture('reverse-charge-ae'))).toContain(
      'Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)',
    );
  });
});
