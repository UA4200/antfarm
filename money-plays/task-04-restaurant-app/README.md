# TASK-04 Restaurant app template

Pickup ordering, table booking and a points-based loyalty program for one restaurant, driven by a single `restaurant.json`. Zero npm dependencies (Node 22 only), and **$0 by default**: with nothing configured it uses a local JSON file for data and a built-in mock checkout, so it makes no network calls and touches no accounts.

| Feature | What it does |
|---|---|
| Ordering | Menu with categories, tags and sold-out flags; cart; pickup checkout. **Prices are always re-computed on the server** from the menu, so a guest can't change a price in the browser. Minimum order, per-item cap, tax. |
| Payments | `mock` (default): an in-app fake checkout page. `stripe`: Stripe Checkout in **test mode only**. Live keys (`sk_live_`/`rk_live_`) are refused at start-up, a live-mode response stops the order, and an order counts as paid only when Stripe reports `paid` for that order id and that exact amount. No webhook secret needed. |
| Booking | Slots from opening hours, covers-per-slot capacity, max party size, booking horizon, 30-minute same-day notice. Bookings are serialised, so two guests can't take the last table at once (tested with parallel requests). |
| Loyalty | Join by mobile number with a sign-up bonus, points per $1 on the pre-tax amount paid, rewards (free item or $ off) redeemed at checkout. Points are awarded once per paid order, even if the return URL is replayed. Every change is in a points ledger. |
| Backend | `mock` (default): JSON file. `airtable`: Orders, Bookings, Members, PointsLedger tables (see `airtable/SCHEMA.md`). |
| Staff view | `GET /api/admin/day?date=YYYY-MM-DD` lists that day's orders and bookings. Off unless `ADMIN_PASSWORD` is set (Basic auth). |
| Site basics | Click-to-call (header, footer, phone call bar), mobile "View order" bar, schema.org `Restaurant` JSON-LD with the full menu, strict CSP, demo banner + `noindex` until the restaurant signs. |

## Run it (mock, $0)
```bash
cd money-plays/task-04-restaurant-app
npm test            # 24 tests: rules, adapters (fake fetch), full HTTP order/booking/loyalty loop
npm run demo        # http://127.0.0.1:8094, data in ./logs/task-04-build/data/store.json
```
On the mini, point the data file at the agreed logs folder:
```bash
node server.mjs --port 8094 --data ~/workspace/money-plays/logs/task-04-build/data/store.json
```

## Make one for a restaurant
1. `cp restaurant.example.json restaurants/<slug>.json` and edit name, phone, address, timezone, hours, menu (prices in **cents**), rewards and brand colours.
2. `node server.mjs --config restaurants/<slug>.json`. A bad config stops with a list of every bad field.
3. Keep `demo.enabled: true` (banner + noindex) until the restaurant signs. Sample data here is fictional (555 number, example.com).

## Stripe test mode (Nathan approved Stripe for setup, Dec 4 2026)
The agent never sees or stores the key. On the machine that runs the app:
```bash
export PAYMENTS=stripe
export STRIPE_SECRET_KEY=...   # a TEST-mode secret or restricted key from the Stripe dashboard (Developers > API keys, "Test mode" on)
export PUBLIC_BASE_URL=http://127.0.0.1:8094
node server.mjs
```
Pay with Stripe's test card `4242 4242 4242 4242`, any future date, any CVC. Test mode moves no money. A restricted key needs write access to **Checkout Sessions** only.

Going live for a paying client is a deliberate code change (remove the live-key guard) plus Nathan's approval, not a setting.

## Airtable (optional)
See `airtable/SCHEMA.md`. Set `STORE=airtable`, `AIRTABLE_BASE_ID` and `AIRTABLE_TOKEN` in the environment. Free-plan record and API-call caps apply, so check them before quoting a client.

## Host on the mini (Docker)
```bash
cd money-plays/task-04-restaurant-app/hosting
docker compose up -d --build                    # 127.0.0.1:8094, data in a named volume
curl -s http://127.0.0.1:8094/health            # {"ok":true,"store":"mock","payments":"mock"}
docker compose down                             # stop (data volume is kept)
```
Port 8094 is free of the Free-Way Console (8083) and TASK-03 (8093). Putting it on the internet (Tailscale Funnel) needs Nathan's approval, same as TASK-03.

## Not done / limits
- Pickup only. Delivery needs a delivery partner or driver flow and is out of scope.
- No SMS or email confirmations are sent (no sending rule). The confirmation shows on screen.
- `/api/loyalty?phone=` returns a points balance for any number entered. It shows no name or history, but a client who cares should add a one-time code before showing points.
- Not verified here: a real Stripe test-mode charge (no key in this sandbox, by design), a real Airtable base, and the Docker build (no Docker daemon in the sandbox).
