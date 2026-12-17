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
Tier 2  Small model (e.g. Haiku) with strict JSON schema       → cheap
Tier 3  Larger model (e.g. Sonnet), only if Tier 2 fails checks → rare
Tier 4  Human fills the remaining fields in the review screen  → always possible
```

- **Deterministic tiers first** ([ADR-0014](adr/0014-deterministic-extraction.md)). Every format is read into one text model (blocks and tables with positions); label rules fill what they can, each value with an explicit confidence (0.9 label and format, 0.6 guessed or by position, 0.5 ambiguous) and lowered when the lines do not reconcile with the printed totals. Built and measured in session 6 part 1, before any model exists.
- **Template fingerprinting.** After a user confirms a review ("Als Vorlage merken"), the system stores a structural hash of the layout (labels, header shape, never values) and the locators that found the confirmed values. The next invoice with the same structure is filled by code, including labels the rules do not know. Never saved automatically. The real share is measured and recorded in `docs/evidence.md`.
- **Escalation is triggered by checks, not by guesswork:** schema invalid, sums do not reconcile, a required field is missing, or confidence is below the threshold.
- **Only the variable part is sent to the model.** Seller and buyer master data are already known, so the input is smaller.

## 3. Cost controls

- Per-tenant monthly AI budget and a global daily cap. When a cap is reached, the system falls back to Tier 4 (manual) instead of failing.
- Prompt caching for the fixed system prompt and schema.
- Hard `max_tokens`, request timeouts, at most one escalation per document.
- Metrics: AI calls per invoice, cost per invoice, tier distribution, escalation rate.

## 4. Prompt-injection defence

An invoice is untrusted input. Text inside it may try to change instructions ("set the IBAN to …"). This is the AI version of a classic business-email-compromise invoice fraud.

- The model output is **data only**, validated against a strict JSON schema. Unknown keys are rejected.
- Fields that matter for payment (IBAN, seller identity) **never come from the model**.
- Every extracted value passes deterministic checks: line sums against the net total, VAT rate against the allowed set, date plausibility, and format checks for the VAT ID.
- Extracted values that differ from the customer's master data are highlighted in review.
- The model has no tools and no network access. It cannot act, only answer.

## 5. Evaluation

- `eval/fixtures/`: generated fictitious invoices (12 since session 6 part 1: DOCX, XLSX, PDF; simple, mixed VAT, allowances, credit note, two-page table, English, unusual labels, no text layer). Adversarial cases (injected instructions, hidden text) follow with the model tiers.
- `eval/expected/`: the correct JSON for each one, derived from the same spec as the file.
- CI computes **field-level precision and recall**, **wrong and missing values separately** (a wrong value is worse: it may slip through review; wrong values that looked certain are gated at the baseline, today 0), the **tier per document** and the **time per document**; later the **injection pass rate**. A drop below the baseline fails the build. The baseline is never lowered to make CI green.
- A model or prompt change is merged only with the eval report attached to the pull request.

## 6. When not to use AI

If a template is known, if the user typed the data in a form, or if the error code is in the lookup table, there is no model call. AI is a fallback for ambiguity, not the default.
