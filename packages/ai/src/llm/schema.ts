import { ExtractionResultSchema } from '@durchschlag/core';
import { z } from 'zod';

// The JSON schema sent to the API to constrain the model's output (output_config.format, ADR-0015).
//
// It is DERIVED from the strict ExtractionResultSchema of packages/core, then reduced to what the API accepts. The
// reduction is only a hint to the model: zod stays the only authority on the answer (validate.ts), so a keyword that
// is dropped here is still enforced there. Checked against the structured-outputs page of the API docs (read
// 2026-12-17; its supported/unsupported lists were summarised by the reader, so the snapshot test is the guard):
//   - dropped: minimum, maximum, exclusiveMinimum/Maximum, multipleOf, minLength, maxLength, maxItems, pattern,
//     default, $schema, title, and a minItems above 1 (only 0 and 1 are accepted);
//   - kept: type, properties, required, items, enum, const, $ref/$defs, anyOf, description, a supported `format`;
//   - every object gets `additionalProperties: false` (any other value is a 400);
//   - what was dropped is appended to the description, as the official SDK helpers do, so the model still sees it.
// The API allows at most 24 optional parameters in a JSON output schema, so two fields we do not need from a model
// (`note`, `deliveryDate`) are not sent. The schema test counts the optional properties and fails above 24.

/** Fields of ExtractionResult the model is not asked for. A model may still return them: zod accepts them. */
const NOT_REQUESTED = { note: true, deliveryDate: true } as const;

const SUPPORTED_FORMATS = new Set([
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
]);

/** Keywords removed because the API refuses them, and noted in the description. */
const NOTED = ['minimum', 'maximum', 'minLength', 'maxLength', 'maxItems'] as const;
const DROPPED = new Set<string>([
  ...NOTED,
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'pattern',
  'default',
  '$schema',
  'title',
  'id',
]);

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function reduce(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(reduce);
  if (!isObject(node)) return node;
  const out: Json = {};
  const notes: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED.has(key)) {
      if ((NOTED as readonly string[]).includes(key))
        notes.push(`${key}: ${JSON.stringify(value)}`);
      continue;
    }
    if (key === 'minItems') {
      if (value === 0 || value === 1) out[key] = value;
      continue;
    }
    if (key === 'format') {
      if (typeof value === 'string' && SUPPORTED_FORMATS.has(value)) out[key] = value;
      continue;
    }
    // Property maps and $defs hold schemas by name: reduce each value, keep the names.
    if ((key === 'properties' || key === '$defs' || key === 'definitions') && isObject(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reduce(v)]));
      continue;
    }
    out[key] = reduce(value);
  }
  if (out['type'] === 'object' || 'properties' in out) out['additionalProperties'] = false;
  if (notes.length > 0) {
    const text = `(${notes.join(', ')})`;
    out['description'] =
      typeof out['description'] === 'string' ? `${out['description']} ${text}` : text;
  }
  return out;
}

/** The schema for `output_config.format.schema`. */
export function toApiJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ExtractionResultSchema.omit(NOT_REQUESTED), { io: 'output' });
  return reduce(schema) as Record<string, unknown>;
}

/** Properties not listed in `required`, over the whole schema (the API allows 24). Exported for the schema test. */
export function countOptionalProperties(schema: unknown): number {
  let count = 0;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!isObject(node)) return;
    const props = node['properties'];
    if (isObject(props)) {
      const required = Array.isArray(node['required']) ? node['required'] : [];
      count += Object.keys(props).filter((k) => !required.includes(k)).length;
    }
    Object.values(node).forEach(walk);
  };
  walk(schema);
  return count;
}
