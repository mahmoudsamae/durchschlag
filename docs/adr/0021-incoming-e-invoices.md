# ADR-0021: Incoming e-invoices

- Status: accepted
- Date: 2026-12-26

## Context

Since 1 January 2025 every domestic business must be able to receive e-invoices ([compliance-de.md](../compliance-de.md), section 1). The product only issued them. A received file comes from outside, is often the basis of a payment, and is a voucher that must be kept as it arrived.

## Decisions

### 1. A separate area

Incoming invoices have their own tables, routes and roles. No numbering, no finalize, no Storno. The status is `received → checked → paid`, with one way back (`paid → checked`) for a misclick, set by a person and audited. The product pays nothing and books nothing.

Roles: every role reads and exports, owner and member write (`incoming.read`, `incoming.export`, `incoming.write`). No plan limit ([ADR-0019](0019-billing-in-test-mode.md) names none).

### 2. Intake

- XRechnung or EN 16931 as CII or UBL 2.1 XML, and ZUGFeRD / Factur-X PDF. Size, magic bytes and encryption checks as in [ADR-0013](0013-safe-intake.md).
- The received bytes are stored write-once under their sha256, before anything parses them. For a PDF the extracted XML is stored too, under its own hash.
- PDF attachments are read in a child process with an empty environment, a heap and memory cap, a timeout and a capped, schema-checked answer ([ADR-0014](0014-deterministic-extraction.md)). Exactly one attachment with a standard name (`factur-x.xml`, `zugferd-invoice.xml`, `xrechnung.xml`) is used; other XML files give a notice; two standard names are refused as ambiguous; only other names are refused.
- XML goes through the safe parser (no DTD, size, depth and element limits) **before** the validator sees it. UTF-8, UTF-16 with BOM, and declared ISO-8859-1, ISO-8859-15 or Windows-1252 are read; other encodings are refused. At most 5 MiB of XML and 1 000 lines.

### 3. Duplicates

- The same file, or the same seller VAT ID and invoice number, gives no second record: the upload says since when the invoice is there.
- A second file with the same VAT ID and number but other content is kept, and the recorded invoice shows a red notice that names a different IBAN.
- Without a VAT ID, the same name and number only warns ("möglicherweise doppelt"): too weak to refuse a record.
- A lock per company makes two simultaneous receipts see each other.

### 4. Three verdicts

Recording and validating are separate jobs, so a validator outage loses nothing. KoSIT judges the received bytes, not a re-encoded string.

`valid`, `invalid`, `not_checkable` (no scenario for the profile), and `pending` or `unavailable` while there is no answer. KoSIT answers HTTP 406 both for an invalid invoice and for a profile it has no scenario for (Factur-X BASIC, EXTENDED, MINIMUM); calling a legitimate EXTENDED invoice invalid would be wrong. An invalid invoice is stored and shown, with the rule ids.

### 5. Read, recompute, never correct

A tolerant model separate from the strict `InvoiceSchema`: real invoices carry other currencies, type codes and more decimals. A missing or unreadable value is noted, never guessed. Totals are recomputed with `packages/core` in integer cents and differences are shown; what cannot be computed exactly is "not recomputed", not a difference. The content of a recorded invoice cannot change and cannot be deleted (triggers).

### 6. Invoice redirection fraud

- A warning when the IBAN differs from the seller's last invoice **or** from the last trusted one. "Trusted" means it had no bank warning, or a person ticked "Bankverbindung telefonisch bestätigt". Comparing with the last one only would go quiet on the second fraudulent invoice.
- The warning never blocks and nothing is trusted by itself.
- The seller is found by VAT ID, else by normalised name.
- Also: a Factur-X / ZUGFeRD MINIMUM or BASIC-WL file gets its own warning (not a full e-invoice, **[VERIFY]**); IBAN checksum, first invoice of this seller, payee other than the seller, buyer name or VAT ID other than the master data.

### 7. Viewer and export

The readable invoice stands beside the received XML (the X-ray slider of the review, now a shared component). The XML on screen is formatted; the download is byte-exact, through signed URLs, as an attachment. Audit events hold ids and codes, never an IBAN or an invoice number.

The GoBD export includes incoming invoices of the date range (invoice date, else received date) under `eingang/`, with their own index and a hash check. An export of selected outgoing invoices and the accounting CSV stay outgoing only.

### 8. Skonto on an uploaded document

Deterministic rules read German and English wording. The result is stored in the extraction's **provenance**, not in `ExtractionResult`, from which the AI schema derives. The review shows it with "Übernehmen"; no field is filled before the click. A negation, a date instead of days, or two different statements give no hint. The eval gate allows no wrong hint.

## Known limits

- KoSIT checks the XML only. The PDF/A container is not validated, and the printed page is **not compared** with the XML; the viewer says that the XML is what counts.
- Only attachments in the PDF's attachment list are found. Two attachments registered under the same name appear as one.
- A fraudster using a slightly different name and no known VAT ID looks like a new seller; "first invoice of this seller" is the only signal.
- The first invoice of a seller has nothing to compare its IBAN with.
- That a Skonto period starts at the invoice date stays **[VERIFY]** (ADR-0020). A Skonto offer "until <date>" gives no hint.
- Not built: receiving by email or Peppol, payments, booking.
