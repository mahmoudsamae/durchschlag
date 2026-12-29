import { describe, expect, it } from 'vitest';

import { errorName, LOG_FIELD_NAMES, logLine, safeLogFields } from './log-fields.js';

const AT = new Date('2026-12-28T10:00:00Z');
const UUID = '3f2b8c1e-0a4d-4a55-9c1e-1f2a3b4c5d6e';
const GOOD: Record<string, unknown> = {
  worker_id: 'host-1-1234-ab12cd',
  job_id: UUID,
  trace_id: 'ab'.repeat(16),
  type: 'incoming_validate',
  attempt: 2,
  duration_ms: 120,
  code: 'pdf_unreadable',
  status: 'queued',
  method: 'POST',
  route: '/api/invoices/uploads/[documentId]',
  tier: 'small',
  model: 'claude-haiku-5-5',
  input_tokens: 10,
  output_tokens: 20,
  cost_micros: 30,
  latency_ms: 40,
  redactions: 0,
  outcome: 'accepted',
  reused: false,
  storage_key: `${UUID}/final/${'a'.repeat(64)}.xml`,
};

/** What must never be in a log (fictitious). */
const SECRETS = [
  'Bäckerei Muster GmbH',
  'Max Mustermann',
  'max@example.test',
  'DE89370400440532013000',
  'DE89 3704 0044 0532 0130 00',
  'DE123456789',
  'RE-2026-0001',
  'Rechnung Müller.docx',
  'rechnung-1.pdf',
  'sk_test_51Habcdefghijkl',
  'cus_Nq3xY7z9Kp2LmA',
  'q8Zx3vT1mK9pLs2RyW7dNfB4cHgJ6uEaQoXiVtMnPzY',
  '/invoices/3f2b8c1e-0a4d-4a55-9c1e-1f2a3b4c5d6e',
  '/login/confirm?token=abc',
  'postgres://app:geheim@127.0.0.1/db',
  '<Invoice>1.234,56</Invoice>',
  'relation "x" does not exist: Mustermann',
];

describe('the allow list of the logs', () => {
  it('lets through every field with a proper value', () => {
    expect(Object.keys(GOOD).sort()).toEqual([...LOG_FIELD_NAMES].sort());
    expect(safeLogFields(GOOD)).toEqual(GOOD);
    for (const code of [
      'SIGTERM',
      'not_enabled',
      'dry-run',
      'BR-DE-15',
      'TypeError',
      'pdf_a3',
      'http_503',
    ])
      expect(safeLogFields({ code }), code).toEqual({ code });
    for (const route of ['/', 'other', '/invoices/[id]/review'])
      expect(safeLogFields({ route }), route).toEqual({ route });
    for (const status of [200, '12', 'lease_lost'])
      expect(safeLogFields({ status }), String(status)).toEqual({ status });
  });

  it('drops every other field, whatever it holds', () => {
    const fields = {
      file_name: 'x',
      email: 'a@example.test',
      payload: {},
      error: new Error('x'),
      message: 'x',
    };
    expect(safeLogFields(fields)).toEqual({});
    expect(safeLogFields(Object.create({ code: 'inherited' }) as Record<string, unknown>)).toEqual(
      {},
    );
  });

  it('never prints a name, an address, an IBAN, a number, a token or content, in any field or in the message', () => {
    // worker_id is left out: it comes from our own configuration and may be any word.
    const names = LOG_FIELD_NAMES.filter((name) => name !== 'worker_id');
    for (const secret of SECRETS) {
      const everywhere = Object.fromEntries(names.map((name) => [name, secret]));
      const line = logLine(AT, 'error', secret, everywhere);
      expect(line, secret).not.toContain(secret);
      for (const value of Object.values(JSON.parse(line) as Record<string, unknown>).slice(2))
        expect(value, secret).toBe('invalid');
    }
  });

  it('refuses objects, arrays and odd numbers', () => {
    for (const value of [{ a: 1 }, ['x'], null, NaN, -1, 1.5, Infinity, 10n])
      for (const name of LOG_FIELD_NAMES)
        expect(safeLogFields({ [name]: value })[name], name).toBe('invalid');
  });

  it('is one line of JSON, and leaves undefined out', () => {
    const line = logLine(AT, 'info', 'job done', { type: 'noop', code: undefined });
    expect(line).toBe(
      '{"ts":"2026-12-28T10:00:00.000Z","level":"info","msg":"job done","type":"noop"}',
    );
    expect(logLine(AT, 'info', 'x\n{"level":"error"}')).not.toContain('\n');
  });

  it('names an error by its class', () => {
    class NotFoundError extends Error {
      override name = 'NotFoundError';
    }
    expect(errorName(new NotFoundError('Mustermann'))).toBe('NotFoundError');
    expect(errorName('Mustermann')).toBe('Error');
    const renamed = new Error('x');
    renamed.name = 'Max Mustermann';
    expect(errorName(renamed)).toBe('Error');
  });
});
