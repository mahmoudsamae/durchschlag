// Public API of @durchschlag/einvoice. Explicit names only, no `export *`.
export const PACKAGE_NAME = '@durchschlag/einvoice';

export { EINVOICE_FORMATS, FORMAT_SPECS } from './formats.js';
export type { EInvoiceFormat, FormatSpec } from './formats.js';

export { buildEInvoice, localServices } from './pipeline.js';
export type {
  BuildError,
  BuildOptions,
  EInvoiceArtifact,
  EInvoiceResult,
  EInvoiceServices,
} from './pipeline.js';

export { checkFormat } from './format-checks.js';
export type { FormatFinding, FormatRuleId } from './format-checks.js';
export type { SellerContact } from './mapping.js';
export { generateXml } from './xml.js';
export type { XmlError } from './xml.js';
export { renderInvoiceHtml } from './html.js';

export { decodeXml, parseIncomingXml } from './incoming/decode.js';
export { elementsInOrder, readIncomingInvoice } from './incoming/read.js';
export { parseXml } from './safe-xml.js';
export type { XmlElement } from './safe-xml.js';
export type { IncomingRoot, IncomingXml, IncomingXmlCode } from './incoming/decode.js';
export { validateWithKosit } from './kosit.js';
export type { KositClientOptions, KositError, KositFinding, KositReport } from './kosit.js';
export { mustangAccepts, validateWithMustang } from './mustang.js';
export type {
  MustangClientOptions,
  MustangError,
  MustangFinding,
  MustangReport,
} from './mustang.js';
export { convertOfficeToPdf, readPdfInfo, renderFacturX } from './gotenberg.js';
export type {
  GotenbergClientOptions,
  GotenbergError,
  GotenbergResult,
  OfficeKind,
  PdfInfo,
} from './gotenberg.js';
export type { HttpError, HttpErrorCode, HttpOptions } from './http.js';
