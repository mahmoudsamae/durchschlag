import { createReadStream } from 'node:fs';

import type { IntakeErrorCode } from '@durchschlag/core';

// PDF check of ADR-0013, without parsing the object graph (that happens only in the isolated converter): a byte scan
// for the header, the end marker and PDF name tokens. Names are decoded (`/Encr#79pt` is `/Encrypt`), so the hex
// escape of the PDF syntax cannot hide them.
//  - /Encrypt anywhere: rejected (the converter and the reviewer could not read it).
//  - /JavaScript, /JS, /OpenAction, /AA, /Launch: flagged only. The review viewer (pdf.js) never runs scripts.
// Honest limit: names inside compressed object streams are not seen. That only affects the flag; an encryption
// dictionary is referenced from the trailer or the xref stream dictionary, which are never compressed.

export type PdfVerdict =
  | { readonly ok: true; readonly activeContent: boolean }
  | { readonly ok: false; readonly code: IntakeErrorCode };

const HEADER = /^%PDF-(1\.[0-7]|2\.0)/;
const ACTIVE = new Set(['JavaScript', 'JS', 'OpenAction', 'AA', 'Launch']);
const TAIL_BYTES = 1024;
const MAX_NAME = 64;

const isWhite = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
// ( ) < > [ ] { } / %
const isDelimiter = (b: number) =>
  b === 0x28 ||
  b === 0x29 ||
  b === 0x3c ||
  b === 0x3e ||
  b === 0x5b ||
  b === 0x5d ||
  b === 0x7b ||
  b === 0x7d ||
  b === 0x2f ||
  b === 0x25;
const hexValue = (b: number): number =>
  b >= 0x30 && b <= 0x39
    ? b - 0x30
    : b >= 0x41 && b <= 0x46
      ? b - 0x37
      : b >= 0x61 && b <= 0x66
        ? b - 0x57
        : -1;

/** Streaming scanner for PDF name tokens; state survives chunk boundaries. */
export class PdfNameScanner {
  private inName = false;
  private name = '';
  private hex = -1; // -1: no escape; 0: '#' seen; 1..: first digit + 1
  readonly names = new Set<string>();

  write(chunk: Uint8Array): void {
    for (const b of chunk) {
      if (this.inName) {
        if (this.hex === 0) {
          const v = hexValue(b);
          if (v >= 0) {
            this.hex = v + 1;
            continue;
          }
          this.hex = -1; // a lone '#' is kept literally
          this.append('#');
        } else if (this.hex > 0) {
          const v = hexValue(b);
          if (v >= 0) {
            this.append(String.fromCharCode((this.hex - 1) * 16 + v));
            this.hex = -1;
            continue;
          }
          this.hex = -1;
        }
        if (isWhite(b) || isDelimiter(b)) {
          this.end();
        } else if (b === 0x23) {
          this.hex = 0;
          continue;
        } else {
          this.append(String.fromCharCode(b));
          continue;
        }
      }
      if (b === 0x2f) {
        this.inName = true;
        this.name = '';
        this.hex = -1;
      }
    }
  }

  close(): void {
    if (this.inName) this.end();
  }

  private append(c: string): void {
    if (this.name.length < MAX_NAME) this.name += c;
  }

  private end(): void {
    this.inName = false;
    if (this.name === 'Encrypt' || ACTIVE.has(this.name)) this.names.add(this.name);
  }
}

/** Checks a PDF file on disk, streaming. */
export async function checkPdf(path: string): Promise<PdfVerdict> {
  const scanner = new PdfNameScanner();
  let first = true;
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path, {
    highWaterMark: 1024 * 1024,
  }) as AsyncIterable<Buffer>) {
    if (first) {
      first = false;
      if (!HEADER.test(chunk.subarray(0, 16).toString('latin1'))) {
        return { ok: false, code: 'pdf_malformed' };
      }
    }
    scanner.write(chunk);
    tail = Buffer.concat([tail, chunk]).subarray(-TAIL_BYTES);
  }
  scanner.close();
  if (first || !tail.toString('latin1').includes('%%EOF'))
    return { ok: false, code: 'pdf_malformed' };
  if (scanner.names.has('Encrypt')) return { ok: false, code: 'pdf_encrypted' };
  return { ok: true, activeContent: [...scanner.names].some((n) => ACTIVE.has(n)) };
}
