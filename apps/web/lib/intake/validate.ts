import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';

import {
  INTAKE_LIMITS,
  INTAKE_MIME,
  type IntakeErrorCode,
  type IntakeFileType,
} from '@durchschlag/core';
import { checkOoxml } from '@durchschlag/ooxml';

import { checkPdf } from './pdf';

// Safe intake, synchronous part (ADR-0013, security T1). The type is decided by the file's first bytes and its
// structure, never by its name or the Content-Type the browser sent. The page limit needs the isolated converter
// and is checked by the convert job.

export type UploadVerdict =
  | {
      readonly ok: true;
      readonly type: IntakeFileType;
      readonly mime: string;
      /** PDF with JavaScript or an OpenAction (flagged, not rejected). */
      readonly activeContent: boolean;
    }
  | { readonly ok: false; readonly code: IntakeErrorCode };

export type Magic = 'pdf' | 'zip' | 'cfb' | 'unknown';

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // PK\3\4 (an empty ZIP has no entries and is no OOXML anyway)
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // OLE compound file

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((b, i) => bytes[i] === b);

export function sniff(head: Uint8Array): Magic {
  if (startsWith(head, PDF)) return 'pdf';
  if (startsWith(head, ZIP)) return 'zip';
  if (startsWith(head, CFB)) return 'cfb';
  return 'unknown';
}

/** "EncryptedPackage" in UTF-16LE: the stream an encrypted DOCX/XLSX keeps inside its OLE container. */
const ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');

/** Streaming search for a byte pattern (the overlap keeps matches that span two chunks). */
async function fileContains(path: string, pattern: Buffer): Promise<boolean> {
  let carry = Buffer.alloc(0);
  for await (const chunk of createReadStream(path, {
    highWaterMark: 1024 * 1024,
  }) as AsyncIterable<Buffer>) {
    const window = Buffer.concat([carry, chunk]);
    if (window.includes(pattern)) return true;
    carry = window.subarray(-(pattern.length - 1));
  }
  return false;
}

async function readHead(path: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const head = new Uint8Array(8);
    const { bytesRead } = await file.read(head, 0, 8, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Checks an uploaded file on disk. `size` is the number of bytes the upload stream wrote. */
export async function validateUpload(path: string, size: number): Promise<UploadVerdict> {
  if (size === 0) return { ok: false, code: 'file_empty' };
  if (size > INTAKE_LIMITS.maxUploadBytes) return { ok: false, code: 'file_too_large' };

  switch (sniff(await readHead(path))) {
    case 'pdf': {
      const pdf = await checkPdf(path);
      return pdf.ok
        ? { ok: true, type: 'pdf', mime: INTAKE_MIME.pdf, activeContent: pdf.activeContent }
        : pdf;
    }
    case 'zip': {
      const ooxml = await checkOoxml(path);
      return ooxml.ok
        ? { ok: true, type: ooxml.type, mime: INTAKE_MIME[ooxml.type], activeContent: false }
        : ooxml;
    }
    case 'cfb':
      // An OLE container is either an encrypted OOXML file or a legacy .doc/.xls; neither is accepted.
      return {
        ok: false,
        code: (await fileContains(path, ENCRYPTED_PACKAGE))
          ? 'ooxml_encrypted'
          : 'type_not_allowed',
      };
    case 'unknown':
      return { ok: false, code: 'type_not_allowed' };
  }
}
