# TASK-09: SEO + GEO audit agent with a scored PDF report

Audits a local-business website and writes a branded, scored PDF plus JSON. It scores five areas at 20% each:

| Category | What it checks |
|---|---|
| Titles & on-page | title length, meta description, single H1, canonical, noindex, lang, viewport, Open Graph, image alt |
| Structured data | JSON-LD present and valid, specific LocalBusiness subtype, NAP in schema, hours, geo, sameAs, rating markup |
| Speed & technical | TTFB, HTML weight, compression, render-blocking JS, stylesheet count, lazy images, HTTPS, plus Lighthouse mobile score if `--psi` |
| Local listings | click-to-call, phone matches schema, map/directions, Google Business Profile linked, directory listings referenced |
| AI-search readiness | robots.txt rules for GPTBot / OAI-SearchBot / ChatGPT-User / ClaudeBot / Claude-SearchBot / PerplexityBot / Google-Extended / Applebot-Extended, llms.txt, sitemap, Q&A content, content depth, entity clarity |

Each check scores pass 1, warn 0.5, fail 0, or N/A (excluded), weighted by importance. Grades: A ≥ 90, B ≥ 80, C ≥ 65, D ≥ 50, F otherwise. The report leads with the top fixes ranked by points lost.

## $0
- Node 22, zero dependencies. The PDF writer is built in (`src/pdf.mjs`).
- It makes plain HTTP GETs to the audited site only: page, `/robots.txt`, `/llms.txt`, `/sitemap.xml`. Redirects are followed by hand and only within the approved host (the host you passed, or its `www.`/apex twin). A redirect anywhere else stops the audit and nothing off-host is requested.
- `--psi` adds Google PageSpeed Insights, which is keyless at low volume. Any failure is noted in the report and never blocks it.
- No LLM calls and no paid SEO APIs. The executive summary is rule-based.

## Run

```bash
cd money-plays/task-09-seo-geo-audit
npm test                 # 10 tests: robots parser, extraction, end-to-end fixtures + PDF validity, queue + cursor + teasers,
                         # approved-host redirects, error pages unscored, distinct evidence folders
npm run demo             # offline: audits fixtures/good and fixtures/poor -> ./logs/task-09-build/demo-*/report.pdf
# On the mini, into the agreed logs folder:
node audit.mjs --url https://prospect-site.com --business "Prospect Name" \
  --out ~/.openclaw/workspace/money-plays/logs/task-09-build --psi
node audit.mjs --urls prospects.txt --out ~/.openclaw/workspace/money-plays/logs/task-09-build   # batch

# Nightly queue (OpenClaw, 00:00 CT): next 5 unaudited sites from the queue file (plain list or markdown),
# full reports to task-09-reports/, and a 3-issue teaser per site in task-09-teasers-<date>.md. Drafts only: nothing is sent.
node audit.mjs --urls ~/.openclaw/workspace/money-plays/task-09-queue.md --limit 5 \
  --cursor ~/.openclaw/workspace/money-plays/logs/task-09-reports/.cursor --teasers \
  --out ~/.openclaw/workspace/money-plays/logs/task-09-reports
```

If Node's `fetch` fails with `ENOTFOUND` behind a proxy or sandbox, set `NODE_USE_ENV_PROXY=1` (Node 24+) so it honours `HTTPS_PROXY`. No code change needed.

Output per audit: `<out>/<evidence_id>/report.pdf` and `report.json`, where `evidence_id` is `<host>-<UTC timestamp>-<8-char hash>`. A re-audit of the same site never overwrites an earlier one. Each run appends one line to `<out>/run.log`.

## Failures are not scores
- Any non-2xx final response (404, 500, 503...) is a failed audit: no score, no PDF, no teaser, and the queue cursor does not advance, so the URL is tried again next run. `run.log` records `ERROR ... retriable=true|false` (5xx, 429 and network errors are retriable; other 4xx need a human to check the URL).
- An off-host redirect or more than 5 redirects is also a failed audit (`retriable=false`).

## Limits (also printed in every PDF)
- **Local listings** are judged from on-site signals only. Listing accuracy on Google, Apple, Bing, and Yelp isn't verified.
- **AI-search readiness ≠ AI visibility.** It measures whether AI engines can crawl, parse, and quote the site, not how often the business is cited today. Measuring real citations needs LLM or AI-search queries. That's a possible v2 on OpenClaw's free-tier cascade, and it's out of scope at $0 here.
- **Speed** is one-request server timing, unless PSI responds.
- The HTML parsing is regex-based. It's fine for head tags and JSON-LD, but it doesn't execute JavaScript, so client-rendered sites may under-score. The report then flags content depth.

## Verification status
- Unit and end-to-end tests pass on local fixtures (good 91/A, poor 28/F).
- **Not yet run against a live site.** The build container's network policy blocked outbound fetches (proxy 403). The first live run should happen on the mini.
- `openclaw-tasks.md` specs haven't been checked against this build.
