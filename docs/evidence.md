# Evidence

Measured results only. Each entry: date, what was measured, how, result.

| Date | Metric | Method | Result |
|------|--------|--------|--------|
| 2026-12-14 | KoSIT acceptance, EN 16931 CII from `@e-invoice-eu/core` 3.4.4 | Spike 01, KoSIT 1.6.3 daemon + XRechnung config v2026-08-31, 5 runs | Accepted (HTTP 200), scenario "EN16931 (CII)", 0 findings, 5/5 |
| 2026-12-14 | KoSIT acceptance, XRechnung CII from `@e-invoice-eu/core` 3.4.4 | Spike 01, same daemon, 5 runs | Accepted (HTTP 200), scenario "EN16931 XRechnung (CII)", 0 findings, 5/5 |
| 2026-12-14 | Library CustomizationID handling | Spike 01, `XRECHNUNG-CII` with input CustomizationID `urn:cen.eu:en16931:2017` | Output kept the input ID; KoSIT applied only the EN16931 (CII) scenario and accepted it (XRechnung rules skipped) |
| 2026-12-14 | PDF/A-3b from Gotenberg 9.13.1 (Chromium + `remediate` stage) | Spike 01, veraPDF 1.30.4 inside Mustang 2.27.0 | Compliant, 146 rules passed / 0 failed; remediation residual 0 |
| 2026-12-14 | Hybrid PDF from Mustang 2.27.0 `combine --format fx --profile E` | Spike 01, Mustang validate, 5 runs | Valid 5/5; PDF/A-3u compliant (148/0); XML 254 rules fired / 0 failed; `factur-x.xml` |
| 2026-12-14 | Mustang `combine --format zf --version 2` attachment layout | Spike 01, XMP inspection of output | Legacy ZUGFeRD 2.0 layout: `zugferd-invoice.xml`, `zf:Version=2p0` |
| 2026-12-14 | Hybrid PDF from library `Factur-X-EN16931` | Spike 01, Mustang validate, 1 run | Valid; PDF/A-3b compliant; `factur-x.xml` |
| 2026-12-14 | Hybrid PDF from Gotenberg `remediate` profile `Factur-X` | Spike 01, Mustang validate, 1 run | Valid; PDF/A-3b compliant; residual 0; `factur-x.xml` |
| 2026-12-14 | Negative test: grand total +1.00 € (BT-112, BT-115) | Spike 01, KoSIT daemon (both XMLs) + Mustang validate | Rejected by all: KoSIT HTTP 406 `BR-CO-15` (both); Mustang `invalid` `BR-CO-15` + arithmetic warning; library generated it without error |
| 2026-12-14 | XML generation time (`@e-invoice-eu/core`) | Spike 01, 5 runs, Node 24, amd64 laptop | EN 16931: median 156 ms, max 232 ms; XRechnung: median 161 ms, max 167 ms |
| 2026-12-14 | Gotenberg HTML → PDF/A-3b time | Spike 01, 5 runs | Median 343 ms, max 9 281 ms (one outlier; others 272–436 ms) |
| 2026-12-14 | Mustang `combine` time (new JVM via `docker compose exec`) | Spike 01, 5 runs | Median 1 496 ms, max 2 072 ms |
| 2026-12-14 | Mustang validate time (new JVM via `docker compose exec`) | Spike 01, 5 runs | Median 4 184 ms, max 4 706 ms |
| 2026-12-14 | KoSIT validation time, daemon | Spike 01, 5 runs per XML over HTTP | EN 16931: median 57 ms, max 483 ms; XRechnung: median 56 ms, max 156 ms |
| 2026-12-14 | KoSIT validation time, one-shot CLI | Spike 01, 1 run, new JVM via `docker compose exec` | 8 809 ms (exec overhead baseline 496–538 ms) → about 145× the daemon median |
| 2026-12-14 | arm64 image availability | `docker manifest inspect` | `gotenberg/gotenberg:9.13.1`: yes; `eclipse-temurin:21.0.13_9-jre-noble`: yes |
| 2026-12-14 | WSL2 localhost forwarding | `curl` from Windows to containers started via `wsl docker compose` | Works on 127.0.0.1 (ports 3000, 8081) |
| 2026-12-14 | Clean-checkout reproducibility | Fresh clone, `docker compose build --no-cache`, README's 3 commands | `npm run spike` exit code 0 |
