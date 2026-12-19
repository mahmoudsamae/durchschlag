import { describe, expect, it } from 'vitest';

import { checkFinalizeDates, hasServiceDate, SERVICE_DATE_NOTE } from './date-checks.js';

const base = { issueDate: '2026-12-10', delivery: { date: '2026-12-09' } } as const;
const ids = (...args: Parameters<typeof checkFinalizeDates>) =>
  checkFinalizeDates(...args).map((f) => f.ruleId);

describe('issue date', () => {
  it('today and earlier are fine; tomorrow is not', () => {
    expect(ids(base, '2026-12-10', null)).toEqual([]);
    expect(ids(base, '2026-12-11', null)).toEqual([]);
    expect(ids(base, '2026-12-09', null)).toEqual(['DS-DATE-FUTURE']);
  });

  it('may equal, but not precede, the latest date of the range', () => {
    expect(ids(base, '2026-12-18', '2026-12-10')).toEqual([]);
    expect(ids(base, '2026-12-18', '2026-12-01')).toEqual([]);
    expect(ids(base, '2026-12-18', '2026-12-11')).toEqual(['DS-DATE-ORDER']);
  });

  it('names the date to choose, in German format', () => {
    const [finding] = checkFinalizeDates(base, '2026-12-18', '2026-12-11');
    expect(finding?.message.de).toContain('11.12.2026');
    expect(finding?.path).toBe('issueDate');
  });
});

describe('service date', () => {
  it.each([
    ['a date', { delivery: { date: '2026-12-01' } }],
    ['a period start', { period: { start: '2026-12-01' } }],
    ['a period end', { period: { end: '2026-12-31' } }],
    ['the sentence', { note: `Danke! ${SERVICE_DATE_NOTE}.` }],
    ['the sentence in other case', { note: SERVICE_DATE_NOTE.toUpperCase() }],
  ])('is present with %s', (_label, extra) => {
    expect(hasServiceDate(extra)).toBe(true);
  });

  it('is missing with nothing, or with an unrelated note', () => {
    expect(hasServiceDate({})).toBe(false);
    expect(hasServiceDate({ note: 'Vielen Dank für Ihren Auftrag' })).toBe(false);
    expect(ids({ issueDate: '2026-12-10' }, '2026-12-18', null)).toEqual(['DS-SERVICE-DATE']);
    expect(checkFinalizeDates({ issueDate: '2026-12-10' }, '2026-12-18', null)[0]?.path).toBe(
      'deliveryDate',
    );
  });

  it('reports all problems at once', () => {
    expect(ids({ issueDate: '2026-12-20' }, '2026-12-18', '2026-12-25')).toEqual([
      'DS-DATE-FUTURE',
      'DS-DATE-ORDER',
      'DS-SERVICE-DATE',
    ]);
  });
});

describe('germanToday', () => {
  it('is the German calendar date, also when UTC is still the day before', async () => {
    const { germanToday } = await import('./date-checks.js');
    expect(germanToday(Date.UTC(2026, 11, 17, 23, 30))).toBe('2026-12-18'); // 00:30 in Berlin (UTC+1)
    expect(germanToday(Date.UTC(2026, 5, 17, 21, 59))).toBe('2026-06-17'); // 23:59 in Berlin (UTC+2)
    expect(germanToday(Date.UTC(2026, 5, 17, 22, 0))).toBe('2026-06-18');
  });
});
