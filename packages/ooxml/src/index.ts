// Public API of @durchschlag/ooxml: the one reader for untrusted DOCX and XLSX files (ADR-0013, ADR-0014). Server
// side only. Test and fixture writers are a separate entry point, `@durchschlag/ooxml/testing`.

export const PACKAGE_NAME = '@durchschlag/ooxml';

export {
  checkOoxml,
  MAX_CONTENT_PART_BYTES,
  parseXml,
  readOoxmlParts,
  safeHyperlink,
  unsafeEntryName,
} from './ooxml.js';
export type { OoxmlCode, OoxmlParts, OoxmlVerdict, XmlHandlers } from './ooxml.js';
