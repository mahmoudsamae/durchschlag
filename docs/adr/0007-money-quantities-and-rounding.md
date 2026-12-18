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

`checks.ts` implements 93 business rules before KoSIT runs (92 of EN 16931 plus the XRechnung rule BR-DE-1, see "Payment, draft and extraction" below); KoSIT stays the final judge. Each finding has a rule id, a path, a German and an English message that says what is wrong and how to fix it, and `expected`/`actual` amounts where relevant.

## Payment, draft and extraction (prompt 03b)

Added after a review of PR #12 found the contracts incomplete. Scope item 7 of prompt 03 was not delivered in the first version.

**Payment instructions** (`PaymentInfoSchema`, BG-16 and BG-17). Payment details come only from tenant master data.

- Rules: BR-49, BR-50, BR-61 (EN 16931: a payment instruction needs a means code; credit transfers need the account) and the XRechnung rules BR-DE-1 (an invoice must contain payment instructions), BR-DE-19 (BT-84 must be a correct IBAN for code 58), BR-DE-23-a (codes 30 and 58 need the credit transfer group). Source: `XRechnung-CII-validation.xsl` in the same validator configuration archive.
- Fields: means code BT-81 (`30` or `58`), IBAN BT-84, BIC BT-86 (optional), remittance information BT-83 (optional), payment terms BT-20 (optional). No rule in the configuration covers BT-83, BT-86 or BT-20.
- **IBAN is always required and always checked** (ISO 13616 structure and mod-97), for code 30 as well, although BR-DE-19 demands a correct IBAN only for 58. Both supported codes are credit transfers and our payees are German businesses. The IBAN is stored without spaces, upper case. Length is checked for Germany (22) only; there is no register of national formats, so for other countries the range 15 to 34 and the checksum apply.
- Card payments (48, 54, 55) and direct debit (59) are not supported. The payee account name (BT-85) is not modelled.
- The schema guarantees BR-DE-19 and BR-DE-23-a. Only **BR-DE-1** is a runtime check (`checks.ts`): an invoice without `payment` reports it. That is the one rule added to `RULE_IDS` (now 93).
- `InvoiceSchema` gained two optional fields, `payment` and `note` (BT-22). This is the first change to an exported type since the freeze text above; it is additive.

**Invoice draft** (`InvoiceDraftSchema`). What the review screen edits: document type, buyer, dates, lines, allowances and charges, exemptions, notes, delivery, period, prepaid and rounding amounts, buyer reference. It is derived from `InvoiceSchema` with `omit`, so the two cannot drift. **Seller, payment, invoice number and currency are not part of it, and a draft that carries them does not parse** (strict object). `buildInvoice(draft, TenantMasterData)` attaches seller and payment from master data and sets the currency; it is a pure composition and cannot fail.

**Extraction result** (`ExtractionResultSchema`). What the model may return (ADR-0001).

- Strict at every level: any key not listed is rejected, so there is no place for seller identity, IBAN, BIC, payee or an account, at the top level or nested (buyer, lines, adjustments, and the value wrapper itself).
- Every extracted value is wrapped as `{ value, confidence }` with `0 <= confidence <= 1`, so confidence is per field and unambiguous. Confidence given as text, NaN or Infinity is rejected.
- Values are validated with the same schemas as the invoice (dates, decimals with at most 4 decimals, VAT rate, country, document type); amounts of allowances and charges are strings with at most 2 decimals, converted to cents by code. The VAT category is never extracted, only the rate; code decides the category.
- At most 1000 lines, allowances and charges each. An answer with no lines is valid; the pipeline then escalates.
- **Limit, stated plainly:** strict keys stop a model from *adding fields*, not from putting a hostile *value* into an allowed field (for example a misleading note, or a buyer VAT id that is not the buyer's). Those values are caught by the deterministic checks and by the review screen highlighting differences from master data (ai-strategy.md), which are later prompts. This contract is one layer, not the defence.
- No function converts an extraction result into a draft yet; that belongs to `packages/ai` (prompt 09).

## Test gates and package surface (completion of prompt 03)

- **Coverage gate.** `pnpm test` in `packages/core` runs Vitest with v8 coverage and fails below **95 % of lines** (`vitest.config.ts`, dev dependency `@vitest/coverage-v8` 5.1.2, the version of Vitest). Measured when this was added: lines 99.7 % (335 of 336), statements 99.22 %, branches 92.82 %, functions 100 %, 464 tests. The one uncovered line is the unreachable `'none'` case of `buyerOk`, kept so that the `switch` stays exhaustive. Test files and `test-fixtures.ts` are excluded from the measurement.
- **Single export surface.** `package.json` `exports` maps only `"."` (to the built `src/index.ts`); there is no `main`, `module`, `browser` or `typesVersions`. Verified with Node's own resolver after a build: `@durchschlag/core` imports; `@durchschlag/core/dist/money.js`, `.../dist/index.js`, `.../src/index.ts`, `.../src/test-fixtures.ts` and `.../package.json` are all refused with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Tests: `package.test.ts` and the "does not leak internals" test in `api.test.ts`.
- **Golden test.** `golden.test.ts` holds the amounts of the invoice that KoSIT accepted in spike 01, copied from `samples/en16931-cii.xml` (sha256 `b84745c1...a133`) and `samples/results.json` (sha256 `7082e680...e24a`), not imported from `spikes/`.
- **Credit notes.** A property test builds the same random invoice and its credit note (every quantity and every amount negated) and requires every total and every VAT breakdown to be the exact negation, to the cent. A mutation of the rounding (ties toward positive infinity, like `Math.round`) fails 18 tests, among them this one.
- **"Adding a zero line changes nothing"** holds for all amounts always. The VAT breakdown is identical only when the zero line uses a category and rate that already exist; a zero line with a **new** rate adds an empty group (taxable 0, tax 0). Both cases are tested.

## Credit notes, Storno and seller identification (prompt 07)

Resolves ambiguities 6 and 8 below with evidence from KoSIT (1.6.3, configuration v2026-08-31) and primary legal texts. Tests: `packages/einvoice/src/storno.services.test.ts`, `rule-crosscheck.services.test.ts`.

### How a German Stornorechnung is represented

**Decision: document type 381 with positive amounts, plus a reference to the cancelled invoice in BT-25 (and BT-26).** A negative 381 is refused; a negative 380 stays possible but is not how we cancel.

| Variant (Storno of the spike invoice) | KoSIT EN 16931 (CII) | KoSIT XRechnung 3.0.2 (CII) | Our verdict |
|---|---|---|---|
| 381, positive amounts, BT-25 | accepted | accepted | accepted |
| 381, negative amounts | accepted | accepted | refused, `DS-381-SIGN` |
| 380, negative amounts (negative quantities) | accepted | accepted | accepted (not our Storno form) |
| 381, positive amounts, no BT-25 | accepted | accepted | refused, `DS-381-REF` |

KoSIT accepts every variant, so **the validator does not decide the question**; the decision rests on the sources:

- **Legal reference.** § 31 Abs. 5 UStDV: a correction must be transmitted "durch ein Dokument, das spezifisch und eindeutig auf die Rechnung bezogen ist" ([gesetze-im-internet.de, § 31 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html), read 2026-12-15). BT-25 is the structured place for that reference; a free-text note is not machine-readable. Hence `DS-381-REF`.
- **Semantics of 381.** Type 381 already says "credit". Practitioner sources agree that a 381 carries positive amounts and that negative amounts on a 381 are a double negation ([e-invoice.be](https://e-invoice.be/blog/stornorechnung-gutschrift-e-rechnung), [rechnungsapi.de](https://www.rechnungsapi.de/blog/stornorechnung-gutschrift-xrechnung-zugferd-bt-3-381-384), [finisma.de](https://finisma.de/blog/gutschrift-e-rechnung), [zugferdpro.com](https://www.zugferdpro.com/f-rechnungsstorno-mit-belegtyp-384-oder-gutschrift-381-welche-vorzeichen/)). Hence `DS-381-SIGN`. These are secondary sources; the EN 16931 text itself was not consulted (not freely available).
- **XRechnung allows 381.** BR-DE-17 lists 326, 380, 384, 389, 381 and 875 as allowed type codes (rule text in `XRechnung-CII-validation.xsl`, same archive). BR-DE-26 asks for a preceding invoice reference when 384 is used.
- **384 (Corrected invoice)** is named by several practitioner sources as an alternative for Storno with negative quantities. Core does not support 384 (`DOCUMENT_TYPE_CODES` is 380, 381), so it is not an option without an ADR; the sources disagree among themselves.
- **"Gutschrift" is the wrong German label for 381.** § 14 Abs. 2 Satz 5 UStG defines a Gutschrift as an invoice issued by the *recipient* (self-billing, code 389), and § 14 Abs. 4 Nr. 10 requires that word on such a document ([gesetze-im-internet.de, § 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html)). A seller's credit note printed as "Gutschrift" invites confusion with self-billing. The rendered page therefore titles 381 "Rechnungskorrektur". `DOCUMENT_TYPES['381'].name.de` in core still said "Gutschrift" at this point; it is an exported value of the frozen API and was **not** changed here (finding, open question). **Resolved in session 7.2 ([ADR-0017](0017-finalize-artifacts-storno-audit.md)):** the value is now "Rechnungskorrektur" (the shape of the API is unchanged), and a document titled "Gutschrift" is flagged for the human instead of being mapped to 381.
- **[VERIFY]** The BMF letters of 15 Oct 2025 and 15 Oct 2026 on mandatory e-invoicing (Rn. 20 and following, on corrections as e-invoices) could not be read: bundesfinanzministerium.de answered HTTP 503 on 2026-12-15. Secondary sources say a correction of an e-invoice must itself be an e-invoice and that the type code for corrections is "technically not settled yet"; check the originals before relying on this.

**Contract change (additive):** `InvoiceSchema` gains an optional `precedingInvoice: { number, issueDate? }` (`PrecedingInvoiceSchema`, BG-3: BT-25, BT-26), exported from `index.ts` together with the type `PrecedingInvoice`. Nothing was removed or changed; `InvoiceDraftSchema` inherits the field through `omit`, so the review screen can set it. `api.test.ts` lists the new export. The two product rules live in `packages/einvoice` (`checkFormat`), not in core's `RULE_IDS`, because they are not EN 16931 rules and `RULE_IDS` is a frozen value.

### Seller with a Steuernummer only

- German law accepts either: § 14 Abs. 4 Nr. 2 UStG requires "die ... Steuernummer oder die ... Umsatzsteuer-Identifikationsnummer".
- **EN 16931 BR-CO-26 does not:** it needs BT-29, BT-30 or BT-31. Measured: a seller with only BT-32 is rejected with `BR-CO-26` by KoSIT in both scenarios, and by core.
- **XRechnung BR-DE-16 accepts BT-32** ("mindestens eines der Elemente Seller VAT identifier (BT-31), Seller tax registration identifier (BT-32)" for S, Z, E, AE, K, G, L, M), but BR-CO-26 still applies inside the XRechnung scenario, so XRechnung rejects it too.
- **Accepted:** Steuernummer (BT-32, scheme `FC`) plus Handelsregisternummer (BT-30), fixture `steuernummer-only`, both formats. A sole trader without a register entry needs BT-29 (a seller identifier) or a VAT id.
- **K and G need the VAT id.** With Steuernummer and HRB but no BT-31, KoSIT rejects K with `BR-IC-02` and G with `BR-G-02`, as core does (ambiguity 5 confirmed).

### Cross-check of core rules against KoSIT

24 broken invoices, 21 distinct rule ids: BR-CO-10, -13, -14, -15, -16, -17, -26, BR-S-05, -08, BR-Z-05, BR-E-10, BR-AE-02, -10, BR-IC-02, -11, -12, BR-G-02, BR-DE-1, -2, -10, -11, -15. Each was rejected by KoSIT **with the same rule id** our checks report. Differences found, all on rules other than the one under test:

1. **BR-CO-17 tolerance (ambiguity 1), now measured:** a breakdown VAT amount 0.01 too high (totals consistent) is accepted by KoSIT and rejected by core (`BR-CO-17`, `BR-S-09`). Listed as a known mismatch in the test.
2. **Taxable amount off by 1.00 (BR-S-08):** both report BR-S-08; core additionally reports BR-CO-17 and BR-S-09 (it recomputes 7 % of the declared taxable amount exactly), KoSIT does not (0.07 is within its tolerance). Same root cause as 1.
3. **Line total off by 1.00 (BR-CO-10):** both report BR-CO-10; KoSIT additionally reports BR-CO-13 (it checks BT-109 against the *declared* BT-106), core reports only the root cause.

## Sources

- Rule ids and texts: the official XRechnung validator configuration, release `v2026-08-31` (XRechnung 3.0.2), files `EN16931-CII-validation.xsl` and `resources/xrechnung/3.0.2/xsl/XRechnung-CII-validation.xsl`, archive SHA-256 `2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8` (Apache-2.0). The same archive is pinned in spike 01.
- **Not consulted:** the EN 16931 standard itself (not freely available) and the XRechnung specification document. Everything above comes from the validator's rule texts and XPath tests. Where the text and the test differ, the difference is recorded below.

## Ambiguities and deliberate deviations

1. **BR-CO-17 tolerance.** The rule text says "rounded to two decimals". The schematron accepts a VAT amount within 1.00 of the computed one, comparing absolute values. We check **exactly** (tax = rounded taxable x rate / 100, to the cent). This is stricter: nothing we produce can fail it, and we may reject a value the validator would accept. The `BR-S-09` check duplicates BR-CO-17 for category S; both ids are reported, because the validator configuration contains both rules (we did not check how KoSIT reports a violation of both).
2. **XPath `round()` rounds ties toward positive infinity**, ours away from zero. They differ for negative ties. The validator compares absolute values with a tolerance, so our results pass; we did not verify this against KoSIT with negative amounts (spike 01 had none).
3. **BR-CO-10, BR-CO-13, BR-CO-14** are implemented by the validator as `round(sum x 100) / 100`, which is the identity for two-decimal amounts. We compare exactly.
4. **BR-CO-09** checks the form (two capital letters), not the register of ISO 3166-1 country codes.
5. **Seller identification.** For categories S, Z, E, AE the seller needs a VAT id (BT-31) or tax registration id (BT-32, the German Steuernummer). For K (BR-IC) and G the text names BT-31 or the tax representative's VAT id (BT-63), so a Steuernummer is **not** enough. The tax representative (BT-63) is not modelled.
6. **BR-CO-26** needs BT-29, BT-30 or BT-31; a seller with only a Steuernummer (BT-32) fails it. XRechnung (BR-DE-16) accepts BT-32 but still applies BR-CO-26; measured in prompt 07, see "Seller with a Steuernummer only".
7. **"Exactly one" breakdown** (BR-Z-01, BR-E-01, BR-AE-01, BR-IC-01, BR-G-01, BR-O-01): only category S may have several breakdowns (one per rate). A category other than S with two different rates fails.
8. **Not modelled:** price base quantity (BT-149, BT-150), item price discount (BT-147), VAT categories L and M, currencies other than EUR, tax representative, payment details. The arithmetic is sign-agnostic, and negative amounts work in both document types. Since prompt 07, a credit note (381) with negative amounts or without a preceding invoice reference is refused by `packages/einvoice` (`DS-381-SIGN`, `DS-381-REF`); the preceding invoice reference (BG-3) is modelled. See "Credit notes, Storno and seller identification".
9. **Not implemented:** BR-DEC-* (cents are integers, so at most two decimals by construction) and the XRechnung-specific BR-DE-* rules other than BR-DE-1, BR-DE-19 and BR-DE-23-a (see "Payment, draft and extraction"); those belong to the XML mapping in `packages/einvoice`.
10. **Rule texts in findings are our own wording** of the validator's rules, not quotations.
11. **Rate of category O contradicts the prompt text.** Prompt 03 listed "AE/K/G/O/E -> 0 %". The validator rules BR-O-05, BR-O-06 and BR-O-07 say that a line, document allowance or document charge in category O "shall not contain" a VAT rate. We follow the validator: category O requires the rate to be **absent**, and a rate of `0` on category O is reported as BR-O-05/06/07. AE, K, G, E (and Z) require exactly `0`; S requires more than `0`.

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
