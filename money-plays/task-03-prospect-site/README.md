# TASK-03 Prospect-site template

Status (Dec 4, 2026): BUILT and VERIFIED. It is hosted locally on the 32GB Mac mini: one Docker nginx container serves every site at `127.0.0.1:8093/<slug>/`. Coolify was dropped. Public demo links go through Tailscale Funnel, which Nathan turns on only for real prospects.

## What it is
A static one-page site for a local business, made from a single JSON config. No framework, no npm packages, no API keys, no accounts. Cost: $0.

| Feature | How it works | Cost |
|---|---|---|
| Services | Cards from `services[]` | $0 |
| Booking | `mode: "embed"` puts the business's own Cal.com, Calendly or Square page in an iframe. `mode: "request"` shows a form that opens WhatsApp, text or email **on the visitor's own phone**. The site sends nothing. | $0 |
| Reviews | Cards plus a star rating from `reviews`. Paste real, permitted reviews only. | $0 |
| Map | OpenStreetMap embed (no key) and a Google Maps directions link | $0 |
| Click-to-call | `tel:` links in the hero, visit block and footer, plus a sticky call bar on phones | $0 |
| SEO/GEO | Static HTML, title and meta, canonical, schema.org LocalBusiness JSON-LD (hours, services, rating) and FAQPage JSON-LD, robots.txt, sitemap.xml, llms.txt | $0 |

## Demo mode (on by default)
With `demo.enabled: true`, the page shows a visible banner: "Demo preview prepared for X. This is not X's official website." It is also set to `noindex`, and its robots.txt disallows everything. Keep demo mode on for any preview built for a business that has not commissioned a site. Turn it off only after the business signs.

The builder also generates `llms.txt`, schema.org `sameAs` from `sameAs[]`, an optional `og:image` and an About section.

## Pipeline: TASK-02 to hosted demo sites
```bash
node map-prospects.mjs <task02-output.csv|json> && node build-all.mjs && node gate.mjs
```

### `map-prospects.mjs`
Turns TASK-02 rows into `prospects/<kebab-name>-<6hex>.json`, with demo mode on.
- **Selection:** by default it takes the top 5 by distress score among businesses with no website. Use `--limit N` to change the count and `--include-websites` to include businesses that have one.
- **No invented data:**
  - Gaps are listed in each config's `_todo`.
  - Reviews, hours and FAQ are left empty.
  - Rows missing a name, phone or address are skipped, with the reason printed.
- **Coordinates:** taken from the row's `lat`/`lng` when present. Otherwise the full address is geocoded with OpenStreetMap Nominatim.
  - Nominatim is free and needs no key. Lookups are limited to 1 per second, use a generic User-Agent, and are cached in `.geocache.json`.
  - `--no-geocode` turns geocoding off. Rows still without coordinates are skipped.
  - Each config records where its coordinates came from in `_geo` (`source` or `nominatim`).
- **Re-runs** never overwrite a business already mapped, matched by name and phone.
- **Test:** `node test-map-prospects.mjs` (22 checks).

### `build-all.mjs`
Builds each `prospects/<slug>.json` into `sites/<slug>/`.
- It fails loudly if any config is invalid and keeps the last good build of every other site.
- The root page lists nothing, so one prospect can't find another's preview.

### `gate.mjs`
Runs the TASK-09 `audit.mjs` (from `../task-09-seo-geo-audit/`, PR #2, read-only) on every site. It exits 1 if any **launch** score is under 85 (change the threshold with `--min`).
- **Launch score:** the site rebuilt with demo mode off and served at its own root. The HTTPS check is excluded because the local server has no HTTPS.
- **Preview score:** the live demo on :8093. It is reported but not gated, because it is capped near 80 by design (noindex, crawlers blocked, no HTTPS). Use `--gate preview` to gate on it anyway.
- Point `--audit` at another copy of `audit.mjs` if needed.

## Hosting
1. `cd hosting && docker compose up -d`. One read-only nginx container serves `sites/` at `http://127.0.0.1:8093/<slug>/` with noindex headers. New sites appear after the next `build-all`, with no restart.
2. To reach the sites beyond the mini, use Tailscale:
   - `tailscale serve --bg 8093` reaches only your own devices.
   - `tailscale funnel --bg 8093` makes the sites public and needs approval.
   - Funnel exposes every site on the port, so keep slugs unguessable and remove a site's folder once its pitch is done.
   - `tailscale serve reset` turns either one off.

`DEPLOY-COOLIFY.md` is kept for reference only.

## One site by hand
```bash
cd site
node build.mjs                  # validates business.json and writes dist/
node build.test.mjs             # 11 checks: demo mode, noindex, robots, llms.txt, JSON-LD, sameAs, call links, sections, live mode, validation
```
The build exits with an error that lists every bad field, such as phone format, colours or booking mode, so a broken page never ships.

## Verification
- `site/build.test.mjs`: 11/11 pass.
- `test-map-prospects.mjs`: 22/22 pass.
- `build-all.mjs`: 1/1 sites built.
- `gate.mjs` on the sample site: launch score 94 (A), PASS.
- Earlier, headless Chromium at 1280px and 390px: 0 JS errors, every section present, no sideways scroll, and the sticky call bar shown only on phones.
- On the mini, the nginx container ran on :8093 and served `/health` and `/<slug>/`, with the redirect from `/slug` to `/slug/` working.

## Sample data
Everything in `site/business.json` and `prospects/` is a fictional placeholder (555 phone number, example.com). The sample reviews are labelled as placeholders on purpose. Never publish them as real.
