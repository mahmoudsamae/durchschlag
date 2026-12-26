# ADR-0020: Customers as the source of buyer data, and Skonto in BT-20

- Status: accepted
- Date: 2026-12-26

## Context

Buyer data was typed or extracted again for every invoice, and payment terms existed as one company-wide sentence. Businesses also grant Skonto, a discount for early payment, and XRechnung defines a machine-readable form for it.

## Decisions

### 1. The register is a source a person picks from

- AI extracts, code decides ([ADR-0001](0001-ai-extracts-code-decides.md)). The review can fill the buyer from the customer register, never from the document and never by itself. A matching customer (same VAT ID, or same folded name and post code) is **suggested**.
- Choosing a customer opens a comparison. Empty fields are preselected, differing fields are not, and an empty register value never clears a field. Nothing reaches the form before "Übernehmen".
- The server accepts a link only to an active customer of the session's company, or the one the invoice already has.
- Customers are archived, not deleted: invoices point at them and the foreign key refuses the delete.
- Creating, changing, archiving and restoring are written to the audit chain by a trigger, with the customer id and the **names** of changed fields, never a value.
- No plan limit on customers ([ADR-0019](0019-billing-in-test-mode.md) names none).

### 2. No separate buyer snapshot

`invoices.draft.buyer` already holds the buyer as used. It is locked from `reviewed`, frozen at finalization, and the files are rendered from it. A second copy could only drift. A test edits and archives the customer after finalization and compares draft, XML and link.

### 3. VAT ID and Leitweg-ID

- VAT IDs are checked per country prefix (core `isValidVatId`).
- Leitweg-ID: "Leitweg-ID Format-Spezifikation" 2.0.2 (28.07.2021), chapters 2.1 to 2.4: coarse address of 2, 3, 5, 8, 9 or 12 digits starting with 01 to 16 or 99, fine address of up to 30 letters or digits, two check digits (ISO/IEC 7064 MOD 97-10). The specification has one worked example and no invalid one; the invalid test cases are derived from it.
- An ordinary reference such as `4711-12` has the same shape, so the customer form asks which kind it is. Only a Leitweg-ID is checked strictly; it sets XRechnung and needs an email. That a Leitweg-ID makes XRechnung mandatory is **[VERIFY]** (to be checked in session 9). The review keeps the frozen shape rule `isLeitwegId`.

### 4. Skonto in BT-20

Source: "Spezifikation Standard XRechnung" 3.0.2, Fassung 20.06.2024, chapter 11 (BT-20), rule BR-DE-18 and chapter 13.2.

- One entry per level: `#SKONTO#TAGE=14#PROZENT=2.00#`, upper case, a dot and exactly two decimals, no other whitespace, a line break after **every** entry. `BASISBETRAG` is only for a base other than the amount due, so we never write it.
- Free text beside the entries is allowed and must not contain `#`.
- With Skonto, BT-20 is: one German sentence per level, then the invoice's own terms or else "Zahlbar bis zum <due date> ohne Abzug.", then the entries. The company default is left out, because it may say "ohne Abzug" for a period in which Skonto applies.
- The same text goes into ZUGFeRD EN 16931. One function (`packages/einvoice` `paymentTerms`) builds it; the PDF page prints the sentences without the entries.
- The date is the issue date plus the days, the amount is percent of the amount due in integer cents, rounded half away from zero ([ADR-0007](0007-money-quantities-and-rounding.md)). That `TAGE` counts from the issue date is **[VERIFY]**: we found no stated start in the specification. The issue date stays; to be checked in session 9.
- Skonto changes no amount of the invoice. The VAT correction happens when the customer actually pays with the discount (§ 17 Abs. 1 UStG).
- Product rules, ours and not law (`DS-SKONTO-*`): a due date is required; a period does not end after it; above 0 and below 100 percent; at most two levels, the second longer and smaller; an amount due above zero; none on a correction (381). `app.create_correction` drops Skonto and the invoice's own terms.

### 5. The validator does not prove the whole rule

Measured against KoSIT (configuration 2026-08-31): XRechnung rejects a missing final line break, one decimal, a comma and lower case (BR-DE-18). The ZUGFeRD scenario accepts all of them, and both accept `#` inside free text. So the exact bytes are tested for both formats and our own check refuses `#` in free text for both.

## Consequences

- A company whose master-data payment terms contain `#` must remove it before the next invoice.
- Skonto printed on an uploaded document is not extracted; the reviewer enters it. Session 7b.2 added a "Skonto found on the original" hint ([ADR-0021](0021-incoming-e-invoices.md)).
