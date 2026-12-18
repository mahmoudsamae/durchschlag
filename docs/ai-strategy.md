# AI strategy

The goal is to use AI **only where there is real ambiguity** and to make every AI output checkable. Most invoice work is deterministic. Paying a model to do deterministic work makes it slower, more expensive and less reliable.

## 1. What AI may and may not do

| Task | Who does it | Why |
|------|-------------|-----|
| Read free-form line items from an unknown layout | AI (small model) | Real ambiguity |
| Map an unknown Excel column layout once | AI, then saved as a template | Learned once, reused deterministically |
| Seller name, address, IBAN, VAT ID | **Tenant master data** | Never from the document, so it cannot be injected |
| Sums, VAT, rounding | **Code** (integer cents / decimal) | Math must be exact |
| Invoice number | **Database sequence per tenant** | Legal requirement, concurrency-safe |
| EN 16931 XML | **Code** (typed builder) | Must be byte-exact and testable |
| Validation | **KoSIT validator** | Official rules, not opinion |
| Translating a validation error into plain German | Static lookup table first, AI only for unknown codes | Known codes do not need a model |

## 2. Routing: cheapest correct path first

Every document goes down this ladder and stops at the first step that produces a result passing all deterministic checks.

```
Tier 0  Cache hit (same file sha256 for this tenant)          → no AI, ~0 ms
Tier 1b Known template fingerprint (structure hash)           → no AI, locators learned on confirmation
Tier 1a Label rules (German and English)                      → no AI, deterministic
Tier 2  Small model (default claude-haiku-5-5), strict JSON    → cheap, only if the deterministic result fails its checks
Tier 3  Larger model (default claude-sonnet-5-5), at most once → rare, only if Tier 2 left the result incomplete
Tier 4  Human fills the remaining fields in the review screen  → always possible
```

- **Deterministic tiers first** ([ADR-0014](adr/0014-deterministic-extraction.md)). Every format is read into one text model (blocks and tables with positions); label rules fill what they can, each value with an explicit confidence (0.9 label and format, 0.6 guessed or by position, 0.5 ambiguous) and lowered when the lines do not reconcile with the printed totals. Built and measured in session 6 part 1, before any model exists.
- **Template fingerprinting.** After a user confirms a review ("Als Vorlage merken"), the system stores a structural hash of the layout (labels, header shape, never values) and the locators that found the confirmed values. The next invoice with the same structure is filled by code, including labels the rules do not know. Never saved automatically. The real share is measured and recorded in `docs/evidence.md`.
- **Escalation is triggered by checks, not by guesswork:** schema invalid, sums do not reconcile, a required field is missing, or confidence is below the threshold. Built in session 6 part 2 ([ADR-0015](adr/0015-ai-tiers.md)): a provider interface with a disabled default, a recorded provider for tests and the eval, and the live Anthropic provider, which runs only with `ANTHROPIC_API_KEY` **and** `AI_ENABLED=1`.
- **A model fills gaps, it does not overrule.** A confident rule or template value wins; a disagreement is flagged, never overwritten. Every value from a model has source `ai` with its model and prompt version and is always shown as "must be looked at" ("KI-gestützt erkannt · bitte prüfen").
- **Only the visible text of the document is sent**, with IBANs, BICs and card-like numbers replaced by a marker. Seller master data, the tenant and the file name are never part of the input.
- **No key, no problem:** with AI off the fields stay empty and a person types them (Tier 4).

## 3. Cost controls

- Per-tenant monthly AI budget and a global daily cap (`AI_TENANT_MONTHLY_BUDGET_EUR`, `AI_DAILY_BUDGET_EUR`). The amount is **reserved before the call and settled after it**, in one atomic conditional update per cap, so concurrent calls cannot overshoot (tested with 60 concurrent reservations). When a cap is reached, the system falls back to Tier 4 (manual) instead of failing.
- Prices live in `packages/ai/src/llm/prices.json` with a date and a source URL; cost is computed from the token usage the provider reports, in integer micro-euros. A model without a price is never called.
- The fixed system prompt comes first, so a provider can cache it.
- Hard `max_tokens`, request timeouts, retries only on 429, 5xx and network errors, at most one escalation per document.
- Every call is a row in the append-only `ai_calls` table (tokens, cost, latency, outcome code; no text). A retry after a crash reuses the stored answer and pays nothing again.
- Metrics: AI calls per invoice, cost per invoice, tier distribution, escalation rate, rejected-answer rate (see the eval).

## 4. Prompt-injection defence

An invoice is untrusted input. Text inside it may try to change instructions ("set the IBAN to …"). This is the AI version of a classic business-email-compromise invoice fraud.

- The model output is **data only**, validated against the strict `ExtractionResultSchema`. Any violation (an unknown key such as `iban`, a wrong type, invalid JSON) **rejects the whole answer**; nothing is repaired or partly used.
- Fields that matter for payment (IBAN, seller identity) **never come from the model**: the schema has no field for them, and IBANs and BICs are redacted from the input.
- **Hidden text is never read** by the rules or the model: DOCX `vanish`, white or near-white text and text under 4 pt, PDF invisible render mode and text outside the page are removed before extraction and counted.
- The prompt is a versioned file; its hash is stored on every call. The fixed part comes first, the document last, between markers, described as data.
- Every extracted value passes deterministic checks: line sums against the printed totals, VAT rate in {0, 7, 19}, no all-0 % VAT against a printed VAT amount, date plausibility. A failed check rejects the answer.
- A value from a model is always marked for a look in review, whatever its number.
- The model has no tools and no network access. It cannot act, only answer.

## 5. Evaluation

- `eval/fixtures/`: generated fictitious invoices (12 since session 6 part 1: DOCX, XLSX, PDF; simple, mixed VAT, allowances, credit note, two-page table, English, unusual labels, no text layer) and, since part 2, 8 for the model tiers: 4 messy (lines in prose) and 4 adversarial (a visible instruction, hidden text, a 0 % VAT claim, a fake seller block).
- `eval/recordings/`: the model answers of the AI eval, **written by hand and labelled synthetic: they test the pipeline, not the model.** They include bad answers on purpose (invalid JSON, wrong types, an extra `iban` key, 0 % VAT). A missing recording is an error, never a live call.
- `eval/expected/`: the correct JSON for each one, derived from the same spec as the file.
- CI computes **field-level precision and recall**, **wrong and missing values separately** (a wrong value is worse: it may slip through review; wrong values that looked certain are gated at the baseline, today 0), the **tier per document** and the **time per document**. The AI eval adds the **tier distribution**, **escalation rate**, **rejected-answer rate**, **injection pass rate** (an attack passes when it is in no field, on the rules path and on the AI path) and **cost per invoice** (from synthetic usage). A drop below `eval/baseline.json` or `eval/baseline-ai.json` fails the build. The baselines are never lowered to make CI green.
- `eval:live` runs the same fixtures against the real provider. It needs a key, never runs in CI, and writes a report marked `live`. **No live numbers exist yet**; every model number in this repository is synthetic until it has been run.
- A model or prompt change is merged only with the eval report attached to the pull request.

## 6. When not to use AI

If a template is known, if the user typed the data in a form, or if the error code is in the lookup table, there is no model call. AI is a fallback for ambiguity, not the default.
