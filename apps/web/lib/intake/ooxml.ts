import { INTAKE_LIMITS, type IntakeErrorCode } from '@durchschlag/core';
import { SaxesParser } from 'saxes';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

// OOXML (DOCX, XLSX) check of ADR-0013. Two passes over the ZIP, nothing is ever written to disk:
//  1. the central directory only: entry count, names, encryption, declared sizes and ratios, macro parts, required
//     parts. Cheap, and it rejects most attacks before a single byte is inflated;
//  2. every entry is inflated into a counter (yauzl's validateEntrySizes makes a lying size header an error), and
//     only `[Content_Types].xml` and `*.rels` are kept and parsed: macro content types, DOCTYPE (XXE, billion
//     laughs) and external relationships.

export type OoxmlVerdict =
  | { readonly ok: true; readonly type: 'docx' | 'xlsx' }
  | { readonly ok: false; readonly code: IntakeErrorCode };

const reject = (code: IntakeErrorCode): OoxmlVerdict => ({ ok: false, code });

class Rejection extends Error {
  constructor(readonly code: IntakeErrorCode) {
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

/** Non-validating parse; any DOCTYPE is refused, so no entity can be declared (XXE, billion laughs). */
function parseXmlPart(text: string): XmlElement[] {
  const elements: XmlElement[] = [];
  const parser = new SaxesParser<{ xmlns: false }>({ xmlns: false });
  let failure: IntakeErrorCode | undefined;
  parser.on('doctype', () => {
    failure ??= 'ooxml_doctype';
  });
  parser.on('opentag', (tag) => {
    const local = tag.name.slice(tag.name.indexOf(':') + 1);
    elements.push({ name: local, attributes: { ...tag.attributes } });
  });
  parser.on('error', () => {
    failure ??= 'zip_malformed';
  });
  try {
    parser.write(text).close();
  } catch {
    failure ??= 'zip_malformed';
  }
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

/** Inflates every entry into a counter; keeps and checks the parts that declare content types and relationships. */
async function inflateAll(zip: ZipFile, entries: readonly Entry[]): Promise<void> {
  let total = 0;
  for (const entry of entries) {
    const name = entryNames(entry)[0]?.toLowerCase() ?? '';
    const keep = name === '[content_types].xml' || name.endsWith('.rels');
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
        if (keep) {
          if (size > INTAKE_LIMITS.maxXmlPartBytes) throw new Rejection('zip_bomb');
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
    if (!keep) continue;
    const elements = parseXmlPart(Buffer.concat(chunks).toString('utf8'));
    if (name === '[content_types].xml') checkContentTypes(elements);
    else checkRelationships(elements);
  }
}

/** Checks a ZIP file on disk as DOCX or XLSX. Never extracts anything. */
export async function checkOoxml(path: string): Promise<OoxmlVerdict> {
  let zip: ZipFile;
  try {
    zip = await yauzl.openPromise(path, {
      lazyEntries: true,
      autoClose: false,
      // Names are checked here, with exact rejection codes, instead of yauzl's generic error.
      decodeStrings: false,
      validateEntrySizes: true,
    });
  } catch {
    return reject('zip_malformed');
  }
  try {
    if (zip.entryCount > INTAKE_LIMITS.maxZipEntries) return reject('zip_too_many_entries');
    const entries = await readCentralDirectory(zip);
    const { type } = checkEntries(entries);
    await inflateAll(zip, entries);
    return { ok: true, type };
  } catch (error) {
    if (error instanceof Rejection) return reject(error.code);
    return reject('zip_malformed');
  } finally {
    zip.close();
  }
}
