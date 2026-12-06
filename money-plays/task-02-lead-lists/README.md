# TASK-02: lead list builder

One city and one business type per run. Finds businesses in OpenStreetMap, checks each homepage once for online booking, scores how "struggling" each looks, and writes a ranked CSV that TASK-03's `map-prospects.mjs` (antfarm PR #4) reads directly.

```bash
node lead-list.mjs --city "Chicago" --region IL --type dentist
# -> ~/workspace/money-plays/logs/task-02-lists/chicago-dentist-YYYY-MM-DD.csv (+ .receipt.json)
node ../task-03-prospect-site/map-prospects.mjs ~/workspace/money-plays/logs/task-02-lists/chicago-dentist-*.csv
```

Types: `dentist`, `med-spa`, `hvac`, `plumber`, `salon`, `restaurant`, or `--osm-tag key=value`. Other flags: `--out DIR`, `--no-site-check`, `--limit N`.

On the Mac mini's Remote Control sandbox, prefix with `NODE_USE_ENV_PROXY=1` so Node's fetch uses the proxy.

## Cost and data rules
- $0. No LLM calls and no paid APIs. One Nominatim lookup for the city boundary, one Overpass query, and one GET per business homepage at most 4 at a time. All of them use a generic User-Agent.
- Business data is © OpenStreetMap contributors (ODbL). The attribution is written into every receipt.
- Nothing is sent or posted. The output is a local CSV only.

## Score (distress_score = task pack TASK-02 step 3, higher means more struggling)
| Signal | Points | Status |
|---|---|---|
| No website in OSM, or the website's domain no longer resolves | 3 | live |
| No online booking found on the homepage (or no website) | 2 | live |
| Rating below 3.5 stars | 2 | **blank, pending a review data source** |
| No review in 90 days | 1 | **blank, pending a review data source** |

`rating`, `review_count` and `last_review_date` stay empty because OSM has no review data and no review source has been approved, so scores top out at 5 today. Ties are ranked with pitchable rows first (phone plus street address). `score_reasons` explains each row.

### Homepage checks
- **Approved destinations only.** The URL must be public http(s). Loopback, private, link-local, CGNAT and metadata addresses are refused, and so are `.local`, `.internal` and `.lan` names and any name that resolves to one of those addresses. Redirects are followed by hand, at most 5 hops, and every hop is checked against the same rule.
- **robots.txt is read first.** A site that disallows `/` for `*` is skipped.
- **Budget.** `--max-site-checks N` (default 300) is separate from `--limit`. The most pitchable sites, those with a phone and a street address, are checked first. Sites over the budget read `unchecked (over site-check budget N)`.
- **Failures are never guessed.** HTTP errors (often bot walls), network failures, robots skips, blocked destinations and over-budget sites all score 0 and are labelled. A dead domain (DNS ENOTFOUND) counts as no website.
- **Receipt `siteChecks`** counts every outcome separately: attempted, ok, robotsSkipped, networkFailed, httpError, deadDomain, destinationBlocked, overBudget and off. The network-block WARNING compares network failures against fetch attempts, not against final rows, and robots skips are not counted as failures.
- **Receipt `signals`** marks rating, review count and last review date as "not observed".

Each run appends its count and top 10 to `logs/task-02.log` (pack step 5). The default `--limit` is 500, the pack's cap.

Known limits: OSM coverage of small businesses is incomplete, and a missing `website` tag can mean the website was never added to OSM, not that the business has none. Check the top rows by hand before outreach. Booking detection is a keyword and widget fingerprint check on the homepage only.

## Test
`node test-lead-list.mjs` runs offline, with fetch and DNS both mocked. It has **12 checks** that always run:
1. URL normalisation
2. Overpass query shape
3. OSM element to row
4. Dedupe
5. Pack score scale
6. robots.txt parsing
7. Site check outcomes
8. Approved destinations and redirect blocking
9. CSV quoting
10. End-to-end run: CSV, receipt with `siteChecks` and `signals`, and task-02.log
11. Network-block warning
12. Site-check budget

The optional **13th check** is the contract with TASK-03's `map-prospects.mjs`. It runs only when `../task-03-prospect-site/map-prospects.mjs` is present, for example copied from antfarm#4.
