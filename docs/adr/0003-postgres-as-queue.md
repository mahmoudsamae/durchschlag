# ADR-0003: Postgres as the job queue

- Status: accepted
- Date: 2026-12-13

## Context
Conversion and validation take seconds and must not block HTTP requests. Load peaks at month end.

## Options
1. Process inside the request.
2. Redis-based queue (BullMQ).
3. Postgres queue with `FOR UPDATE SKIP LOCKED` (or pg-boss).

## Decision
Option 3. Jobs are rows with status, lease expiry and attempt count.

## Consequences
- No extra service to run or back up; jobs are in the same transaction as the invoice.
- Throughput is enough for thousands of jobs per hour; if not, migrate to a dedicated queue (revisit at measured limits).
