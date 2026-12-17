# @durchschlag/ooxml

The one reader for untrusted DOCX and XLSX files, server side only (ADR-0013, ADR-0014). The upload check in `apps/web` and text extraction in `apps/worker` both use it, so there is one ZIP and one XML parser for office files, with one set of limits.

- `checkOoxml(path)`: the upload check. Reads the central directory, inflates every entry into a counter, parses `[Content_Types].xml` and `*.rels`. Never extracts anything to disk.
- `readOoxmlParts(bytes, wanted)`: the same checks on bytes in memory, and returns the requested parts (capped at 16 MiB each, `text_too_long` above).
- `parseXml(text, handlers)`: streaming, non-validating; any DOCTYPE is refused (`ooxml_doctype`).
- `@durchschlag/ooxml/testing`: deterministic DOCX/XLSX writers for tests and eval fixtures. Never imported by production code.

**Must NOT contain:** extraction rules, writing to disk, network access, a second XML parser.
