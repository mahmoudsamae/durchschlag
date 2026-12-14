# Search visibility (Google and AI answers)

Goal: real people searching for concrete e-invoice problems find Durchschlag, and AI assistants (Google AI Overviews, ChatGPT search) can cite it.

## What the platforms say

- **Google:** "AEO" and "GEO" are the same work as SEO. AI features are built on the core ranking and quality systems. A page must be indexed and eligible for a snippet. No special AI file or markup is required. Creating many page variations to manipulate AI answers violates the scaled-content-abuse spam policy. ([Google Search Central](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide))
- **ChatGPT search:** sites appear through **OAI-SearchBot**. Blocking it removes the site from ChatGPT search answers. **GPTBot** is only for model training and is controlled separately. ([OpenAI crawlers](https://developers.openai.com/api/docs/bots))

So there is no trick. There is good content, technically clean pages, and being mentioned elsewhere.

## Realistic positioning

Ranking for "E-Rechnung erstellen" against sevdesk, Lexware or DATEV is not realistic for a new domain. The plan targets **specific, high-intent questions** with little good content:

| Search intent | Our page |
|---------------|----------|
| "Word Rechnung in E-Rechnung umwandeln", "Excel Rechnung ZUGFeRD" | Landing page + demo |
| "BR-CO-10 Fehler", "XRechnung Validierung Fehler BR-DE-…" | **Fehlercode-Lexikon**: one page per validation rule, in plain German, with cause, example and fix |
| "Muss ich E-Rechnungen schreiben 2027?" | **Pflicht-Check**: 3 questions (turnover, Kleinunternehmer, B2B?) → answer with sources and date |
| "ZUGFeRD vs XRechnung Unterschied" | Short explainer with the X-ray visual |

The error-code lexicon is the strongest asset: people copy validator errors into Google, and few pages explain them in plain German. Each page must be genuinely useful (real example, real fix). Thin, auto-generated variations are exactly what Google calls spam.

## Technical foundation (Next.js)

- Server-rendered or static HTML for every public page; no content that exists only after client-side JavaScript.
- Metadata API: unique title and description per page; canonical URLs; `hreflang` for de/en.
- `sitemap.xml` and `robots.txt` generated from the routes. `robots.txt` allows Googlebot, Bingbot and OAI-SearchBot; GPTBot (training) is a separate decision.
- Structured data (JSON-LD): `SoftwareApplication` for the product, `Article` with author and `dateModified` for explainers, `BreadcrumbList`.
- Core Web Vitals budget: LCP < 2.5 s, CLS < 0.1, INP < 200 ms, checked in CI with Lighthouse.
- OG images per page (generated), so links shared on LinkedIn look right.
- The app area (sandbox, review screen) is `noindex`; only public content pages are indexed.

## Trust signals (finance and tax content)

- Author page (who built it, why), Impressum, clear "keine Steuerberatung" note.
- Every legal statement links its source and shows "Stand: <date>".
- Content reviewed when rules change (the BMF letters change yearly).

## Being mentioned elsewhere

AI answers and Google both rely on what others say about a site.

- The public GitHub repository with a strong README.
- A technical write-up (dev.to or LinkedIn article): "How I built an EN 16931 pipeline with AI that never touches the IBAN".
- Contributions back to the libraries used (issues, docs fixes) and a listing in relevant awesome lists.
- Link from the portfolio and the case study.

## Measurement

- Google Search Console and Bing Webmaster Tools from day one (Search Console also reports generative AI features).
- Server-side, cookie-free counts of visits by referrer, including AI assistants.
- Monthly entry in `docs/evidence.md`: indexed pages, impressions, top queries.

## Domain

A subdomain of the portfolio domain is free but builds less brand. An own domain (e.g. `durchschlag.app`) is better for brand and links but costs money. Owner decision.
