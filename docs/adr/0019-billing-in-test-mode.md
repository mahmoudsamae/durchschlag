# ADR-0019: Billing in test mode

- Status: accepted
- Date: 2026-12-23

## Context

A SaaS needs plans, limits and subscriptions. This is a portfolio project: it must show how billing is built, and it must never take money. Two rules frame everything: German retention law (GoBD) means a company must always reach its finalized invoices, and a web server is the part of the system most likely to be compromised.

## Decisions

### 1. Test mode is enforced in code

- The web app, the worker and the setup script refuse every Stripe key that does not start with `sk_test_` or `rk_test_` and do not start (`packages/billing/src/config.ts`). The error names the variable, never the value.
- **A live webhook signing secret cannot be recognised**: `whsec_` looks the same in both modes. So every event is refused unless it says `livemode: false`.
- The billing page always shows "Testmodus – es wird nichts berechnet. Testkarte 4242 4242 4242 4242." The banner is part of the view, not an option.

### 2. Plans are data in `packages/core`

| | Free | Pro |
|---|---|---|
| Finalized invoices (380) per month, Europe/Berlin | 5 | 200 |
| Seats: members plus open invitations | 3 | 10 |
| AI budget per UTC month | 0,20 € | 1,00 € |
| Read, download, export the archive | always | always |
| Price per month | 0 € | 9 € (test) |

A plan belongs to the company. `active` and `trialing` give the bought plan. `past_due` keeps it for 7 days from when we first saw it; every other status means Free. An unknown Stripe price buys nothing.

### 3. Limits sit at the action, archive access has none

- Checked on the server in the transaction of the action, under one advisory lock per company, so parallel requests cannot pass a limit together. The answer names the limit and links to the billing page.
- The count of invoices comes from the append-only audit log. Corrections (381) are never counted and never blocked: a Storno is a duty.
- The AI budget is the smaller of the plan's and the operator's (`AI_TENANT_MONTHLY_BUDGET_EUR`). A used-up budget never stops an invoice; it is read without AI.
- Reading, downloading and exporting is **never** blocked by plan, payment state or cancellation. `exports` has the type `true`, a test walks every role through all four dead subscription states, and another keeps the reading code free of billing imports.
- A downgrade deletes nothing. Members stay, invitations already sent can be accepted; only new ones are refused. An advisor whose access ran out keeps the seat until removed, so extending access is no way around the limit.

### 4. Inbox: the web app stores, the worker decides

```
Stripe ──► POST /api/stripe/webhook                       worker, job billing_sync
           size cap → raw body → signature → livemode     lease → ask Stripe for the customer and ALL subscriptions
           → one transaction: stripe_events + job         → check customer and tenant → app.apply_subscription
           → 200                                          → retries with backoff, dead after 8 with an audit event
```

- The payload is trusted for one thing: something happened to this customer. The company is looked up from our own link, never from the event.
- The event id is the primary key of the inbox and the dedupe key of the job: a replay is a no-op.
- Every event leads to the same question, and the answer is the whole current state, so order does not matter. The database clock is read **before** Stripe is asked, and an answer to an older question never replaces a newer one.
- `app.apply_subscription` is granted to the worker role only and needs the lease of a `billing_sync` job of that company. The web app's role has no way to change a subscription.

### 5. Checkout and portal

Owner only, with a sign-in in the last 15 minutes. One Stripe customer per company, linked once. Before a Checkout the web app checks our row and asks Stripe, so a late webhook does not lead to a second subscription. Return addresses come from `APP_BASE_URL`. Cancelling in the portal takes effect at the end of the period. Coming back from Checkout changes nothing; the page says it is waiting until the worker has applied the state.

### 6. Keys, least privilege

| Variable | Used by | Permissions of the restricted test key |
|---|---|---|
| `STRIPE_SECRET_KEY` | web | Customers write, Checkout Sessions write, Customer portal write, Subscriptions read, Prices read |
| `STRIPE_WORKER_KEY` | worker | Customers read, Subscriptions read. Without it the worker uses `STRIPE_SECRET_KEY` |
| `STRIPE_SETUP_KEY` | setup script, once | Products write, Prices write, Customer portal write. Delete it afterwards |
| `STRIPE_WEBHOOK_SECRET` | web | the signing secret, not a key |

The names of the permissions in the dashboard are **[VERIFY]** at first use.

## Setting it up on Windows

1. `pnpm --filter @durchschlag/db db:migrate`, then `pnpm build`.
2. Put the four variables into the root `.env` (names in `.env.example`).
3. `pnpm --filter @durchschlag/billing stripe:setup`. It creates product, price (`lookup_key` `durchschlag_pro_monthly_v1`) and portal configuration; running it again changes nothing.
4. `winget install Stripe.StripeCLI`, open a new terminal, `stripe login`.
5. `stripe listen --forward-to localhost:3001/api/stripe/webhook --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.payment_failed`. It prints the `whsec_...` for `STRIPE_WEBHOOK_SECRET`; restart the web app after setting it.
6. Run the web app and the worker. Card `4242 4242 4242 4242`, any future date, any CVC.
7. To see the end of a subscription without waiting for the period: `stripe subscriptions cancel <sub_...>`.

## Consequences

- CI never calls Stripe: the tests use an in-memory Stripe, a scripted transport under the real SDK, and events signed with the SDK's own helper.
- The SDK does not retry 429 by default. `packages/billing/src/retry.ts` retries 429, 5xx and network errors with backoff; the SDK's own retries are off so they do not multiply.

### Residual risks, accepted

- **A compromised web server** can queue re-fetches, but cannot write a subscription. It does hold a Stripe key that can create Checkout sessions, so it could create a genuine subscription at Stripe on bad terms (a trial, for example), which the worker would then apply. **A compromised worker** could write any subscription state.
- Two Checkout pages open at once and both paid give two subscriptions. The better one counts; the other must be cancelled in the portal.
- If every webhook is lost, our state stays old until the next event. There is no periodic reconciliation.
- A customer deleted at Stripe ends the plan, and the company cannot buy again: the link is made once. Repair by hand.

## Not built

Real payments. They need a registered business (Gewerbe), VAT on the subscription, invoices for the subscription itself, terms and a right-of-withdrawal text, and a live-mode review of this document. See `docs/roadmap.md`.
