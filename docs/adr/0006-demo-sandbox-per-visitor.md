# ADR-0006: One sandbox tenant per demo visitor

- Status: accepted
- Date: 2026-12-13

## Context
Visitors must try every feature without signing up or entering real data, without seeing each other's work, and at almost no cost.

## Options
1. One shared demo account for everyone.
2. A separate demo deployment with simplified code.
3. An anonymous session that creates its own short-lived tenant, seeded with fictitious data, on the production code path.

## Decision
Option 3. The sandbox uses the same RLS, state machine and pipeline as real tenants, with a 24 h TTL, demo watermark and AI caps.

## Consequences
- The demo proves the real system, including tenant isolation.
- Visitors cannot disturb each other.
- Needs a reliable cleanup job and seed scripts; demo limits must be configuration, not separate code paths.
