# @durchschlag/einvoice

Typed invoice to EN 16931 / XRechnung CII XML, the hybrid ZUGFeRD PDF, and the validation release path (ADR-0009). It is the single place where our own types meet the XML library.

**Must NOT contain:** arithmetic on money outside `packages/core`, a `CustomizationID` copied from input (it is always set from the target format, see spike 01), AI calls, database access, or any step that weakens or skips a validator.

## Use

```ts
import { buildEInvoice, localServices } from '@durchschlag/einvoice';

const r = await buildEInvoice(invoice, 'zugferd', { services: localServices(), sellerContact });
if (!r.ok)
  console.error(r.error.stage, r.error.ruleIds); // typed, never a half result
else store(r.value.xml.bytes, r.value.pdf?.bytes, r.value.xml.sha256, r.value.pdf?.sha256);
```

Order: core checks and format checks, then XML, then KoSIT must accept (with the scenario of the format), then, for `zugferd` only, the Gotenberg Factur-X PDF (residual 0), then the Mustang wrapper must accept. `xrechnung` is XML only. Details and reasons: [ADR-0009](../../docs/adr/0009-hybrid-pdf-generation.md), credit notes and Storno: [ADR-0007](../../docs/adr/0007-money-quantities-and-rounding.md).

## Tests

```sh
pnpm --filter @durchschlag/einvoice test            # unit tests, HTTP mocked, golden files compared
UPDATE_GOLDEN=1 pnpm --filter @durchschlag/einvoice test   # rewrite golden files (review the diff!)

wsl docker compose up -d --wait kosit mustang gotenberg     # from the repository root
pnpm --filter @durchschlag/einvoice test:services   # fixtures, rule cross-check, Storno evidence on the real services
```

Golden files live in `golden/`: `<fixture>.<format>.xml` and `<fixture>.html.golden` (the extension keeps Prettier off them). PDFs are not golden files: Gotenberg writes a new trailer `/ID` per render. The services test checks that the embedded `factur-x.xml` equals the golden XML byte for byte.
