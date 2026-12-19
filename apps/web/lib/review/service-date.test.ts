import { SERVICE_DATE_NOTE } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { demoCase, type ReviewSubject } from './demo';
import { evaluate, formFromDemo, stripServiceNote, type ReviewForm } from './model';

// The checkbox "Leistungsdatum entspricht Rechnungsdatum" (ADR-0017): checked, the service date IS the issue date and
// the invoice prints the sentence; unchecked, the date field comes back with what was typed in it.

const base = demoCase('baeckerei');
if (!base) throw new Error('demo case missing');

const subject = (note?: string): ReviewSubject => ({
  ...base,
  ...(note === undefined ? {} : { carry: { note } }),
});
const form = (change: Partial<ReviewForm> = {}): ReviewForm => ({
  ...formFromDemo(subject()),
  ...change,
});

describe('checked', () => {
  const f = form({ serviceSameAsIssue: true, deliveryDate: '' });
  const result = evaluate(f, subject());

  it('sets the service date to the issue date, without asking for the date field', () => {
    expect(result.problems.filter((p) => p.path === 'deliveryDate')).toEqual([]);
    expect(result.invoice?.delivery?.date).toBe(f.issueDate);
  });

  it('prints the sentence in the note', () => {
    expect(result.invoice?.note).toBe(`${SERVICE_DATE_NOTE}.`);
  });

  it('keeps a note that is already there, once', () => {
    const again = evaluate(f, subject(`Danke für Ihren Auftrag. ${SERVICE_DATE_NOTE}.`));
    expect(again.invoice?.note).toBe(`Danke für Ihren Auftrag. ${SERVICE_DATE_NOTE}.`);
    const plain = evaluate(f, subject('Danke für Ihren Auftrag.'));
    expect(plain.invoice?.note).toBe(`Danke für Ihren Auftrag. ${SERVICE_DATE_NOTE}.`);
  });

  it('follows the issue date when it changes', () => {
    const later = evaluate({ ...f, issueDate: '2026-12-05' }, subject());
    expect(later.invoice?.delivery?.date).toBe('2026-12-05');
  });
});

describe('unchecked again', () => {
  it('uses the date that was typed, which the checkbox never overwrote, and drops the sentence', () => {
    const typed = form({ deliveryDate: '2026-12-09', serviceSameAsIssue: false });
    const checked = { ...typed, serviceSameAsIssue: true };
    expect(checked.deliveryDate).toBe('2026-12-09'); // kept while checked
    const result = evaluate(typed, subject(`Danke. ${SERVICE_DATE_NOTE}.`));
    expect(result.invoice?.delivery?.date).toBe('2026-12-09');
    expect(result.invoice?.note).toBe('Danke.');
  });

  it('asks for a valid date again', () => {
    const result = evaluate(form({ deliveryDate: 'bald', serviceSameAsIssue: false }), subject());
    expect(result.problems.map((p) => p.path)).toContain('deliveryDate');
  });
});

describe('a saved draft comes back with the checkbox in the right state', () => {
  const saved = (deliveryDate: string, note: string | undefined): ReviewSubject => ({
    ...base,
    extraction: {
      ...base.extraction,
      issueDate: { value: '2026-12-01', confidence: 1 },
      deliveryDate: { value: deliveryDate, confidence: 1 },
      ...(note === undefined ? {} : { note: { value: note, confidence: 1 } }),
    },
    ...(note === undefined ? {} : { carry: { note } }),
  });

  it('same day and the sentence: checked, date field empty', () => {
    const f = formFromDemo(saved('2026-12-01', `${SERVICE_DATE_NOTE}.`));
    expect(f.serviceSameAsIssue).toBe(true);
    expect(f.deliveryDate).toBe('');
  });

  it('same day without the sentence, or the sentence with another day: not checked, date shown', () => {
    expect(formFromDemo(saved('2026-12-01', undefined))).toMatchObject({
      serviceSameAsIssue: false,
      deliveryDate: '2026-12-01',
    });
    expect(formFromDemo(saved('2026-11-30', `${SERVICE_DATE_NOTE}.`))).toMatchObject({
      serviceSameAsIssue: false,
      deliveryDate: '2026-11-30',
    });
  });

  it('checked, unchecked and checked again gives the same invoice', () => {
    const subj = saved('2026-12-01', `${SERVICE_DATE_NOTE}.`);
    const f = formFromDemo(subj);
    const first = evaluate(f, subj).invoice;
    const toggled = evaluate(
      { ...f, serviceSameAsIssue: false, deliveryDate: '2026-11-20' },
      subj,
    ).invoice;
    const back = evaluate({ ...f, serviceSameAsIssue: true }, subj).invoice;
    expect(toggled?.delivery?.date).toBe('2026-11-20');
    expect(back).toEqual(first);
  });
});

describe('stripServiceNote', () => {
  it.each([
    [`${SERVICE_DATE_NOTE}.`, undefined],
    [SERVICE_DATE_NOTE.toUpperCase(), undefined],
    [`Danke. ${SERVICE_DATE_NOTE}.`, 'Danke.'],
    ['Danke.', 'Danke.'],
    [undefined, undefined],
  ])('%s', (note, expected) => {
    expect(stripServiceNote(note)).toBe(expected);
  });
});
