# TASK-03 Prospect-site template

Status: BUILT and VERIFIED in the cloud sandbox (Dec 3, 2026). NOT yet hosted on Coolify: that step needs the Mac mini.

## What it is
A static one-page site for a local business, made from a single `site/business.json` file. No framework, no npm packages, no API keys, no accounts. Cost: $0.

| Feature | How it works | Cost |
|---|---|---|
| Services | Cards from `services[]` | $0 |
| Booking | `mode: "embed"` puts the business's own Cal.com, Calendly or Square page in an iframe. `mode: "request"` shows a form that opens WhatsApp, text or email **on the visitor's own phone**. The site sends nothing. | $0 |
| Reviews | Cards plus a star rating from `reviews` (paste real, permitted reviews only) | $0 |
| Map | OpenStreetMap embed, no key; Google Maps directions link | $0 |
| Click-to-call | `tel:` links in hero, visit block, footer, plus a sticky call bar on phones | $0 |
| SEO/GEO | Static HTML, title and meta, canonical, schema.org LocalBusiness (with hours, services, rating) + FAQPage JSON-LD, robots.txt, sitemap.xml. Ready for the TASK-09 audit. | $0 |

## Demo mode (on by default)
`demo.enabled: true` adds a visible "Demo preview prepared for X. This is not X's official website." banner, `noindex`, and a robots.txt that disallows everything. Keep it on for any preview built for a business that has not commissioned a site. Turn it off only after they sign.

Also generated: `llms.txt` (plain-language summary for AI search), schema.org `sameAs` from `sameAs[]`, optional `og:image`, and an About section.

## Tests
`node build.test.mjs` checks demo mode, noindex, robots, llms.txt, JSON-LD, sameAs, the call links, every required section, live mode, and config validation. For the scored gate, also run TASK-09 `audit.mjs` (PR UA4200/antfarm#2) against the served site and require a score of 85 or more.

## Make a site for a prospect
```bash
cd site
cp business.json business.json.bak      # snapshot
# edit business.json (name, phone, address, geo, services, reviews, brand colours)
node build.mjs                          # validates the config and writes dist/
open dist/index.html                    # preview on the mini
```
The build exits with an error listing every bad field (phone format, colours, booking mode and so on), so a broken page never ships.

## Host many prospect sites (recommended over Coolify)
1. Put one config per prospect in `prospects/<slug>.json` (lowercase, hyphens).
2. `node build-all.mjs` builds each into `sites/<slug>/`. It fails loudly if any config is invalid, and keeps the last good build of every other site.
3. `cd hosting && docker compose up -d`. One nginx container serves every site at `http://127.0.0.1:8093/<slug>/`, read-only, with noindex headers. New sites show up after the next `build-all` with no restart.
4. The root page lists nothing, so a prospect can't find other prospects' previews.
5. To reach it beyond the mini, use Tailscale: `tailscale serve --bg 8093` (your devices only) or `tailscale funnel --bg 8093` (public, needs approval). Funnel exposes every site on the port, so keep each slug unguessable or remove a site's folder once its pitch is done. To turn either off: `tailscale serve reset`.

## Host on Coolify (local only)
See `DEPLOY-COOLIFY.md`. The default keeps the site on the mini only. Making it reachable from the internet (a public domain or tunnel) needs Nathan's approval first.

## Verification done in the sandbox
- `node build.mjs` succeeded. A bad config failed with clear errors (exit 1).
- Headless Chromium at 1280px and 390px: 0 JS errors, 6 services, 3 reviews, 4 call links, booking form present, map iframe present, no sideways scroll, sticky call bar shown only on phone.
- Both JSON-LD blocks parse (Dentist and FAQPage).
- Not verified here: the Docker image build (this sandbox has no Docker daemon), the live map tiles (no outbound network to OpenStreetMap in the sandbox), Coolify.

## Sample data
Everything in `business.json` is a fictional placeholder (555 phone number, example.com). Reviews are labelled as placeholders on purpose. Do not publish sample reviews as real.
