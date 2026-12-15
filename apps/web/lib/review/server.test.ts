import { describe, expect, it } from 'vitest';

import { DEMO_CASES } from './demo';
import { formFromDemo } from './model';
import { DRAFT_NUMBER, draftInvoice, draftXml } from './server';

describe('draftXml (X-ray)', () => {
  // AGENTS.md rule 8: the GuidelineID comes from the target format, never from input.
  it.each(DEMO_CASES.map((d) => [d.id, d]))(
    '%s: EN 16931 GuidelineID and the placeholder number',
    async (id, demo) => {
      const result = await draftXml(id, formFromDemo(demo));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.xml).toContain(
        '<ram:GuidelineSpecifiedDocumentContextParameter>\n\t\t\t<ram:ID>urn:cen.eu:en16931:2017</ram:ID>',
      );
      expect(result.xml).toContain(`<ram:ID>${DRAFT_NUMBER}</ram:ID>`);
    },
  );

  it('reflects an edit of the draft', async () => {
    const demo = DEMO_CASES[0];
    if (!demo) throw new Error('no demo');
    const form = formFromDemo(demo);
    const edited = {
      ...form,
      lines: form.lines.map((l, i) => (i === 1 ? { ...l, quantity: '51' } : l)),
    };
    const result = await draftXml(demo.id, edited);
    expect(result.ok && result.xml).toMatch(
      /<ram:BilledQuantity unitCode="\w+">51<\/ram:BilledQuantity>/,
    );
  });

  it('takes seller and IBAN from the master data, never from the request', () => {
    const demo = DEMO_CASES[0];
    if (!demo) throw new Error('no demo');
    const forged = { ...formFromDemo(demo), seller: { iban: 'DE00000000000000000000' } };
    expect(draftInvoice(demo.id, forged)).toEqual({ ok: false, reason: 'invalid' });
    const draft = draftInvoice(demo.id, formFromDemo(demo));
    expect(draft.ok && draft.invoice.payment?.iban).toBe(demo.master.payment.iban);
  });

  it('rejects unknown demos, malformed and oversized input', async () => {
    const demo = DEMO_CASES[0];
    if (!demo) throw new Error('no demo');
    const form = formFromDemo(demo);
    expect(await draftXml('nope', form)).toEqual({ ok: false, reason: 'unknown-demo' });
    expect(await draftXml(demo.id, { ...form, lines: [] })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    const many = Array.from({ length: 51 }, () => form.lines[0]);
    expect(await draftXml(demo.id, { ...form, lines: many })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await draftXml(demo.id, { ...form, issueDate: '' })).toEqual({
      ok: false,
      reason: 'incomplete',
    });
  });
});
