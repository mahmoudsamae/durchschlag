import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { at, findAll, parseXml } from './safe-xml.js';

// Hostile input: a report could come from a compromised or impersonated service. Each payload below would leak a
// file, call out over the network or blow up memory in a parser that honours DTDs. Here none of them is resolved:
// the secret never appears, the canary server is never contacted, and the parse is refused.

const SECRET = 'TOP-SECRET-CANARY-9f2c';
let secretFile: string;
let canaryHits = 0;
let canaryUrl: string;
const server = createServer((_req, res) => {
  canaryHits += 1;
  res.end(SECRET);
});

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xxe-'));
  secretFile = join(dir, 'secret.txt');
  writeFileSync(secretFile, SECRET);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  canaryUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/x`;
});
afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    }),
);

describe('parseXml refuses DTDs and entities', () => {
  const payloads = () => ({
    'external file entity (XXE)': `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "${pathToFileURL(secretFile).href}">]><r>&x;</r>`,
    'external http entity (SSRF)': `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "${canaryUrl}">]><r>&x;</r>`,
    'parameter entity': `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY % p SYSTEM "${canaryUrl}"> %p;]><r/>`,
    'external DTD': `<?xml version="1.0"?><!DOCTYPE r SYSTEM "${canaryUrl}"><r/>`,
    'billion laughs': `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "lol"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]><r>&d;</r>`,
    'internal entity': `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x "expanded">]><r>&x;</r>`,
  });

  it.each([
    'external file entity (XXE)',
    'external http entity (SSRF)',
    'parameter entity',
    'external DTD',
    'billion laughs',
    'internal entity',
  ] as const)('%s: refused, nothing resolved', async (name) => {
    const r = parseXml(payloads()[name]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/document type declarations are not accepted/);
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(JSON.stringify(r)).not.toContain('lollol');
    // Give an outgoing request time to arrive if one had been made.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(canaryHits).toBe(0);
  });

  it('refuses an undeclared entity instead of passing it through', () => {
    expect(parseXml('<r>&x;</r>').ok).toBe(false);
  });

  it('expands only the predefined entities and character references', () => {
    const r = parseXml('<r a="&quot;q&quot;">&lt;&amp;&gt;&#65;&#x42;</r>');
    expect(r.ok && r.value.text).toBe('<&>AB');
    expect(r.ok && r.value.attributes.a).toBe('"q"');
  });
});

describe('parseXml limits and structure', () => {
  it('enforces size, depth and element limits', () => {
    const limits = { maxChars: 1000, maxDepth: 3, maxElements: 5 };
    expect(parseXml(`<r>${'x'.repeat(2000)}</r>`, limits).ok).toBe(false);
    expect(parseXml('<a><b><c><d/></c></b></a>', limits).ok).toBe(false);
    expect(parseXml('<a><b/><b/><b/><b/><b/></a>', limits).ok).toBe(false);
    expect(parseXml('<a><b><c/></b></a>', limits).ok).toBe(true);
  });

  it('rejects malformed XML and an empty document', () => {
    expect(parseXml('<a><b></a>').ok).toBe(false);
    expect(parseXml('').ok).toBe(false);
  });

  it('resolves namespaces and finds elements', () => {
    const r = parseXml(
      '<p:a xmlns:p="urn:x" xmlns="urn:d"><b k="1">t<![CDATA[<c>]]></b><p:b/></p:a>',
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.name).toBe('a');
    expect(r.value.uri).toBe('urn:x');
    expect(findAll(r.value, 'b')).toHaveLength(2);
    expect(findAll(r.value, 'b', 'urn:d')).toHaveLength(1);
    expect(at(r.value, ['b'])?.text).toBe('t<c>');
    expect(at(r.value, ['b'])?.attributes).toEqual({ k: '1' });
    expect(at(r.value, ['missing'])).toBeUndefined();
  });
});
