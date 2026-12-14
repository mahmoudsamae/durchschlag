# services/java-tools

Placeholder. Prompt 06 builds this service (KoSIT validator daemon and Mustang in one image, behind a small HTTP wrapper) from the Dockerfile of spike 01: `spikes/01-einvoice-pipeline/java-tools/Dockerfile`.

Findings that carry over (see [spike report](../../docs/spikes/01-einvoice-pipeline.md)): artifacts pinned by exact URL and SHA-256, KoSIT in daemon mode (`-D`), Mustang needs a long-lived process instead of a new JVM per call, and the daemon has no authentication, so it is reachable on the internal network only and never published.

**Must NOT contain:** application logic, published ports, or unpinned downloads.
