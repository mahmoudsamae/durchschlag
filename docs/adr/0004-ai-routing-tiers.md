# ADR-0004: Tiered AI routing

- Status: accepted
- Date: 2026-12-13

## Context
Most invoices from a returning user share the same template. Calling a model every time wastes money and adds latency.

## Decision
Route each document through: cache → known template → small model → larger model → manual. Stop at the first tier whose result passes all deterministic checks.

## Consequences
- AI cost per invoice falls as templates are learned; this is measured, not assumed.
- Need a robust template fingerprint and a confirmation step before a template is saved.

Tiers 2 and 3 are built in [ADR-0015](0015-ai-tiers.md): provider interface, routing by failed checks, budgets, injection defence and the eval.
