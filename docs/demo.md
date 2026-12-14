# Public demo

Goal: anyone can try **every feature**, free, without an account and without entering real data, in under 3 minutes.

## Visitor flow

```
Landing page ──► "Demo starten" (no sign-up)
                    │  Turnstile check, anonymous session
                    ▼
        Private sandbox workspace (own tenant, TTL 24 h)
        pre-filled with a fictitious company + sample invoices
                    │
   ┌────────────────┼──────────────────────────┐
   ▼                ▼                          ▼
Use a sample     Edit a sample               Upload own file
(1 click)        (form or download → edit    (warning: no real data,
                  in Word/Excel → re-upload)  deleted after 1 h)
                    │
                    ▼
  Review screen → XML → ZUGFeRD PDF → KoSIT report → finalize → download
```

## Seeded sandbox

Each visitor gets a fresh tenant with fictitious master data ("Bäckerei Muster GmbH", Regensburg) and these samples:

| Sample | Shows |
|--------|-------|
| `01-clean.xlsx` | The happy path, end to end |
| `02-word-template.docx` | Typical hand-made Word invoice |
| `03-mixed-vat.xlsx` | 7 % and 19 % VAT, discount, rounding |
| `04-broken-sum.xlsx` | Line sum does not match the total → caught by deterministic checks |
| `05-missing-vat-id.docx` | Validator error translated into plain German, with a jump to the field |
| `06-injection.docx` | Hidden text tries to change the IBAN → the IBAN stays the master-data value; the attempt is flagged |

## "Break it yourself" challenges

Buttons in the review screen let visitors break an invoice on purpose and watch the system catch it: make the sum wrong, remove the buyer's VAT ID, set an invalid VAT rate, finalize, then try to edit (blocked, Storno offered), finalize twice at once (no duplicate number). This shows the engineering, not only the UI.

## Cost: close to €0

- The standard samples have **pre-computed extraction results** (Tier 0 cache), so clicking them costs no AI.
- Only edited or uploaded files reach the model, limited to 5 AI extractions per session and a global daily cap.
- When a cap is reached, the demo keeps working in manual mode (Tier 4). Nothing breaks, it only stops using AI.

## Abuse and trust

| Risk | Control |
|------|---------|
| Demo used as a free real invoice generator | Every demo PDF is watermarked "DEMO – keine gültige Rechnung"; the XML carries a demo note; seller data starts as fictitious; rate limits. Tradeoff accepted: a determined user could still copy the XML, so the disclaimer is explicit. |
| Real personal data uploaded | Clear warning before upload; own uploads deleted after 1 hour; whole sandbox deleted after 24 h; logs never contain content |
| Bots and budget burning | Cloudflare Turnstile, per-IP limits, daily cap, WAF kill switch |
| Visitors seeing each other's data | Each sandbox is a real tenant behind the same RLS as production, so the demo also proves isolation |

## Privacy

No account, no email, no tracking, no non-essential cookies (one session cookie only). Impressum and privacy notice linked from every page. Usage counted server-side as anonymous totals (sessions started, invoices finalized, challenges completed) for `docs/evidence.md`.

## Sharing

After finalizing, the visitor can create a share link (unguessable token, expires with the sandbox) to show the result, e.g. a recruiter sending it to a colleague.

## Lifecycle

- Sandbox TTL 24 h; own uploads 1 h.
- A cleanup job runs hourly; a full reset runs nightly (reusing the existing demo-reset pattern and its heartbeat).
