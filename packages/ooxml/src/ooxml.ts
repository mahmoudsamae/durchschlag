import { type ExtractionErrorCode, INTAKE_LIMITS, type IntakeErrorCode } from '@durchschlag/core';
import { SaxesParser } from 'saxes';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

// OOXML (DOCX, XLSX) reader of ADR-0013, shared by the upload check (web) and text extraction (worker, ADR-0014), so
// there is exactly one ZIP and XML parser for untrusted office files. Two passes over the ZIP, nothing is ever
// written to disk:
//  1. the central directory only: entry count, names, encryption, declared sizes and ratios, macro parts, required
//     parts. Cheap, and it rejects most attacks before a single byte is inflated;
//  2. every entry is inflated into a counter (yauzl's validateEntrySizes makes a lying size header an error), and
//     only `[Content_Types].xml` and `*.rels` are kept and parsed: macro content types, DOCTYPE (XXE, billion
//     laughs) and external relationships. Extraction asks for more parts (document.xml, sheets); they are kept under
//     their own cap and parsed by the caller with `parseXml`, which refuses any DOCTYPE as well.

export type OoxmlCode = IntakeErrorCode | Extract<ExtractionErrorCode, 'text_too_long'>;

export type OoxmlVerdict =
  | { readonly ok: true; readonly type: 'docx' | 'xlsx' }
  | { readonly ok: false; readonly code: IntakeErrorCode };

export type OoxmlParts =
  | {
      readonly ok: true;
      readonly type: 'docx' | 'xlsx';
      /** Requested parts by lower-case name, as UTF-8 text. */
      readonly parts: ReadonlyMap<string, string>;
    }
  | { readonly ok: false; readonly code: OoxmlCode };

/** Largest content part kept for extraction (document.xml, a sheet, sharedStrings.xml). */
export const MAX_CONTENT_PART_BYTES = 16 * 1024 * 1024;

const reject = (code: IntakeErrorCode): OoxmlVerdict => ({ ok: false, code });

class Rejection extends Error {
  constructor(readonly code: OoxmlCode) {
    super(code);
  }
}

/** Relationship types that may point outside the package: hyperlinks are never fetched when a document renders. */
const HYPERLINK_TYPES = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink',
]);

const MACRO_PART = /(^|\/)vba(Project\.bin|Data\.xml)$/i;
const MACRO_CONTENT_TYPE = /macroEnabled|vbaProject|vbaData/i;

/** Absolute, drive-relative, `..`, backslashes or control characters: a name that could leave an extraction root. */
/** C0 control characters, DEL, and (with `space`) the space. */
function hasControl(text: string, space = false): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (space && code === 0x20)) return true;
  }
  return false;
}

export function unsafeEntryName(name: string): boolean {
  return (
    name === '' ||
    name.startsWith('/') ||
    /^[a-zA-Z]:/.test(name) ||
    name.includes('\\') ||
    hasControl(name) ||
    name.split('/').some((segment) => segment === '..')
  );
}

/**
 * Only http(s) and mailto. Everything else is refused: file:, UNC paths (\\host\share) and other schemes make some
 * clients connect on their own and can leak NTLM credentials.
 */
export function safeHyperlink(target: string): boolean {
  if (hasControl(target, true) || target.includes('\\')) return false;
  return /^https?:\/\/[^/]/i.test(target) || /^mailto:[^/]/i.test(target);
}

/** Every name the entry could be known by: the raw bytes as UTF-8 and as CP437/Latin-1, and the Unicode extra field. */
function entryNames(entry: Entry): string[] {
  const raw: Buffer = Buffer.isBuffer(entry.fileNameRaw)
    ? entry.fileNameRaw
    : Buffer.from(entry.fileName);
  const names = [raw.toString('utf8'), raw.toString('latin1')];
  try {
    names.push(
      yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, raw, entry.extraFields, true),
    );
  } catch {
    names.push('');
  }
  return names;
}

function readCentralDirectory(zip: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = [];
    zip.on('entry', (entry: Entry) => {
      entries.push(entry);
      // The EOCD count can lie; the real number of records is bounded here too.
      if (entries.length > INTAKE_LIMITS.maxZipEntries) {
        reject(new Rejection('zip_too_many_entries'));
        return;
      }
      zip.readEntry();
    });
    zip.once('end', () => {
      resolve(entries);
    });
    zip.once('error', () => {
      reject(new Rejection('zip_malformed'));
    });
    zip.readEntry();
  });
}

function checkEntries(entries: readonly Entry[]): { type: 'docx' | 'xlsx' } {
  const seen = new Set<string>();
  let declared = 0;
  for (const entry of entries) {
    const names = entryNames(entry);
    if (names.some(unsafeEntryName)) throw new Rejection('zip_path_traversal');
    const name = (names[0] ?? '').toLowerCase();
    if (seen.has(name)) throw new Rejection('zip_malformed'); // two parts with one name: ambiguous
    seen.add(name);
    if (entry.isEncrypted()) throw new Rejection('ooxml_encrypted');
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      throw new Rejection('zip_malformed');
    }
    declared += entry.uncompressedSize;
    if (declared > INTAKE_LIMITS.maxZipUncompressedBytes) throw new Rejection('zip_bomb');
    if (
      entry.uncompressedSize > INTAKE_LIMITS.ratioMinBytes &&
      entry.uncompressedSize / Math.max(1, entry.compressedSize) > INTAKE_LIMITS.maxZipRatio
    ) {
      throw new Rejection('zip_bomb');
    }
    if (MACRO_PART.test(name)) throw new Rejection('ooxml_macro');
  }
  if (!seen.has('[content_types].xml')) throw new Rejection('ooxml_missing_part');
  const docx = seen.has('word/document.xml');
  const xlsx = seen.has('xl/workbook.xml');
  if (docx && xlsx) throw new Rejection('type_not_allowed');
  if (!docx && !xlsx) throw new Rejection('ooxml_missing_part');
  return { type: docx ? 'docx' : 'xlsx' };
}

interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
}

export interface XmlHandlers {
  /** Element names without their namespace prefix (`w:t` is `t`). */
  open?(name: string, attributes: Readonly<Record<string, string>>): void;
  close?(name: string): void;
  text?(text: string): void;
}

/**
 * Non-validating streaming parse; any DOCTYPE is refused, so no entity can be declared (XXE, billion laughs).
 * Returns null, or the code of the first problem; after a problem no handler is called again.
 */
export function parseXml(
  text: string,
  handlers: XmlHandlers,
): 'ooxml_doctype' | 'zip_malformed' | null {
  const parser = new SaxesParser<{ xmlns: false }>({ xmlns: false });
  let failure: 'ooxml_doctype' | 'zip_malformed' | undefined;
  const local = (name: string) => name.slice(name.indexOf(':') + 1);
  parser.on('doctype', () => {
    failure ??= 'ooxml_doctype';
  });
  parser.on('opentag', (tag) => {
    if (failure) return;
    handlers.open?.(local(tag.name), { ...tag.attributes });
  });
  parser.on('closetag', (tag) => {
    if (failure) return;
    handlers.close?.(local(tag.name));
  });
  parser.on('text', (t) => {
    if (!failure) handlers.text?.(t);
  });
  parser.on('error', () => {
    failure ??= 'zip_malformed';
  });
  try {
    parser.write(text).close();
  } catch {
    failure ??= 'zip_malformed';
  }
  return failure ?? null;
}

function parseXmlPart(text: string): XmlElement[] {
  const elements: XmlElement[] = [];
  const failure = parseXml(text, {
    open: (name, attributes) => elements.push({ name, attributes }),
  });
  if (failure) throw new Rejection(failure);
  return elements;
}

function checkContentTypes(elements: readonly XmlElement[]): void {
  for (const e of elements) {
    if (
      (e.name === 'Default' || e.name === 'Override') &&
      MACRO_CONTENT_TYPE.test(e.attributes['ContentType'] ?? '')
    ) {
      throw new Rejection('ooxml_macro');
    }
  }
}

function checkRelationships(elements: readonly XmlElement[]): void {
  for (const e of elements) {
    if (e.name !== 'Relationship') continue;
    const mode = e.attributes['TargetMode'];
    // Absent or "Internal": a part of the package. Anything else counts as external.
    if (mode === undefined || mode === 'Internal') continue;
    if (!HYPERLINK_TYPES.has(e.attributes['Type'] ?? '')) {
      throw new Rejection('ooxml_external_relationship');
    }
    if (!safeHyperlink(e.attributes['Target'] ?? '')) throw new Rejection('ooxml_unsafe_hyperlink');
  }
}

/**
 * Inflates every entry into a counter; keeps and checks the parts that declare content types and relationships, and
 * returns the parts `wanted` asks for (each capped at `maxPartBytes`).
 */
async function inflateAll(
  zip: ZipFile,
  entries: readonly Entry[],
  wanted: (name: string) => boolean,
  maxPartBytes: number,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let total = 0;
  for (const entry of entries) {
    const name = entryNames(entry)[0]?.toLowerCase() ?? '';
    const check = name === '[content_types].xml' || name.endsWith('.rels');
    const content = !name.endsWith('/') && wanted(name);
    const cap = check ? INTAKE_LIMITS.maxXmlPartBytes : maxPartBytes;
    const chunks: Buffer[] = [];
    let size = 0;
    let stream;
    try {
      stream = await zip.openReadStreamPromise(entry);
    } catch {
      throw new Rejection('zip_malformed');
    }
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        size += chunk.length;
        total += chunk.length;
        if (total > INTAKE_LIMITS.maxZipUncompressedBytes) throw new Rejection('zip_bomb');
        if (check || content) {
          if (size > cap) throw new Rejection(check ? 'zip_bomb' : 'text_too_long');
          chunks.push(chunk);
        }
      }
    } catch (error) {
      stream.destroy();
      if (error instanceof Rejection) throw error;
      // validateEntrySizes: the data is longer or shorter than its header says.
      const message = error instanceof Error ? error.message : '';
      throw new Rejection(/bytes in the stream/i.test(message) ? 'zip_bomb' : 'zip_malformed');
    }
    if (!check && !content) continue;
    const text = Buffer.concat(chunks).toString('utf8');
    if (check) {
      const elements = parseXmlPart(text);
      if (name === '[content_types].xml') checkContentTypes(elements);
      else checkRelationships(elements);
    }
    // A relationship part can be wanted too (sheet order of a workbook); it is returned after its check.
    if (content) out.set(name, text);
  }
  return out;
}

const ZIP_OPTIONS = {
  lazyEntries: true,
  autoClose: false,
  // Names are checked here, with exact rejection codes, instead of yauzl's generic error.
  decodeStrings: false,
  validateEntrySizes: true,
} as const;

async function readZip(
  zip: ZipFile,
  wanted: (name: string) => boolean = () => false,
  maxPartBytes = MAX_CONTENT_PART_BYTES,
): Promise<{ type: 'docx' | 'xlsx'; parts: Map<string, string> }> {
  if (zip.entryCount > INTAKE_LIMITS.maxZipEntries) throw new Rejection('zip_too_many_entries');
  const entries = await readCentralDirectory(zip);
  const { type } = checkEntries(entries);
  const parts = await inflateAll(zip, entries, wanted, maxPartBytes);
  return { type, parts };
}

/** Checks a ZIP file on disk as DOCX or XLSX. Never extracts anything. */
export async function checkOoxml(path: string): Promise<OoxmlVerdict> {
  let zip: ZipFile;
  try {
    zip = await yauzl.openPromise(path, ZIP_OPTIONS);
  } catch {
    return reject('zip_malformed');
  }
  try {
    // Without `wanted` no content part is kept, so `text_too_long` cannot happen here.
    const { type } = await readZip(zip);
    return { ok: true, type };
  } catch (error) {
    if (error instanceof Rejection && error.code !== 'text_too_long') return reject(error.code);
    return reject('zip_malformed');
  } finally {
    zip.close();
  }
}

/**
 * Runs every check of `checkOoxml` on bytes in memory and returns the requested parts (lower-case names). Used by
 * extraction: the upload was checked already, but the reader does not rely on that and checks again.
 * `maxPartBytes` caps each requested part (default MAX_CONTENT_PART_BYTES; never raised by callers).
 */
export async function readOoxmlParts(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
  maxPartBytes = MAX_CONTENT_PART_BYTES,
): Promise<OoxmlParts> {
  let zip: ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      ZIP_OPTIONS,
    );
  } catch {
    return { ok: false, code: 'zip_malformed' };
  }
  try {
    const { type, parts } = await readZip(
      zip,
      wanted,
      Math.min(maxPartBytes, MAX_CONTENT_PART_BYTES),
    );
    return { ok: true, type, parts };
  } catch (error) {
    return { ok: false, code: error instanceof Rejection ? error.code : 'zip_malformed' };
  } finally {
    zip.close();
  }
}
