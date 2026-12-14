# @durchschlag/core

Pure domain logic: money as integer cents, VAT and rounding, the invoice state machine and the shared contracts. It must stay testable in milliseconds and reusable anywhere.

**Must NOT contain:** any I/O (database, network, filesystem, clock, randomness), framework imports, or runtime dependencies. The package has zero runtime dependencies; a deliberate exception needs an ADR first.
