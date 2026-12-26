import { describe, expect, it } from 'vitest';

import {
  applyCustomer,
  compareCustomer,
  type CustomerChoice,
  preselected,
  valueAt,
} from './customer';
import { DEMO_CASES } from './demo';
import { formFromDemo, type ReviewForm } from './model';

const demo = DEMO_CASES[0];
if (!demo) throw new Error('no demo case');
const extracted = formFromDemo(demo);
const form: ReviewForm = {
  ...extracted,
  issueDate: '2026-12-15',
  dueDate: '',
  buyerReference: '',
  xrechnung: false,
  buyer: { ...extracted.buyer, vatId: '', email: '' },
};
const customer: CustomerChoice = {
  id: '00000000-0000-4000-8000-000000000001',
  name: `${form.buyer.name} (Zentrale)`,
  street: form.buyer.street,
  postalCode: form.buyer.postalCode,
  city: form.buyer.city,
  country: form.buyer.country,
  vatId: 'DE987654328',
  email: 'rechnung@kunde.example',
  buyerReference: '',
  defaultFormat: 'xrechnung',
  paymentDays: 14,
  paymentTerms: '',
  skonto: [],
};

describe('comparing a customer with the form', () => {
  const proposals = compareCustomer(form, customer);

  it('lists only what differs, and tells additions from disagreements', () => {
    expect(proposals.map((p) => [p.path, p.kind])).toEqual([
      ['buyer.name', 'differs'],
      ['buyer.vatId', 'add'],
      ['buyer.email', 'add'],
      ['dueDate', 'add'],
      ['xrechnung', 'differs'],
    ]);
    expect(proposals.find((p) => p.path === 'dueDate')?.register).toBe('2026-12-29');
  });

  it('preselects the additions only', () => {
    expect([...preselected(proposals)]).toEqual(['buyer.vatId', 'buyer.email', 'dueDate']);
  });

  it('never overwrites what was not chosen', () => {
    const linked = applyCustomer(form, customer, new Set());
    expect(linked).toEqual({ ...form, customerId: customer.id });
    const additions = applyCustomer(form, customer, preselected(proposals));
    expect(additions.buyer.name).toBe(form.buyer.name);
    expect(additions.xrechnung).toBe(false);
    expect(additions.buyer.vatId).toBe('DE987654328');
    expect(additions.lines).toBe(form.lines);
  });

  it('writes exactly the chosen disagreement', () => {
    const next = applyCustomer(form, customer, new Set(['buyer.name', 'xrechnung']));
    expect(valueAt(next, 'buyer.name')).toBe(customer.name);
    expect(valueAt(next, 'xrechnung')).toBe('xrechnung');
    expect(next.buyer.vatId).toBe('');
    expect(next.dueDate).toBe('');
  });

  it('does not clear a field the register knows nothing about', () => {
    const typed = { ...form, buyer: { ...form.buyer, email: 'da@kunde.example' } };
    const silent = { ...customer, email: '' };
    expect(compareCustomer(typed, silent).find((p) => p.path === 'buyer.email')?.register).toBe('');
    expect(applyCustomer(typed, silent, new Set(['buyer.email'])).buyer.email).toBe(
      'da@kunde.example',
    );
  });
});

describe('payment terms and Skonto of a customer', () => {
  const rich = {
    ...customer,
    paymentTerms: 'Zahlbar in 14 Tagen.',
    skonto: [{ days: 7, percent: '2.5' }],
  };

  it('are proposed like every other field and written only when chosen', () => {
    const proposals = compareCustomer(form, rich);
    expect(proposals.find((p) => p.path === 'skonto')).toMatchObject({
      kind: 'add',
      register: '7/2,5',
    });
    expect(applyCustomer(form, rich, new Set()).skonto).toBe(form.skonto);
    const next = applyCustomer(form, rich, preselected(proposals));
    expect(next.skonto).toEqual([
      { days: '7', percent: '2,5' },
      { days: '', percent: '' },
    ]);
    expect(next.paymentTerms).toBe('Zahlbar in 14 Tagen.');
  });

  it('differ, and are not preselected, when the draft already has others', () => {
    const typed = {
      ...form,
      skonto: [
        { days: '10', percent: '1' },
        { days: '', percent: '' },
      ],
    };
    expect(preselected(compareCustomer(typed, rich)).has('skonto')).toBe(false);
  });
});
