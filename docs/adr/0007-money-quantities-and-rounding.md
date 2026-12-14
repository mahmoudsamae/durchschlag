# ADR-0007: Money, quantities and rounding

- Status: accepted
- Date: 2026-12-14
- Freezes the public API of `packages/core` (prompt 03). Later prompts may add exports; changing or removing one needs an ADR that supersedes this one.

## Context

Invoices are legal documents, and the numbers on them must reconcile to the cent. JavaScript floats cannot do that (`0.1 + 0.2 !== 0.3`). The model never does math (ADR-0001), so all arithmetic lives in `packages/core`, which must stay pure: no I/O, no clock, no framework.

## Decisions

### Representation

| Quantity | Type | Why |
|----------|------|-----|
| Money (amounts, totals) | `Cents`: a branded safe integer | A safe integer holds up to about 90 trillion EUR in cents, plenty. Arithmetic that would leave the safe range throws `RangeError` instead of silently losing precision. `-0` is normalized to `0` |
| Quantity (BT-129) | decimal string in the contract, `Quantity`: `bigint` scaled by 10^4 | Exact. Up to 4 decimals |
| Unit price (BT-146) | decimal string in the contract, `UnitPrice`: `bigint` scaled by 10^4 | Exact. Up to 4 decimals |
| VAT rate in percent | decimal string in the contract, `VatRate`: `bigint` scaled by 10^2, never negative | Exact. Up to 2 decimals (for example `5.5`, `10.75`) |

Parsing accepts plain ASCII decimals only (`-?digits[.digits]`): no exponent, no spaces, no `+`, no comma. At most 15 integer digits. Anything else is a value of type `Result`, not an exception.

### Rounding

- Own function `divRoundHalfAwayFromZero(numerator, denominator)` on `bigint`: commercial rounding, ties away from zero (0.5 -> 1, -0.5 -> -1, 2.5 -> 3). It is exact and symmetric, which is what makes credit notes (negative values) mirror their invoices. `Math.round` is not used anywhere: it rounds ties toward positive infinity (`Math.round(-0.5)` is `-0`).
- **Line net** (BT-131) = quantity x unit price (scaled 10^8), divided by 10^6 and rounded once to cents, then minus line allowances (BT-136) plus line charges (BT-141).
- **VAT per category and rate** (BT-117) = taxable amount (BT-116) x rate / 100, rounded **once per category and rate**, never per line. Example: three lines of 0.02 EUR at 19 % give 0.01 EUR VAT in total; per line it would be 0.
- **Taxable amount** (BT-116) = sum of line net amounts + document charges - document allowances of that category and rate.
- **Document totals** BT-106 to BT-115 follow BR-CO-10 to BR-CO-16. Rounding amount (BT-114) and paid amount (BT-113) are inputs, never computed.

### Dependencies

`zod` is the only runtime dependency of `packages/core` (for contracts). `fast-check` is a dev dependency (property tests). Everything else is pure TypeScript: no `Intl`, no `Date`, no Node APIs. The German euro display format is a small hand-written function, so output does not depend on ICU data.

### Contracts and public API

`contracts.ts` holds the zod schemas (strict objects: unknown keys are rejected) and the inferred types. Decimals travel as strings, money as integer cents, dates as `YYYY-MM-DD` (calendar-validated without `Date`). Only EUR is supported. `index.ts` exports explicit names, no `export *`; a test fails if any frozen name disappears.

### State machine

States and transitions follow `docs/architecture.md`. The diagram leaves points open; they are decided here:

- `failed` has **two origins**: `extracting` (extraction error) and `reviewed` (validation infrastructure error; a validation verdict of "invalid" goes to `validation_failed` instead). It has **two retry events**: `retry_extraction` (to `extracting`) and `retry_validation` (to `reviewed`). The pure function cannot know the origin: the database layer (prompt 04) must store it and send the matching retry. This is the one known weak point of the design.
- `finalized -> sent` and `finalized -> cancelled`; additionally `sent -> cancelled`, because an invoice that was already sent can still be corrected only by a cancellation document.
- `cancel` carries `cancellationDocumentId` and is refused without it. `cancelled` is the only terminal state.
- `reviewed` and `validated` cannot go back to `in_review` (not in the diagram). Only a rejected validation returns to review.
- Illegal transitions return an error value; the function never throws.

### Checks

`checks.ts` implements 92 business rules before KoSIT runs; KoSIT stays the final judge. Each finding has a rule id, a path, a German and an English message that says what is wrong and how to fix it, and `expected`/`actual` amounts where relevant.

## Sources

- Rule ids and texts: the official XRechnung validator configuration, release `v2026-08-31` (XRechnung 3.0.2), file `EN16931-CII-validation.xsl`, archive SHA-256 `2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8` (Apache-2.0). The same archive is pinned in spike 01.
- **Not consulted:** the EN 16931 standard itself (not freely available) and the XRechnung specification document. Everything above comes from the validator's rule texts and XPath tests. Where the text and the test differ, the difference is recorded below.

## Ambiguities and deliberate deviations

1. **BR-CO-17 tolerance.** The rule text says "rounded to two decimals". The schematron accepts a VAT amount within 1.00 of the computed one, comparing absolute values. We check **exactly** (tax = rounded taxable x rate / 100, to the cent). This is stricter: nothing we produce can fail it, and we may reject a value the validator would accept. The `BR-S-09` check duplicates BR-CO-17 for category S; both ids are reported, because the validator configuration contains both rules (we did not check how KoSIT reports a violation of both).
2. **XPath `round()` rounds ties toward positive infinity**, ours away from zero. They differ for negative ties. The validator compares absolute values with a tolerance, so our results pass; we did not verify this against KoSIT with negative amounts (spike 01 had none).
3. **BR-CO-10, BR-CO-13, BR-CO-14** are implemented by the validator as `round(sum x 100) / 100`, which is the identity for two-decimal amounts. We compare exactly.
4. **BR-CO-09** checks the form (two capital letters), not the register of ISO 3166-1 country codes.
5. **Seller identification.** For categories S, Z, E, AE the seller needs a VAT id (BT-31) or tax registration id (BT-32, the German Steuernummer). For K (BR-IC) and G the text names BT-31 or the tax representative's VAT id (BT-63), so a Steuernummer is **not** enough. The tax representative (BT-63) is not modelled.
6. **BR-CO-26** needs BT-29, BT-30 or BT-31; a seller with only a Steuernummer (BT-32) fails it. How XRechnung handles that case (BR-DE rules) is not covered here.
7. **"Exactly one" breakdown** (BR-Z-01, BR-E-01, BR-AE-01, BR-IC-01, BR-G-01, BR-O-01): only category S may have several breakdowns (one per rate). A category other than S with two different rates fails.
8. **Not modelled:** price base quantity (BT-149, BT-150), item price discount (BT-147), VAT categories L and M, currencies other than EUR, preceding invoice references for credit notes, tax representative, payment details. The credit note convention of EN 16931 (positive amounts) is **not enforced**: the arithmetic is sign-agnostic, and negative amounts work in both document types.
9. **Not implemented:** BR-DEC-* (cents are integers, so at most two decimals by construction) and the XRechnung-specific BR-DE-* rules, which belong to the XML mapping in `packages/einvoice`.
10. **Rule texts in findings are our own wording** of the validator's rules, not quotations.

## Alternatives considered

- **Floats or `Number` for amounts:** rejected, inexact.
- **A decimal library (for example decimal.js):** rejected: another runtime dependency for something BigInt does exactly, and `zod` is to stay the only one.
- **Banker's rounding (ties to even):** rejected: commercial rounding (ties away from zero) was the requirement of this project, and it keeps credit notes symmetric to invoices.
- **Cents as `bigint`:** rejected: safe integers are enough and serialize to JSON without ceremony.
- **Rounding VAT per line:** rejected: EN 16931 defines VAT per category and rate (BR-CO-17).

## Consequences

- Every number that reaches XML or PDF comes from this package and reconciles by construction (property tests: BR-CO-10 to BR-CO-16 hold for random invoices).
- Other packages build on a frozen API; adding is cheap, changing needs an ADR.
- The tolerance difference (ambiguity 1) can reject an externally supplied total that KoSIT would accept. If that turns out to hurt in prompt 09 (AI extraction), a tolerant mode can be added without changing the frozen API.
