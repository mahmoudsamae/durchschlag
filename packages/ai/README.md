# @durchschlag/ai

Extraction tiers, later versioned prompts, output schemas and budgets. AI extracts, code decides (ADR-0001).

Since session 6 part 1 (ADR-0014): the deterministic tiers, pure functions over the text model of packages/core.

- `extractDeterministic(model, template?)`: Tier 1a rules (`src/rules/`) and, with a template, Tier 1b. Returns an `ExtractionResult` (validated with the strict core schema) and its provenance: source and confidence reasons per field, printed totals, fingerprint.
- `fingerprintOf(model)`, `learnTemplate(model, confirmed, locale)`, `TemplateMappingSchema`: layout hash and locators learned from a confirmed review. Locators are labels and header names, never values.
- Confidence rules: `src/rules/confidence.ts` (table in ADR-0014). Money in the cross-check is packages/core's (integer cents); this package does no arithmetic of its own.

**Must NOT contain:** XML generation, money arithmetic outside core functions, IBAN or tax-ID invention, seller or payment fields, UI text generated at runtime, I/O, or LLM output used without schema validation. Prompts will live in `prompts/<name>/v<N>.md`; secrets never appear here.
