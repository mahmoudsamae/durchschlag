# ADR-0014: Deterministic extraction before AI

- Status: accepted (session 6, part 1)
- Date: 2026-12-17
- Builds on [ADR-0001](0001-ai-extracts-code-decides.md) (AI extracts, code decides), [ADR-0004](0004-ai-routing-tiers.md) (tiers), [ADR-0012](0012-job-queue.md) (queue, worker role) and [ADR-0013](0013-safe-intake.md) (safe intake). Amends one guarantee of ADR-0013 (point 4 below).

## Context

Until now an uploaded invoice opened in review with empty fields (Tier 4). ADR-0004 puts a cache and templates in front of any model, but says nothing about how a document is read, what a template is, when it may be saved, or how we know whether rules are good enough. Part 1 of session 6 answers that without any model call, so that Part 2 measures what AI adds on top of a known baseline.

Constraints: the same untrusted files as ADR-0013 (Word, Excel, PDF), parsed by our processes for the first time; values that people may trust too quickly; and the rule from ADR-0001 that nothing about payment comes from the document.

## Options

1. **Go straight to a model** for every document. Simple to build; pays for deterministic work and gives nothing to compare against.
2. **Rules on the rendered PDF only** (convert first, read one format). One reader, but DOCX tables and XLSX cells lose their structure, and XLSX formulas would need to be rendered.
3. **One normalized text model per format, rules and templates on top (chosen).**

## Decision

1. **Text model** (`packages/core/src/text-model.ts`): ordered items, each a block (paragraph or PDF line) or a table (rows of cells), with page and x/y where the format has them and the cell address in XLSX. Hard limits with their own codes: 200 000 characters (`text_too_long`), 5 000 blocks (`too_many_blocks`), 50 tables (`too_many_tables`), 20 000 cells (`too_many_cells`). The zod schema enforces them again on everything that crosses a process boundary or the database.
2. **Readers** (`apps/worker/src/extract/`) read the stored original, never the rendition:
   - DOCX and XLSX through **the same OOXML reader as the upload check**, now `packages/ooxml` (moved from `apps/web`): central directory checks, inflate counters, DOCTYPE refused. Requested parts are capped at 16 MiB each. No second ZIP or XML parser.
   - XLSX: shared strings and sheet cells directly. **A formula is never evaluated**: its cached value is used. Number cells are marked `numeric` (no locale applies), date-formatted serials become ISO dates.
   - PDF: the text layer through pdfjs-dist 6.5.438 (already in the repository). No text layer at all gives an empty model and `no_text_layer`; there is no OCR.
3. **Tiers**, all deterministic, in the `extract` job that follows `convert`:
   - Tier 0: the document already has an extraction. Same bytes in the same tenant are the same document (`UNIQUE (tenant_id, sha256)`), so the cache can never cross tenants.
   - Tier 1b: a template of this tenant for the layout's fingerprint.
   - Tier 1a: label rules (German and English).
   - Tier 4: nothing readable. The invoice still reaches review, empty, with the code.
4. **PDF text runs in a separate child process, not in a worker_thread and not in the worker process.** A thread shares `process.env` (database credentials) and the address space; a parser bug triggered by a hostile file would run next to the secrets. The child gets an empty environment (`env: {}`), `--max-old-space-size=256`, a 20 s timeout with `SIGKILL`, the bytes on stdin and nothing else. Its JSON answer on stdout is capped and validated with zod in the parent. pdfjs options, checked in the shipped source and types: no URLs (nothing to fetch from), `useWorkerFetch`, `useSystemFonts`, `isOffscreenCanvasSupported`, `isImageDecoderSupported`, `useWasm` and `enableXfa` off, `disableFontFace` on, `stopAtErrors` on. Scripting exists only in the viewer's annotation layer, which text extraction never creates, and pdfjs 6 has no eval path. **This amends ADR-0013**, which said our processes parse no PDF object graph. They now do, in a process that holds no secret and is killed when it takes too long.
5. **Rules** (`packages/ai/src/rules/`): whole-label matches against a lexicon (Rechnungsdatum/Invoice date, Leistungsdatum, Fällig/Zahlbar bis, Leitweg-ID beats Kundennummer as buyer reference, the buyer block under "Rechnung an"/"Bill to", the line table by its header, allowances and charges, printed totals). The value is read from the label's own cell, the next cell, or the cell below. German and English numbers and dates. A value that needed a guess is never presented as certain.
6. **Confidence rules**, explicit and few:

   | Confidence | When | Reason code |
   |---|---|---|
   | 0.95 | template locator matched, format valid | `template_locator` |
   | 0.9 | label found, format valid | `label_and_format` |
   | 0.6 | locale had to be guessed (`1.234`), or found by position only (one VAT rate applied to lines without a VAT column, country from a five-digit postcode) | `locale_guessed`, `position_only` |
   | 0.5 | label ambiguous ("Datum"), date readable two ways (`03/04/2026`) | `label_ambiguous`, `date_ambiguous` |
   | ≤ 0.5 | the lines do not reconcile with the printed totals | `totals_mismatch` |

   The review screen highlights everything below 0.8. **Cross-check with core money**: a line whose quantity × price differs from its printed amount loses confidence on that line; lines that do not sum to the printed line or net total lower every quantity, price and adjustment; VAT computed per rate that differs from the printed VAT lowers every rate. The reasons are stored next to the result (`ExtractionProvenance`), never inside it: `ExtractionResult` stays the strict contract with no field for seller identity, IBAN, BIC or payee.
7. **Templates are saved only when a person confirms**, never automatically: "Als Vorlage merken" after a passed check. The fingerprint is a sha256 of structure only: labels (text before a colon) with their position relative to the line table, and the line table's full header row. A cell with a digit is never a label, and item rows never count, so the same layout with other values or more lines has the same fingerprint, while a moved column or a renamed label gives a new one. A template stores **locators**: the label each confirmed value sits next to, the line of the buyer block, and which header names which column. It is learned by finding the confirmed values in the stored text model, so it learns unusual labels too. The values themselves are not stored, and the schema refuses a label with a digit. One template per tenant and fingerprint, RLS like every table. The worker reads its job tenant's templates only.
8. **Storage** (migration `0006_extraction.sql`): `extractions` is append-only (no UPDATE or DELETE grant; an UPDATE trigger refuses even the owner) and records tier, result, provenance, the text model, engine version, template, duration and per-stage timings. The worker inserts and reads only the extractions of the document named in the job it holds, only while it holds the lease. **The worker still cannot write `jobs`**: `convert` calls `app.enqueue_extract()`, a `SECURITY DEFINER` function that only enqueues `extract` for the document of the convert job whose lease the caller holds, with the same trace id, idempotent by dedupe key.
9. **Wrong is worse than missing.** A missing value goes to the person; a wrong one may slip through review. The eval (`eval/`) counts them apart, splits wrong values into flagged (below 0.8) and unflagged (looked certain), and the CI gate allows no more unflagged wrong values than the baseline (today: 0).

## Alternatives considered

- **worker_thread with `resourceLimits`** for pdfjs: rejected, see 4.
- **pdftotext in a container** (like Gotenberg): stronger isolation (no network by construction), more moving parts and another image to pin. The child process with an empty environment is the step that removes the secrets from reach; a container stays possible behind the same `readPdf` interface.
- **Saving a template automatically after rules succeed**: rejected. A template must reflect what a person confirmed, otherwise a wrong reading would be repeated on every future document.
- **Storing values in the template** (e.g. "this customer is always Café Beispiel"): rejected. A template is layout, not data; customer data belongs in master data (session 7).

## Consequences

- An upload of a known layout opens pre-filled, each field with its source ("Per Regel erkannt", "Aus Vorlage"), low confidence highlighted until a person looks at it. Nothing is accepted automatically.
- Measured on 12 generated fixtures ([evidence](../evidence.md)): rules alone fill 89.1 % of the expected fields, with 0 wrong values; the template pass fills 91.7 % of an unusual layout the rules cannot read. The fixtures and the rules come from the same author, so these numbers are a regression gate and an upper bound, not accuracy on real invoices.
- A PDF costs a process start (about 0.55 s per document on the development machine), a DOCX or XLSX a few milliseconds. Accepted on purpose: isolation first, no process pool (decided 2026-12-17).
- `ENGINE_VERSION` (`rules-1+fp1`) is recorded with every extraction and template. A fingerprint version change makes old templates unreachable (new hashes), which is safe: they are simply not used.
- Two jobs per upload instead of one; the upload screen reports the extract job once it exists.

## Open questions

- OCR for scans (Tier 4 today): needs its own isolation decision.
- Headers, footers and text boxes of DOCX are not read yet.
- Template management (list, delete): decided for the settings of session 7 ([roadmap](../roadmap.md)). Until then a template can be replaced by confirming the same layout again.
- Adversarial fixtures (hidden text, injected instructions) came with Part 2 ([ADR-0015](0015-ai-tiers.md)). Real-world layouts are still missing.
