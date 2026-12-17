# @durchschlag/eval

Measures deterministic extraction (ADR-0014) on 12 fictitious invoices. No model is called.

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
