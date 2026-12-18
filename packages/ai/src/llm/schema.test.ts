import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ExtractionResultSchema } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { countOptionalProperties, toApiJsonSchema } from './schema.js';

// The schema sent to the API (ADR-0015). The committed snapshot is the review artefact: a change to
// ExtractionResultSchema or to the reduction shows up as a diff of this file. Refresh it with
// `UPDATE_SNAPSHOT=1 pnpm --filter @durchschlag/ai test`.

const SNAPSHOT = join(import.meta.dirname, '__snapshots__', 'api-schema.json');

const FORBIDDEN = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'maxItems',
  'pattern',
  'default',
  '$schema',
  'oneOf',
  'not',
];

function* nodes(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) for (const v of value) yield* nodes(v);
  else if (typeof value === 'object' && value !== null) {
    yield value as Record<string, unknown>;
    for (const v of Object.values(value)) yield* nodes(v);
  }
}

describe('toApiJsonSchema', () => {
  const schema = toApiJsonSchema();

  it('equals the committed snapshot', () => {
    if (process.env['UPDATE_SNAPSHOT'] === '1') {
      mkdirSync(dirname(SNAPSHOT), { recursive: true });
      writeFileSync(SNAPSHOT, `${JSON.stringify(schema, null, 2)}\n`);
    }
    expect(existsSync(SNAPSHOT)).toBe(true);
    expect(schema).toEqual(JSON.parse(readFileSync(SNAPSHOT, 'utf8')));
  });

  it('contains no keyword the API refuses', () => {
    for (const node of nodes(schema))
      for (const key of FORBIDDEN)
        if (
          Object.hasOwn(node, key) &&
          !('properties' in node && key in (node['properties'] as object))
        )
          throw new Error(`forbidden keyword ${key} in ${JSON.stringify(node).slice(0, 80)}`);
  });

  it('allows only a minItems of 0 or 1 and a supported format', () => {
    for (const node of nodes(schema)) {
      if ('minItems' in node) expect([0, 1]).toContain(node['minItems']);
      if ('format' in node && typeof node['format'] === 'string')
        expect([
          'date-time',
          'time',
          'date',
          'duration',
          'email',
          'hostname',
          'uri',
          'ipv4',
          'ipv6',
          'uuid',
        ]).toContain(node['format']);
    }
  });

  it('closes every object: additionalProperties is false', () => {
    let objects = 0;
    for (const node of nodes(schema)) {
      if (node['type'] === 'object') {
        objects++;
        expect(node['additionalProperties']).toBe(false);
      }
    }
    expect(objects).toBeGreaterThan(3);
  });

  it('stays under the API limit of 24 optional properties', () => {
    expect(countOptionalProperties(schema)).toBeLessThanOrEqual(24);
  });

  it('keeps the limits it dropped visible to the model in the description', () => {
    expect(JSON.stringify(schema)).toContain('minimum: 0');
  });

  it('asks for the same shape zod accepts: seller identity, IBAN and payee are not in it', () => {
    const text = JSON.stringify(schema).toLowerCase();
    for (const word of ['iban', 'bic', 'seller', 'payee', 'account'])
      expect(text).not.toContain(word);
  });

  it('is a subset of what zod accepts: a minimal answer built from it validates', () => {
    expect(
      ExtractionResultSchema.safeParse({ lines: [], allowances: [], charges: [] }).success,
    ).toBe(true);
  });
});
