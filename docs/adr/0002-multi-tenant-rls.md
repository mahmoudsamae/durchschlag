# ADR-0002: One multi-tenant system with Row Level Security

- Status: accepted
- Date: 2026-12-13

## Context
Many small businesses, one developer. Each tenant's data must be strictly isolated.

## Options
1. One deployment per customer.
2. One deployment, shared database, isolation in application code.
3. One deployment, shared database, isolation enforced by Postgres RLS.

## Decision
Option 3. Every table has `tenant_id`; RLS policies deny by default.

## Consequences
- One codebase, one migration path, one backup.
- A bug in application code cannot leak another tenant's data.
- Requires cross-tenant negative tests in CI and care with the service-role key in workers.
