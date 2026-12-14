# ADR-0001: AI extracts, code decides

- Status: accepted
- Date: 2026-12-13

## Context
An LLM can read messy invoices, but it is non-deterministic, can be manipulated by text inside the document, and can make arithmetic mistakes. Invoices are legal documents and must be exact.

## Options
1. Let the model generate the full XML.
2. Let the model extract fields; code builds and checks everything else.

## Decision
Option 2. The model returns schema-validated data only. Code does math, numbering and XML. Payment-relevant fields (IBAN, seller identity) come only from master data. The KoSIT validator is the release gate.

## Consequences
- Outputs are testable with golden files; model changes cannot break XML structure.
- Prompt injection cannot redirect payments.
- More code to write (XML builder, checks), which is accepted.
