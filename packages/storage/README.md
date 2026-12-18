# @durchschlag/storage

The one place that knows where files live (ADR-0013, ADR-0017): storage keys and the write-once local store, nothing else.

- Keys are `<tenant id>/<sha256>` (an upload), `<tenant id>/<sha256>.pdf` (its PDF rendition) and `<tenant id>/artifacts/<sha256>.xml|.pdf` (the final XML and PDF of a finalized invoice). Content addressed: the same bytes are the same file.
- Write-once: an existing key is kept; a finished file is never replaced and a reader never sees a half-written one (temp file, then hard link).
- A key is checked against a strict pattern before it becomes a path; nothing from a request is ever a path.

**Must NOT contain:** signing of URLs (the web app holds the secret), database access, anything that decides who may read a file.
