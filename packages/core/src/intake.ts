// Contract of safe intake (ADR-0013). The web app checks uploads with these limits and answers with these codes;
// the worker adds the codes of the checks that need the isolated converter (page count, conversion). The upload
// screen shows a plain German message per code. Codes are stable: add, never rename.

const MiB = 1024 * 1024;

export const INTAKE_LIMITS = {
  /** Largest upload. The stream is cut at one byte more. */
  maxUploadBytes: 10 * MiB,
  /** Entries in an OOXML (ZIP) central directory. */
  maxZipEntries: 1000,
  /** Sum of all uncompressed entry sizes, declared AND actual (counted while inflating). */
  maxZipUncompressedBytes: 50 * MiB,
  /** Uncompressed : compressed size of one entry. Checked for entries larger than `ratioMinBytes`. */
  maxZipRatio: 100,
  ratioMinBytes: 1 * MiB,
  /** `[Content_Types].xml` and `*.rels` parts are parsed; each is capped. */
  maxXmlPartBytes: 1 * MiB,
  /** Pages of the PDF that goes to review (the original PDF, or the converted DOCX/XLSX). */
  maxPdfPages: 50,
} as const;

/** Rejections at upload (web app, synchronous) and in the convert job (worker). */
export const INTAKE_ERROR_CODES = [
  // upload request
  'file_empty',
  'file_too_large',
  'type_not_allowed',
  // OOXML (DOCX, XLSX)
  'zip_malformed',
  'zip_too_many_entries',
  'zip_bomb',
  'zip_path_traversal',
  'ooxml_encrypted',
  'ooxml_macro',
  'ooxml_missing_part',
  'ooxml_doctype',
  'ooxml_external_relationship',
  'ooxml_unsafe_hyperlink',
  // PDF
  'pdf_malformed',
  'pdf_encrypted',
  // convert job (worker, after the upload was accepted)
  'pdf_too_many_pages',
  'convert_failed',
] as const;
export type IntakeErrorCode = (typeof INTAKE_ERROR_CODES)[number];

export const isIntakeErrorCode = (value: unknown): value is IntakeErrorCode =>
  typeof value === 'string' && (INTAKE_ERROR_CODES as readonly string[]).includes(value);

/** The file types intake accepts, decided by content (magic bytes and structure), never by name or Content-Type. */
export const INTAKE_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;
export type IntakeFileType = keyof typeof INTAKE_MIME;
