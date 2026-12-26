import { describe, expect, it } from 'vitest';

import { JOB_STATUSES, JOB_TYPES, JobPayloadSchema } from './jobs.js';

const ID = '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b';

describe('job queue contract', () => {
  it('lists the statuses of the queue', () => {
    expect([...JOB_STATUSES]).toEqual(['queued', 'running', 'done', 'failed', 'dead']);
    expect([...JOB_TYPES]).toEqual([
      'noop',
      'convert',
      'extract',
      'validate',
      'render_artifacts',
      'export',
      'billing_sync',
      'receive',
      'incoming_validate',
    ]);
  });

  it('accepts named ids only', () => {
    expect(JobPayloadSchema.safeParse({}).success).toBe(true);
    expect(JobPayloadSchema.safeParse({ documentId: ID }).success).toBe(true);
  });

  it('rejects anything that is not an id: file names, free text, nested data', () => {
    expect(JobPayloadSchema.safeParse({ fileName: 'Rechnung Müller.docx' }).success).toBe(false);
    expect(JobPayloadSchema.safeParse({ documentId: { id: ID } }).success).toBe(false);
    expect(JobPayloadSchema.safeParse({ 'bad key': ID }).success).toBe(false);
  });

  it('rejects more than ten ids', () => {
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`id${String(i)}`, ID]));
    expect(JobPayloadSchema.safeParse(many).success).toBe(false);
  });
});
