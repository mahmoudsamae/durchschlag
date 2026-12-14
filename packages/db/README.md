# @durchschlag/db

SQL migrations, Row Level Security policies and generated database types. The database enforces tenant isolation and immutability of finalized invoices.

**Must NOT contain:** business rules that belong in `packages/core`, the service-role key or any other secret, or a table without an RLS policy.
