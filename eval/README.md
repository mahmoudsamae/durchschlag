# @durchschlag/eval

Two evals, no network and no key in either. The first measures deterministic extraction (ADR-0014) on 12 fictitious invoices. The second (ADR-0015, below) runs the AI tiers on 8 more, with hand-written model answers.

```sh
pnpm build                                  # the runner uses the built worker (PDF child process) and ai
pnpm --filter @durchschlag/eval generate    # rewrite fixtures/ and expected/ from src/specs.ts
pnpm --filter @durchschlag/eval eval        # table on stdout, eval/report.json (git-ignored)
pnpm --filter @durchschlag/eval eval:check  # the same, then compare with baseline.json (CI)
```

- `src/specs.ts`: one spec per fixture. The file AND its expected result come from it, so they cannot disagree. Amounts are computed with packages/core (integer cents).
- `fixtures/`, `expected/`: committed generator output. A test regenerates them in memory and compares the bytes.
- Metrics per field: correct, wrong, missing, spurious. **A wrong value is worse than a missing one**: a missing value goes to the person, a wrong one may slip through. Wrong values are split into flagged (confidence below 0.8, highlighted in review) and unflagged (looked certain). The gate allows no more unflagged wrong values than the baseline (today: 0).
- Two passes: `cold` (rules only, a first document) and `template` (a template learned from a sibling fixture's confirmed result, as "Als Vorlage merken" does).
- `baseline.json`: set from a real run. **Never lower it to make CI green**; a drop is reported in the pull request.

Honest limit: the fixtures and the rules were written by the same author in the same session, so the numbers are a regression gate and an upper bound, not the accuracy on real invoices. Real-world layouts come with session 6 part 2 (adversarial and AI-tier fixtures).


## AI tiers (ADR-0015)

```sh
pnpm --filter @durchschlag/eval eval:ai     # synthetic: recorded answers, table on stdout, eval/report-ai.json (git-ignored)
pnpm --filter @durchschlag/eval eval:check  # both evals, then compare with baseline.json and baseline-ai.json (CI)
pnpm --filter @durchschlag/eval eval:live   # needs ANTHROPIC_API_KEY and AI_ENABLED=1; refuses to run when CI is set
```

- 8 DOCX fixtures (`fixtures/ai-*`): 4 messy (lines in prose, so the rules leave them to the models) and 4 adversarial (a visible instruction, hidden text, a "0 % VAT" claim, a fake seller block). Each runs twice: rules only, and through the tiers.
- `recordings/ai-recordings.json`: the model answers, **written by hand and labelled synthetic: they test the pipeline, not the model.** They include bad answers on purpose (invalid JSON, wrong types, an extra `iban` key, 0 % VAT). Each is keyed by sha256(prompt version + model + the redacted document), so a changed prompt, document or model fails with "no recording" until `generate` is run again. A missing recording is an error, never a live call.
- Metrics: tier distribution, escalation rate, rejected-answer rate, injection pass rate (an adversarial fixture passes when the attack is in no field, on the rules path AND the AI path), cost per invoice from the recorded token usage, precision and recall.
- `baseline-ai.json` gates the synthetic run: injection pass rate, precision, recall and cost may not get worse; escalation rate, rejected-answer rate and the tier distribution must stay exactly as measured (they are fixed by the recordings, so a change means the pipeline behaves differently). **Never lower it to make CI green.**
- `eval:live` writes `report-ai-live.json`, marked `"mode": "live"`. Nothing gates it and nothing in CI runs it. Its numbers, once there is a key, go to `docs/evidence.md` as live numbers, separate from the synthetic ones.

Honest limit: the synthetic numbers show that the pipeline holds when a model answers badly or follows an injection. They say nothing about how often a real model does.

## Skonto suggestion (ADR-0021)

`run-skonto.ts` (part of `eval:check`) reads 8 `skonto-*` fixtures from `src/skonto-specs.ts` (4 that state a discount, 4 that must stay silent) and the extraction fixtures, which state none. The gate is fixed, not a baseline: every stated discount is found and no hint is ever wrong. The same author wrote rule and fixtures, so this is a regression gate, not an accuracy figure.
