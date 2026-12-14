# @durchschlag/einvoice

Typed invoice to EN 16931 / XRechnung CII XML, with golden-file tests. It is the single place where our own types meet the XML library.

**Must NOT contain:** arithmetic on money outside `packages/core`, a `CustomizationID` copied from input (it is always set from the target format, see spike 01), AI calls, database access, or any step that weakens or skips a validator.
