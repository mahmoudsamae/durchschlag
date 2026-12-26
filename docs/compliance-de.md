# German legal requirements

> Engineering summary from secondary sources (IHK, BMF summaries). **Not legal or tax advice.** Items marked **[VERIFY]** must be checked against the primary text (UStG, UStDV, AO, BMF letters) before they are relied on.

## 1. The e-invoice obligation (Wachstumschancengesetz, § 14 UStG)

| Date | Rule |
|------|------|
| since 1 Jan 2025 | Every domestic business must be able to **receive** e-invoices. |
| until 31 Dec 2026 | Paper invoices are still allowed. Other electronic formats (e.g. plain PDF) are allowed with the recipient's consent. |
| 1 Jan 2027 | Businesses with prior-year total turnover **above €800,000** must **issue** e-invoices for domestic B2B supplies. |
| until 31 Dec 2027 | Businesses at or below €800,000 may continue the transition rules. EDI formats are allowed with consent. |
| 1 Jan 2028 | Only e-invoices in a format compliant with **EN 16931**. |

Exempt from issuing (may keep "other invoices"): small-business owners under § 19 UStG (Kleinunternehmer; § 34a Satz 4 UStDV: their invoice "kann abweichend von § 14 Absatz 2 Satz 2 des Gesetzes immer als sonstige Rechnung … übermittelt werden", checked on gesetze-im-internet.de on 15 Dec 2026), invoices up to €250 (Kleinbetragsrechnungen) and travel tickets (§§ 33, 34 UStDV).

Sources: [IHK Ostthüringen, transition rules](https://www.ihk.de/gera/recht-und-steuern/fokus-erechnung/uebergangsregelung-6246184), [IHK Schwerin, changes 2027](https://www.ihk.de/schwerin/recht/gesetzliche-aenderungen-2027-was-auf-unternehmen-zukommt-7205372)

**Product consequence:** the system targets EN 16931. It outputs **ZUGFeRD** (PDF/A-3 with embedded XML, EN 16931 profile) for every invoice and, in addition, **XRechnung** (pure XML) when the buyer has an email address and a buyer reference and the reviewer chooses it, or always when the buyer reference is a Leitweg-ID (public buyers). The statute (§ 14 Abs. 2 Satz 2 Nr. 1 UStG, checked on gesetze-im-internet.de on 15 Dec 2026) requires an e-invoice following the European standard, not XRechnung specifically; the review screen's "Warum?" note says so. **[VERIFY]** that a Leitweg-ID makes XRechnung mandatory (the product treats it as such because public buyers use it); **[VERIFY]** that ZUGFeRD in the EN 16931 profile qualifies (BMF letter below; the note about it is not shown until it is read in the primary text).
**[VERIFY]** BMF letter of 15 Oct 2024: ZUGFeRD from version 2.0.1 qualifies, but **not the MINIMUM and BASIC-WL profiles**, because they do not carry all mandatory EN 16931 fields.

**Received MINIMUM and BASIC-WL files (session 7b.2).** The product shows its own warning for these two profiles: no invoice lines, not EN 16931, ask the supplier for an XRechnung or ZUGFeRD from profile EN 16931. The file is still stored. The legal status is **[VERIFY]**, to be read in the primary text in session 9: BMF letter of 15 Oct 2024, III C 2 - S 7287-a/23/10001 :007 ([copy at IHK](https://www.ihk.de/blueprint/servlet/resource/blob/6287096/b75ea97a08683f14991b4315c44fee1c/bmf-schreiben-15-10-2024-e-rechnung-data.pdf)), together with the second letter of 15 Oct 2025 ([BMF FAQ](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html)).

## 2. What the structured data must contain

- The mandatory invoice details of § 14 Abs. 4 UStG must be in the **structured (XML) part**.
- The information essential for VAT must be in the structured part. Details may go into an embedded attachment referenced from the structured part (BMF letter as summarised by [IHK Köln](https://www.ihk.de/koeln/hauptnavigation/recht-steuern/steuern/bmf-schreiben-zur-e-rechnung-vom-15-10-2025-6774012)). **[VERIFY]** the date of that letter against the BMF original.
- A failed technical validation does not automatically mean the input-tax deduction is lost (same source). The product still treats **a passing KoSIT validation as the release condition**, because that is the stricter and safer rule.

## 3. Archiving (GoBD, § 147 AO, § 14b UStG)

- **Retention:** accounting vouchers, including invoices, **8 years** since 1 Jan 2025 (was 10), changed by the Fourth Bureaucracy Relief Act (BEG IV). The period starts at the end of the calendar year. ([IHK Südlicher Oberrhein](https://www.ihk.de/freiburg/unternehmen-beraten/recht-steuern/steuerrecht/aufbewahrung-von-geschaeftsunterlagen-6784604))
- **The structured XML is what must be archived.** Storing only a PDF is not enough. For a hybrid (ZUGFeRD) invoice, the PDF part must be kept only if it contains tax-relevant information beyond the XML. ([IHK Ostthüringen](https://www.ihk.de/gera/recht-und-steuern/aktuelles-rechtundsteuern/aufbewahrung-von-e-rechnungen-6636974))
- Data must stay **complete, unchanged and machine-readable** (same source). The GoBD change of the BMF letter of 14 Jul 2025 applies without a transition period. ([EY](https://www.ey.com/de_de/technical/steuernachrichten/konkretisierung-der-gobd-mit-blick-auf-e-rechnungen))

**Product consequence:**

- The XML is stored as the primary artefact, together with the PDF/A-3, both with a sha256.
- Finalized invoices are immutable (database trigger). Corrections are made only by issuing a cancellation invoice (Stornorechnung) and a new invoice.
- Deletion is possible only after the retention period ends, calculated from the end of the calendar year.
- An append-only audit log with a hash chain records who did what and when (traceability, "Nachvollziehbarkeit").
- A procedure documentation (Verfahrensdokumentation) template is part of the docs.

**What session 7.2 implements ([ADR-0017](adr/0017-finalize-artifacts-storno-audit.md)), by GoBD point:**

| GoBD point (secondary summaries, **[VERIFY]** against the BMF letter) | What the product does |
|---|---|
| Unveränderbarkeit (data unchanged) | Finalized invoice: content, number, seller snapshot, review stamp and files cannot change (triggers, tested for the table owner too); files are write-once under their sha256 |
| Nachvollziehbarkeit, Protokollierung (traceable, logged) | Hash-chained, append-only audit log per company: who confirmed, validated, finalized, cancelled, downloaded, changed number ranges, master data (IBAN masked) and roles; timeline on the invoice page |
| Vollständigkeit (complete) | No gaps in numbers (counter and number in one transaction), a refused finalization takes no number; the chosen formats are validated before and after finalization |
| Maschinelle Auswertbarkeit (machine readable) | The XRechnung XML is stored as its own file; the ZUGFeRD PDF/A-3 carries the same data as XML |
| Aufbewahrung (retention) | Finalized invoices and their files cannot be deleted (8 years from the end of the calendar year); a tenant's deletion request is handled by an operator and never removes retained records |
| Verweis auf die ursprüngliche Rechnung bei Korrektur | A Rechnungskorrektur names the original in BT-25/BT-26 from the original's frozen number and date (§ 31 Abs. 5 UStDV) |

**GoBD export (session 7.3, [ADR-0018](adr/0018-lists-exports-duplicates.md)).** The ZIP contains finalized, sent and cancelled invoices whose files are ready: the archived PDF, the XRechnung XML when it was produced, an index, a manifest of sha256 hashes, and the current audit head. Since session 7b.2 a date-range export also holds the received invoices under `eingang/`. It does **not** contain a Verfahrensdokumentation, drafts, or a certified DATEV format. The accounting CSV is DATEV-like only.

**Still the business's own duty, not something software can do for it:** the **Verfahrensdokumentation** (the written description of how the business creates, sends, receives and archives invoices; ours is a template), **tax-law correctness of what is invoiced** (VAT category and rate, reverse charge, exemption wording), keeping the originals of invoices **received outside this product** (on paper, or by email and never uploaded), **backups and the 8-year retention in practice** (a company that stops using the product must export its data first), and sending the invoice to the buyer in a format the buyer can process. The audit log's integrity against someone with full database rights depends on keeping an outside copy of its head hash (ADR-0017).

**Received invoices (session 7b.2, [ADR-0021](adr/0021-incoming-e-invoices.md)).** This covers the receiving duty of section 1 for a file the business uploads.

- The received file is archived byte-exact and write-once with its sha256 before anything reads it; for a hybrid PDF the embedded XML is archived too, with its own sha256.
- A recorded invoice's content cannot be changed or deleted (database triggers). Receipt, viewing, checking, "marked paid" and downloads are in the hash-chained audit log.
- The validator's report is kept. An invalid invoice is kept and marked, not refused.
- **What the product does not do:** it pays nothing, books nothing, decides nothing about input tax deduction, never corrects a received document, and has no email or Peppol inbox. Whether a received invoice entitles to input tax deduction is for the business and its tax advisor.

## 4. Invoice numbers

§ 14 Abs. 4 Nr. 4 UStG requires a unique invoice number (one or more series of numbers). A strictly gapless sequence is, according to secondary sources, not required by law (UStAE 14.5 Abs. 10) **[VERIFY]**, but gaps raise questions in a tax audit, so the product prevents them. **Product consequence:** the number (`RE-<year>-<counter>`, year of the issue date) is assigned only at finalization, from a per-tenant, per-year counter locked inside the same transaction, so concurrent finalizations cannot produce duplicates or gaps, and a rollback gives the number back. Drafts carry no number. Implementation and measured concurrency: [ADR-0005](adr/0005-invoice-number-at-finalize.md).

**Ranges and dates (session 7.2).** Invoices and Rechnungskorrekturen are two number ranges (default prefixes `RE`, `RK`), each with a counter per year; a business that continues its Word numbering can set the first number of a year until the first invoice of that range and year is finalized; a prefix cannot change for a year that has numbers. The issue date must not lie in the future and must not be earlier than the last invoice of the same range and year: **rules of this product, not law**; § 14 UStG asks for an issue date and a unique number and says neither, and the UI and the messages label both as Durchschlag rules. The statement of the supply date (§ 14 Abs. 4 Satz 1 Nr. 6 UStG) is required before finalization: a date, a period, or the sentence "Leistungsdatum entspricht Rechnungsdatum" (the exact wording the tax office expects is **[VERIFY]**: the law asks for the statement, not for these words).

## 5. Other rules that affect the product

| Topic | Rule | Consequence |
|-------|------|-------------|
| Data protection | GDPR (DSGVO) and BDSG | See [data-protection.md](data-protection.md) |
| Imprint | § 5 DDG (Digitale-Dienste-Gesetz, replaced the TMG in 2024) | Impressum on the public demo |
| Cookies / device access | § 25 TDDDG | No non-essential cookies, so no consent banner needed |
| Accessibility | Barrierefreiheitsstärkungsgesetz (BFSG), since 28 Jun 2025, mainly for consumer-facing services | WCAG 2.1 AA as a quality goal, although this is a B2B tool **[VERIFY]** whether it applies |
| AI | EU AI Act: invoice extraction is not a high-risk use; Art. 4 requires AI literacy of deployers **[VERIFY]** | AI use disclosed in the UI and the docs |

## 5a. Skonto and agreed reductions

- § 14 Abs. 4 Satz 1 Nr. 7 UStG: an invoice states every reduction of the consideration agreed in advance that is not already deducted. The Skonto sentence in BT-20 and on the page does that. ([§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html), checked 25 Dec 2026)
- § 17 Abs. 1 UStG: when the consideration changes, the supplier corrects the VAT and the recipient the input tax, for the period in which the change happens. Skonto therefore changes no amount of the invoice. ([§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html), checked 25 Dec 2026)
- The machine-readable form in BT-20 is a rule of XRechnung (BR-DE-18), not a law ([ADR-0020](adr/0020-customers-and-skonto.md)).

## 6. "Warum?" notes in the review screen

The review screen explains key fields with short notes from one registry, `apps/web/content/legal-notes.ts` (German and English, norm, official URL, Stand date). They are general information, not legal or tax advice, and each note says so. Every shown note was checked against the linked text on gesetze-im-internet.de on 15 Dec 2026; the pages carry no date of their own, so the Stand date is the date of our check. A note whose wording we cannot find in a primary source stays in the registry marked **[VERIFY]** with `verified: false` and is never shown (unit test).

| Note | Norm | Source |
|------|------|--------|
| Invoice number | § 14 Abs. 4 Satz 1 Nr. 4 UStG | [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) |
| Issue date | § 14 Abs. 4 Satz 1 Nr. 3 UStG | same |
| Skonto (checked 25 Dec 2026) | § 17 Abs. 1 UStG | [§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html) |
| Delivery date | § 14 Abs. 4 Satz 1 Nr. 6 UStG | same |
| Seller tax number / VAT ID | § 14 Abs. 4 Satz 1 Nr. 2 UStG | same |
| VAT rate and category | § 14 Abs. 4 Satz 1 Nr. 8 UStG | same |
| E-invoice obligation | § 14 Abs. 2 Satz 2 Nr. 1 UStG | same |
| Buyer VAT ID | § 14a Abs. 1 Satz 3 UStG | [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) |
| Reverse charge, required wording | § 14a Abs. 5 UStG | same |
| Retention (8 years) | § 14b Abs. 1 UStG | [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html) |
| Transition rules 2026/2027 | § 27 Abs. 38 UStG | [§ 27 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html) |
| Kleinunternehmer invoice | § 34a Satz 1 Nr. 5 UStDV | [§ 34a UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34a.html) |
| Kleinunternehmer and e-invoices | § 34a Satz 4 UStDV | same |
| Correction / cancellation | § 31 Abs. 5 UStDV | [§ 31 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html) |
| Receiving e-invoices | **[VERIFY]** not found in the texts above | hidden |
