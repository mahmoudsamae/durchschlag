# Public demo

> Built in session 8.1: start, sandbox, limits, cleanup ([ADR-0006](adr/0006-demo-sandbox-per-visitor.md)). Marked **(planned)**: not built yet.

Goal: anyone can try **every feature**, free, without an account and without entering real data, in under 3 minutes.

## Visitor flow

```
Landing page ──► "Demo starten" (no sign-up)
                    │  Turnstile check, demo session
                    ▼
        Private sandbox workspace (own tenant, TTL 24 h)
        pre-filled with a fictitious company + sample invoices
                    │
   ┌────────────────┼──────────────────────────┐
   ▼                ▼                          ▼
Use a sample     Edit a sample               Upload own file
(1 click)        (form or download → edit    (warning: no real data,
                  in Word/Excel → re-upload)  deleted after 24 h)
                    │
                    ▼
  Review screen → XML → ZUGFeRD PDF → KoSIT report → finalize → download
```

## Seeded sandbox

Each visitor gets a fresh company with fictitious master data ("Bäckerei Muster GmbH", Regensburg). It is filled through the real commands and the real validation (`apps/web/lib/demo/content.ts`), with dates of the last weeks:

| What | Shows |
|------|-------|
| 3 customers | The customer register |
| 3 finalized invoices, one of them cancelled by its Rechnungskorrektur | Numbers, archive, audit trail, Storno |
| 1 draft in review, correct | The way from review to the final files |
| 1 draft in review whose printed total is wrong | The checks, and fixing an error |
| 2 received e-invoices of one supplier, the second with another IBAN | Receiving, and the warning about changed bank details |

## "Break it yourself" challenges (planned)

Buttons in the review screen let visitors break an invoice on purpose and watch the system catch it: make the sum wrong, remove the buyer's VAT ID, set an invalid VAT rate, finalize, then try to edit (blocked, Storno offered), finalize twice at once (no duplicate number). This shows the engineering, not only the UI.

## Cost: close to €0

A sandbox never calls a model, sends no mail and never contacts Stripe. What the rules cannot read, the visitor types in.

## Abuse and trust

| Risk | Control |
|------|---------|
| Demo used as a free real invoice generator | Every demo PDF is watermarked "DEMO – keine gültige Rechnung"; the XML carries a demo note; seller data starts as fictitious; rate limits. Tradeoff accepted: a determined user could still copy the XML, so the disclaimer is explicit. |
| Real personal data uploaded | Clear warning before upload; whole sandbox, uploads included, deleted after 24 h; logs never contain content |
| Bots and budget burning | Cloudflare Turnstile, 3 starts per address and hour, 200 sandboxes at once, limits on uploads, invoices and exports; WAF kill switch (planned) |
| Visitors seeing each other's data | Each sandbox is a real tenant behind the same RLS as production, so the demo also proves isolation |

## Privacy

No account, no email, no tracking, no non-essential cookies (one session cookie only). What is stored and for how long: [data-protection.md](data-protection.md). Planned: Impressum and privacy notice linked from every page, and anonymous totals (sessions started, invoices finalized, challenges completed) for `docs/evidence.md`.

## Sharing (planned)

After finalizing, the visitor can create a share link (unguessable token, expires with the sandbox) to show the result, e.g. a recruiter sending it to a colleague.

## Lifecycle

- A sandbox and its session end after 24 h, on "Neu starten" or on sign-out.
- The worker looks for ended sandboxes every minute and deletes rows, files and audit entries. There is no nightly reset, because nothing is shared.
