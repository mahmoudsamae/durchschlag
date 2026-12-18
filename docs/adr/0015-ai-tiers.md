# ADR-0015: AI tiers behind a provider interface

- Status: accepted (session 6, part 2)
- Date: 2026-12-18
- Builds on [ADR-0001](0001-ai-extracts-code-decides.md) (AI extracts, code decides), [ADR-0004](0004-ai-routing-tiers.md) (tiers), [ADR-0012](0012-job-queue.md) (worker role, leases) and [ADR-0014](0014-deterministic-extraction.md) (rules and the eval baseline). Extends the text model of ADR-0014 with hidden-text marks.

## Context

Part 1 reads a document without a model and measures what that gets us. Part 2 adds the model tiers for what the rules cannot read, under three constraints: the owner has **no paid API key** (everything must work, be tested and pass CI without one), a document is untrusted input that may try to instruct the model, and a model costs money per call, so a bug or an attacker must not be able to spend without a limit.

## Decision

1. **Provider interface** (`packages/ai/src/llm/types.ts`): `ExtractionProvider { id, model, extract(input, options) → raw text + usage + latency | failure code }`. Three implementations:
   - `DisabledProvider`: the default. Answers "unavailable"; the document goes to Tier 4 with the code `ai_unavailable`.
   - `RecordedProvider`: replays answers keyed by `sha256(prompt version, model, document)`. **A missing recording throws `RecordedMissingError`**; it is never a live call and never an empty answer, so a changed prompt, input or model fails loudly. Tests and the eval use it.
   - `AnthropicProvider` (`@durchschlag/ai/node`, the only place that touches the network): the official SDK pinned at 1.16.0, schema-constrained JSON output (`output_config.format`), hard `max_tokens`, a timeout, no `tools`. Retries are ours (`maxRetries: 0` in the SDK): only 429, 5xx and network or timeout errors, exponential backoff with full jitter, honouring `retry-after`. Any other 4xx fails at once. Built against its contract with a fake client; **never run against the real API** (no key).
2. **Enabled only by `ANTHROPIC_API_KEY` and `AI_ENABLED=1`** (`selectProviders`). A key alone does nothing. Model ids come from configuration (`AI_MODEL_SMALL`, `AI_MODEL_LARGE`), the defaults are `claude-haiku-5-5` and `claude-sonnet-5-5`, confirmed in the installed SDK's `Model` type (`resources/messages/messages.d.ts` line 3946), and **every model must have a price in `prices.json`**, else AI stays off (`unpriced_model`). A test compares the defaults with both files.
3. **Routing** (`route.ts`). The model runs only when the deterministic result fails its own checks: a required field (issue date, buyer name, one line with name, quantity, price and VAT rate) is missing or below 0.8, or the lines do not reconcile with the printed totals. Tier 2 is the small model; Tier 3 the large one only if the result is still incomplete after Tier 2, **at most one escalation**. A refused or truncated small answer may escalate; an outage, a timeout or a client error does not. A document with no readable text, or longer than `AI_MAX_INPUT_CHARS` (never cut), goes to a person.
4. **Merge** (`merge.ts`): a confident rule or template value (≥ 0.8) wins. The model fills only what is missing or low-confidence. A disagreement is never resolved silently: a confident value stays and is flagged `ai_disagrees` (confidence capped at 0.4). Lines, allowances and charges merge as one unit each. Every value from the model has source `ai`, its model and prompt version in the provenance, and a confidence of 0.7 (below the 0.8 review threshold), so the review screen asks for a look at it whatever the number says.
5. **Injection defence**, in layers, each tested:
   - **Hidden text is never read** by any tier. The DOCX reader marks runs that are `vanish`, white or near-white, or under 4 pt; the PDF reader marks invisible render mode and text outside the page. `visibleOnly()` removes them before the rules and before the model; the count is stored as `hiddenBlocks`. Stricter than flagging: a value cannot come from text that is not there.
   - **A fixed, versioned prompt file** (`prompts/extract-v1.md`), its sha256 on every call. Fixed part first, the document last, between `<<<DOCUMENT` and `DOCUMENT>>>` markers (a marker inside the text is defused), described as data.
   - **Redaction before sending**: IBANs (compact, with spaces, dashes or dots, any case, German and foreign), BICs after a label, card-like numbers (Luhn). Only a count is kept. Seller master data, tenant and file name are never part of the input.
   - **Strict `ExtractionResultSchema`**: any violation (an extra `iban` key, wrong types, invalid JSON, more lines than the cap) rejects the whole answer; nothing is repaired or partly used. The API schema is derived from it by a tested transformer with a committed snapshot; zod stays the only authority.
   - **Deterministic checks** on the validated answer: sums and VAT against the printed totals (core money), VAT rate in `{0, 7, 19}`, no all-0 % against a printed VAT amount, plausible dates. A failed check rejects the answer.
   - **No tools, no network** for the model.
6. **Cost** (`cost.ts`, `prices.json`): prices per model with date and source URL, never in logic. Cost is computed from the usage the provider reports, in integer micro-euros rounded up; the conversion rate is deliberately conservative (1 USD = 1 EUR) and dated. A per-tenant monthly budget and a global daily cap, both in micro-euros (`AI_TENANT_MONTHLY_BUDGET_EUR`, `AI_DAILY_BUDGET_EUR`). **Reserve before the call, settle after**: `app.reserve_ai()` takes each cap with one conditional `UPDATE ... WHERE reserved + spent + p <= cap`, so concurrent reservations re-check the cap on the new row version and cannot exceed it (no check-then-act); the day and month rows are always taken in the same order (no deadlock); if the month cap refuses, the day reservation is undone in the same transaction. `app.settle_ai()` turns the reservation into the real cost exactly once. A cap that is reached is the code `ai_budget_exhausted` and Tier 4, not an error.
7. **Storage** (migration `0007_ai.sql`): `ai_calls` is append-only (UPDATE and DELETE refused, even for the owner) and holds tier, provider, model, prompt version and hash, input hash, redaction count, tokens, cost, latency, outcome, a code and a `synthetic` flag. **No document text, no prompt, no raw answer**; only the validated result of an accepted call, so a retry can reuse it. The budget tables and reservations have RLS enabled and forced and no policy for the runtime roles: only the two `SECURITY DEFINER` functions reach them, and only with a held job lease. `extractions.tier` learns `ai_small` and `ai_large`.
8. **No transaction is held during a model call.** The worker opens short transactions around it (`find`, `reserve`, `record + settle`). **The validated answer is stored before it is used**: a crash between the call and its use costs nothing the second time, because the retry finds the stored answer by (input hash, model, prompt hash) and does not call the provider. A failed call is not an answer and is tried again. Tested with a real `SIGKILL` of a worker process between the call and its use.
9. **Logs** carry ids, tier, model, token counts, cost, latency, redaction count and an outcome code. Never document text, a prompt, an answer or a key. The API key is a non-enumerable property of the config, so a config logged by mistake does not print it.
10. **Review**: a value from a model shows "KI-gestützt erkannt · bitte prüfen" / "AI-assisted · please check" with its own badge, counts as "must be looked at" until the person has focused it, and a note says to look at the AI-assisted fields first. When AI is skipped the fields are simply empty (Tier 4).
11. **Eval** (`eval/`): 8 fixtures, 4 messy and 4 adversarial (visible instruction, hidden text, 0 % VAT claim, fake seller block), each run with rules only and through the tiers. The recorded model answers are **hand-written and labelled synthetic: they test the pipeline, not the model**, and include bad ones on purpose. Metrics: tier distribution, escalation rate, rejected-answer rate, injection pass rate (rules path and AI path), cost per invoice (synthetic usage). CI gates it against `eval/baseline-ai.json` and never lowers it. `eval:live` runs the same fixtures against the real provider; it needs a key, refuses to run when `CI` is set, writes a report marked `live` and gates nothing.

## Alternatives considered

- **Let the SDK retry** (`maxRetries` > 0): rejected. We need the retry policy in one place with our own classification (a 400 must never be paid for twice) and testable without the SDK.
- **Hold a transaction (or advisory lock) around the call** to keep the budget consistent: rejected. A model call takes seconds; holding a connection that long starves the pool. Reserve and settle give the same guarantee in two short steps.
- **Flag hidden text instead of removing it**: rejected for the model path. A flag asks a person to catch something the model already read; removing it means the model never sees it.
- **A float conversion for prices**: rejected (AGENTS.md rule 6). Prices are decimal strings, the arithmetic is integer.
- **Let the model fix a rejected answer** (second call with the error): rejected for now. It spends more on the output of a model that already failed, and "reject as a whole" is the property the defence rests on.

## Consequences

- With no key (today) the product behaves as after Part 1, plus a code `ai_unavailable` on a document the rules could not finish. Nothing waits for a model.
- Every number about a model in this repository is synthetic until `eval:live` has run with a key. [Evidence](../evidence.md) says so on every row. Prices, the euro rate and the SDK behaviour are checked against documentation and the installed package, not against a bill.
- A prompt change needs a new version name (`extract-v2`), new recordings (`generate`) and a new `baseline-ai.json`; the gate refuses a report made with another prompt.
- Because a recorded key includes the redacted document, a change to the redaction or the text model changes the keys too. That is intended.

## Open questions

- **AnthropicProvider and the schema transformer are not yet verified against the live API. `eval:live` is the one command to run when a key exists.**
- **Live behaviour**: how often a real small model needs the escalation, what a call costs on real invoices, whether `output_config` and the schema transformer are accepted by the API as read from the documentation. All unmeasured.
- **Region and transfer basis** for Anthropic: [data protection](../data-protection.md) still lists it as to be verified.
- **OCR** for scans stays Tier 4 (ADR-0014).
- **Prompt caching**: the fixed prompt comes first so it can be cached, and the cost code counts cache reads and writes, but whether it is long enough to be cached is unmeasured.
