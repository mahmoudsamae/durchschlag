# Spike 01: e-invoice pipeline end to end

Date: 2026-12-14 · Branch: `spike/01-einvoice-pipeline` · Code: [`spikes/01-einvoice-pipeline/`](../../spikes/01-einvoice-pipeline/) · Raw results: [`samples/results.json`](../../spikes/01-einvoice-pipeline/samples/results.json)

Fictitious data only. Every number below comes from one run of `npm run spike` in a **fresh clone** of the branch (clean checkout, image built with `--no-cache`), on a Windows 11 laptop (amd64) with Docker Engine 29.9.2 in WSL2.

## Summary

**Overall: GO.**
The full chain works: typed invoice in integer cents → EN 16931 CII and XRechnung CII (`@e-invoice-eu/core`) → HTML → PDF/A-3b (Gotenberg) → Factur-X/ZUGFeRD PDF (Mustang `combine`). KoSIT accepted both XMLs, and Mustang accepted the hybrid PDF in all 5 runs.
An invoice with a deliberately wrong grand total was rejected by all three validations, each citing **BR-CO-15**.
Two pitfalls found: the library copies `CustomizationID` from its input instead of setting it from the requested format, and Mustang `--format zf` writes the legacy ZUGFeRD 2.0 layout. Both are worked around in the spike.
Open decision: Gotenberg 9's own `remediate` Factur-X stage also produced a Mustang-valid hybrid in a single HTTP call, so Mustang `combine` may not be needed (see decisions).

## Versions

| Component | Exact version | License | Source | arm64 |
|---|---|---|---|---|
| `@e-invoice-eu/core` | 3.4.4 | WTFPL (npm metadata; GitHub API reports `NOASSERTION`) | https://www.npmjs.com/package/@e-invoice-eu/core · https://github.com/gflohr/e-invoice-eu | n/a (pure JS) |
| Gotenberg | `gotenberg/gotenberg:9.13.1` (full image: Chromium + LibreOffice) | MIT | https://github.com/gotenberg/gotenberg/releases · https://hub.docker.com/r/gotenberg/gotenberg | **yes** (manifest has amd64, arm64, arm, 386, ppc64le) |
| JRE base image | `eclipse-temurin:21.0.13_9-jre-noble` | GPL-2.0 with Classpath Exception (JDK); image scripts Apache-2.0 | https://hub.docker.com/_/eclipse-temurin | **yes** (amd64, arm64, ppc64le, riscv64, s390x) |
| KoSIT validator | 1.6.3 standalone jar, SHA-256 `799e64be…a7c9` | Apache-2.0 | https://github.com/itplr-kosit/validator/releases/tag/v1.6.3 | n/a (JVM) |
| XRechnung validator configuration | v2026-08-31 (XRechnung 3.0.2), SHA-256 `2530cd10…21a8` | Apache-2.0 | https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/tag/v2026-08-31 | n/a |
| Mustang CLI | 2.27.0, SHA-256 `731ec37f…bb70` (bundles veraPDF 1.30.4) | Apache-2.0 | https://github.com/ZUGFeRD/mustangproject/releases/tag/core-2.27.0 | n/a (JVM) |
| tsx | 4.23.16 | MIT | https://www.npmjs.com/package/tsx | n/a |
| TypeScript | 7.0.2 | Apache-2.0 | https://www.npmjs.com/package/typescript | n/a |
| Node.js (host) | 24.11.0 | MIT | already installed | n/a |

Full SHA-256 hashes are in `spikes/01-einvoice-pipeline/java-tools/Dockerfile` and are checked at build time.
Deviation from the prompt: the prompt said "Gotenberg 8"; the current stable is 9.13.1 (released 2026-12-13) and was chosen with approval. The latest 8.x is 8.40.0.

Library format identifiers used, from `FormatFactoryService.listFormatServices()`:

| Purpose | Format id | CustomizationID / GuidelineID |
|---|---|---|
| EN 16931 CII | `CII` | `urn:cen.eu:en16931:2017` |
| XRechnung CII | `XRECHNUNG-CII` | `urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0` |
| Library's own hybrid PDF (comparison) | `Factur-X-EN16931` | `urn:cen.eu:en16931:2017` |

## Results per step (observed)

The fixture: Bäckerei Muster GmbH → Café Beispiel GmbH, 3 lines (2 × 7 %, 1 × 19 %), a 5.00 € document-level discount on 7 %. Computed totals: net lines 235.00, net 230.00, VAT 10.15 + 16.15 = 26.30, payable **256.30 €**.

| Step | Result | Details |
|---|---|---|
| a. XML generation | PASS | Both formats generated in all runs. Pitfall: see risk R1. |
| b. HTML → Gotenberg → PDF/A-3b | PASS | Chromium route + `stages=[{"op":"remediate","profile":"PDF/A-3b"}]` (Gotenberg 9 dropped Chromium's own `pdfa` field). Response headers: `Gotenberg-Remediation-Residual: 0`, `Rolled-Back: 0`. veraPDF (inside Mustang): "PDF/A-3b validation profile", compliant, 146 rules passed, 0 failed. XMP `pdfaid:part=3`, `conformance=B`. |
| c. Mustang `combine` | PASS | `--format fx --version 2 --profile E`. Output XMP: `fx:DocumentFileName=factur-x.xml`, `fx:ConformanceLevel=EN 16931`, `fx:Version=1.0`, `pdfaid:conformance=U`. |
| d1. KoSIT daemon, EN 16931 XML | PASS | HTTP 200, scenario "EN16931 (CII)", 0 findings (no errors, no warnings). |
| d2. KoSIT daemon, XRechnung XML | PASS | HTTP 200, scenario "EN16931 XRechnung (CII)", 0 findings. |
| d3. Mustang validate, final PDF | PASS | Overall `valid`; PDF part: veraPDF "PDF/A-3u validation profile" compliant (148 rules, 0 failed); XML part: 254 rules fired, 0 failed. |
| f0. Bare Gotenberg PDF in Mustang | as expected | veraPDF compliant (PDF/A-3b); Mustang's PDF status is `invalid` only because the Factur-X XMP fields are missing on a PDF that has no embedded XML (error types 11–21). |
| f1. Library `Factur-X-EN16931` (fed with the Gotenberg PDF/A-3b) | PASS | Mustang `valid`, veraPDF PDF/A-3b compliant, `factur-x.xml`, `fx:ConformanceLevel=EN 16931`. |
| f2. Gotenberg `remediate` `profile: "Factur-X"` (HTML + XML in one call) | PASS | Residual 0; Mustang `valid`, veraPDF PDF/A-3b compliant, `factur-x.xml`, `fx:ConformanceLevel=EN 16931`. |

KoSIT daemon interface (from `docs/daemon.md` in validator v1.6.3, confirmed in use): started with `-s scenarios.xml -r <config dir> -D -H 0.0.0.0 -P 8081`; default port 8080 on localhost; `POST` raw XML to any path (the last path segment names the input), no multipart; **200 = acceptable, 406 = not acceptable**, 422 = configuration error. No built-in authorization.

## Negative test (observed)

The same fixture, with BT-112 (total incl. VAT) and BT-115 (amount due) both raised by 1.00 € to 257.30 €. Everything else, including VAT, was correct. The library generated the XML **without any error** (it does not check arithmetic), so the validators are the only safety net.

| Validator | Verdict | Rule codes |
|---|---|---|
| KoSIT daemon, EN 16931 XML | REJECTED (HTTP 406) | `BR-CO-15` (error) |
| KoSIT daemon, XRechnung XML | REJECTED (HTTP 406) | `BR-CO-15` (error) |
| Mustang, ZUGFeRD PDF | `invalid` (exit code 255) | `BR-CO-15` twice (ZF_260 Factur-X schematron and EN16931-CII schematron), plus arithmetic warning type 10: "Payable total in XML is 257.30, but calculated total is 256.30" |

BR-CO-15: "Invoice total amount with VAT (BT-112) = Invoice total amount without VAT (BT-109) + Invoice total VAT amount (BT-110)". BR-CO-16 (amount due) did not fire because BT-115 was changed consistently with BT-112.

## Timings (observed)

5 runs, sequential, warm services, in ms. Mustang steps run through `docker compose exec`, so each includes a fresh JVM plus about 0.5 s of exec overhead (baseline `exec true`: 517 / 496 / 538 ms).

| Step | Median | Max |
|---|---|---|
| a1. Generate EN 16931 CII (library) | 156 | 232 |
| a2. Generate XRechnung CII (library) | 161 | 167 |
| b1. Render HTML | 0 | 0 |
| b2. Gotenberg HTML → PDF/A-3b | 343 | **9 281** (one outlier; other runs 272–436) |
| c. Mustang `combine` (new JVM) | 1 496 | 2 072 |
| d1. KoSIT daemon, EN 16931 XML | 57 | 483 |
| d2. KoSIT daemon, XRechnung XML | 56 | 156 |
| d3. Mustang validate PDF (new JVM) | 4 184 | 4 706 |
| f1. Library Factur-X hybrid (1 run) | 190 | – |
| f2. Gotenberg Factur-X remediate (1 run) | 530 | – |

KoSIT one-shot CLI vs daemon (same EN 16931 XML):

| Mode | Time |
|---|---|
| One-shot CLI (new JVM, loads the configuration) | 8 809 ms (about 8.3 s after subtracting exec overhead) |
| Daemon (HTTP) | 57 ms median, 483 ms max |

The daemon is about **145× faster** per validation (median). This confirms the architecture decision to run KoSIT as a long-lived daemon.

## Per-component decision

| Component | Decision | Reason |
|---|---|---|
| `@e-invoice-eu/core` (XML) | **KEEP** | Both XMLs pass KoSIT with 0 findings, its types caught real mapping errors at compile time, and generation takes about 160 ms. Conditions: set `CustomizationID` from the format registry (R1) and keep totals in our own cents code (R2). |
| Gotenberg 9.13.1 (PDF/A-3b) | **KEEP** | veraPDF-compliant PDF/A-3b with residual 0. Already planned for the server, and has an arm64 image. Watch the first-call latency (R5). |
| Mustang `combine` (embedding) | **NEEDS WORK** | Works and validates, but Gotenberg's `remediate` Factur-X stage gave a valid hybrid in a single HTTP call (530 ms vs 343 + 1 496 ms) and keeps PDF/A-3b. Re-decide with more fixtures and an independent veraPDF check before production. If Mustang stays, use `--format fx`, not `zf` (R3). |
| Mustang (second validator) | **KEEP, NEEDS WORK for production** | It found the same BR-CO-15 plus an arithmetic check, and it also checks PDF/A and XMP. At 4.2 s per call with a fresh JVM, production needs a long-lived process (Mustang's library or server), as with KoSIT. |
| KoSIT validator 1.6.3 + XRechnung config v2026-08-31 (daemon) | **KEEP** | Official rules; correct scenario selection; 57 ms median in daemon mode. Must stay on the internal network (no auth). |
| `eclipse-temurin:21.0.13_9-jre-noble` | **KEEP** | Runs both jars and has an arm64 variant. |

## Risks and open questions

Observed:
- **R1, library `CustomizationID` pass-through.** In 3.4.4 the library copies `cbc:CustomizationID` from the input to the output GuidelineID; the `format` argument does not override it. With a constant `urn:cen.eu:en16931:2017`, the "XRECHNUNG-CII" output was validated by KoSIT only against the plain EN16931 (CII) scenario, and **accepted**. That is a silent downgrade: the XRechnung rules never ran. Workaround in the spike: take the ID from `FormatFactoryService`. Product action: a test that asserts the GuidelineID for every generated format.
- **R2, no arithmetic check in the library.** A wrong grand total was serialized without complaint. Totals must come from our own calculation, and validation stays a release condition.
- **R3, Mustang `--format zf --version 2`** wrote the legacy ZUGFeRD 2.0 layout (`zugferd-invoice.xml`, `zf:Version=2p0`). `--format fx` writes `factur-x.xml` with Factur-X 1.0 XMP, which is the layout of ZUGFeRD 2.1 and later.
- **R4, Mustang changes the PDF/A level.** It turns the PDF/A-3b input into PDF/A-3u output. veraPDF reports it compliant as 3u. The library and Gotenberg Factur-X variants keep 3b.
- **R5, Gotenberg latency outlier.** One of 5 PDF/A runs took 9.3 s; the others took 272–436 ms. Per-run order was not recorded, so it is not proven to be the first call.
- **R6, very fresh releases.** Gotenberg 9.13.1 was released one day before the spike and Mustang 2.27.0 four days before. Both worked here.

Assumed / not verified:
- PDF/A conformance was checked only by the veraPDF bundled in Mustang (1.30.4), not by a standalone veraPDF or a second tool.
- PDF/A-3u is assumed acceptable wherever PDF/A-3b is required, because 3u is the stricter level. This is not checked against a formal requirement.
- The hybrid outputs were not checked against the official ZUGFeRD/FeRD validator or a receiving system.
- Only one fixture was tested: category S, a single currency, no credit note, reverse charge, intra-EU supply, line-level allowances or rounding edge cases.
- Timings come from an amd64 laptop under WSL2, not from the ARM64 production server. The arm64 images exist but were not run.
- The e-invoice-eu license is WTFPL on npm, but GitHub's license API says `NOASSERTION`. Verify before the first public release; this ties into the AGPL `[VERIFY]` item in `tech-decisions.md`.
- The XRechnung output uses a free-text BuyerReference (no Leitweg-ID). That fits B2B; B2G was not tested.

## Exact commands used

```powershell
# Versions lookup
curl -s https://api.github.com/repos/<owner>/<repo>/releases?per_page=3
npm view @e-invoice-eu/core version
curl -s "https://hub.docker.com/v2/repositories/gotenberg/gotenberg/tags?page_size=100&name=8."
wsl docker manifest inspect gotenberg/gotenberg:9.13.1
wsl docker manifest inspect eclipse-temurin:21.0.13_9-jre-noble

# Mustang flags (from Git Bash: set MSYS_NO_PATHCONV=1, otherwise /opt/... is rewritten to a Windows path)
wsl docker compose run --rm --no-deps java-tools java -jar /opt/tools/mustang-cli.jar --help

# WSL localhost forwarding check (works: both answer from Windows on 127.0.0.1)
curl -s http://127.0.0.1:3000/health
curl -s -o NUL -w "%{http_code}" http://127.0.0.1:8081/

# Clean-checkout reproduction (the run reported above)
git clone --branch spike/01-einvoice-pipeline C:\dev\durchschlag <scratch>
cd <scratch>\spikes\01-einvoice-pipeline
wsl docker compose build --no-cache
npm ci
wsl docker compose up -d --build --wait
npm run spike          # exit code 0
```

Commands that the script runs:

```text
POST http://127.0.0.1:3000/forms/chromium/convert/html   files=index.html  stages=[{"op":"remediate","profile":"PDF/A-3b"}]
POST http://127.0.0.1:3000/forms/chromium/convert/html   files=index.html,invoice.xml  stages=[{"op":"remediate","profile":"Factur-X","xml":"invoice.xml","level":"EN 16931"}]
POST http://127.0.0.1:8081/<name>.xml                    Content-Type: application/xml, body = XML
wsl docker compose exec -T -w /work java-tools java -jar /opt/tools/mustang-cli.jar --action combine --source <pdf> --source-xml <xml> --out <pdf> --format fx --version 2 --profile E --no-additional-attachments
wsl docker compose exec -T -w /work java-tools java -jar /opt/tools/mustang-cli.jar --action validate --no-notices --source <pdf>
wsl docker compose exec -T -w /work java-tools java -jar /opt/tools/validator.jar -s /opt/tools/xrechnung-config/scenarios.xml -r /opt/tools/xrechnung-config -o <dir> <xml>
```
