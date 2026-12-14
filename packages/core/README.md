# @durchschlag/core

Pure domain logic: money as integer cents, exact decimals, VAT and rounding, document totals, pre-validation checks against the EN 16931 business rules, the invoice state machine and the shared zod contracts. It must stay testable in milliseconds and reusable anywhere.

**The public API is frozen** ([ADR-0007](../../docs/adr/0007-money-quantities-and-rounding.md)): later prompts may add exports, never change or remove one without an ADR.

| Module             | What it holds                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `decimal`, `money` | `Cents`, scaled `bigint` quantities and prices, `divRoundHalfAwayFromZero`, parse and format helpers                  |
| `vat`              | VAT categories S, Z, E, AE, K, G, O with their rate and exemption rules, `vatAmountCents`                             |
| `totals`           | `computeTotals`: BT-106 to BT-115 and the VAT breakdown                                                               |
| `checks`           | `runChecks`: 93 business rules with rule id, path, German and English message                                         |
| `payment`          | `PaymentInfoSchema` (BT-81, BT-84 IBAN with mod-97, BT-86, BT-83, BT-20), `isValidIban`                               |
| `draft`            | `InvoiceDraftSchema` (what the review screen edits), `TenantMasterDataSchema`, `buildInvoice`                         |
| `extraction`       | `ExtractionResultSchema`: what the AI may return, strict, a confidence per field; rejects any seller or payment field |
| `state-machine`    | `transition(state, event)` returning a `Result`, never throwing                                                       |
| `document-types`   | invoice (380) and credit note (381)                                                                                   |
| `contracts`        | zod schemas and inferred types: `Invoice`, `Totals`, parties, lines, events                                           |

```ts
import {
  buildInvoice,
  computeTotals,
  formatCents,
  InvoiceDraftSchema,
  runChecks,
  TenantMasterDataSchema,
} from '@durchschlag/core';

const invoice = buildInvoice(InvoiceDraftSchema.parse(draft), TenantMasterDataSchema.parse(master)); // seller + payment come from master data
const totals = computeTotals(invoice); // exact, VAT rounded once per category and rate
const findings = runChecks(invoice, totals); // [] when the invoice is consistent
console.log(formatCents(totals.payable)); // "96.30"
```

**Must NOT contain:** any I/O (database, network, filesystem, clock, randomness), framework imports, `Intl`, `Date`, floating point arithmetic on amounts, or runtime dependencies other than `zod`. A new runtime dependency needs an ADR first.
