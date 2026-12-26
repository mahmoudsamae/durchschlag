import { describe, expect, it } from 'vitest';

import { looksLikeXml } from './upload';

describe('XML by its first bytes', () => {
  it('accepts a BOM and white space before the first tag, and UTF-16', () => {
    for (const bytes of ['<?xml', '\r\n  <a', '\ufeff<a']) {
      expect(looksLikeXml(Buffer.from(bytes))).toBe(true);
    }
    expect(looksLikeXml(Buffer.from([0xff, 0xfe, 0x3c, 0x00]))).toBe(true);
    for (const bytes of ['', 'a<b', '  ', '{"<":1}', '%PDF-']) {
      expect(looksLikeXml(Buffer.from(bytes)), bytes).toBe(false);
    }
  });
});
