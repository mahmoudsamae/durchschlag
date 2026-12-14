# Spike 01: e-invoice pipeline

Proves the chain: typed invoice (integer cents) → EN 16931 / XRechnung CII XML (`@e-invoice-eu/core`)
→ HTML → PDF/A-3b (Gotenberg) → Factur-X/ZUGFeRD PDF (Mustang `combine`) → validation (KoSIT daemon + Mustang).
Fictitious data only. Results and decisions: [`docs/spikes/01-einvoice-pipeline.md`](../../docs/spikes/01-einvoice-pipeline.md).

## Run (Windows + Docker Engine in WSL2, from this folder)

```powershell
npm ci
wsl docker compose up -d --build --wait
npm run spike
```

`npm run spike` runs the chain 5 times, a negative test (grand total off by 1.00 €), the comparison
variants and a one-shot KoSIT CLI run. It exits 0 only if every valid run passes all validators and the
broken invoice is rejected by all of them.

- Outputs: `out/` (git-ignored); summary in `out/results.json`, validator reports next to each artifact.
- Review copies of the final artifacts: `samples/`.
- Stop: `wsl docker compose down`.

## Layout

| Path | Purpose |
|------|---------|
| `src/fixture.ts` | The invoice as our own types (integer cents) and the totals calculation |
| `src/mapping.ts` | The single mapping function to the library's input format |
| `src/html.ts` | Minimal HTML rendering for the human-readable PDF |
| `src/run.ts` | Runs and times every step, writes `out/results.json` |
| `java-tools/Dockerfile` | Temurin JRE 21 + KoSIT validator + XRechnung config + Mustang CLI, all pinned and SHA-256-checked |
| `docker-compose.yml` | Gotenberg + java-tools, ports bound to 127.0.0.1 only |
