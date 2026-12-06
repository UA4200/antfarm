# TASK-04 Restaurant app template

Pickup ordering, table booking and a points-based loyalty program for one restaurant, driven by a single `restaurant.json`. Zero npm dependencies (Node 22+), and **$0 by default**: with nothing configured it stores data in a local JSON file and guests pay at the counter, so it makes no network calls and touches no accounts.

This is the combined build (Dec 4, 2026): the PR #3 template plus the best parts of the build made on the mini (pay-at-pickup, staff mark-paid, signed Stripe webhook, Stripe coupons for rewards, `stripe-test-run.sh`).

| Feature | What it does |
|---|---|
| Ordering | Menu with categories, tags and sold-out flags; cart; pickup checkout. **Prices are always re-computed on the server** from the menu, so a guest can't change a price in the browser. Minimum order, per-item cap, tax. |
| Payments | `PAYMENTS=pickup` (default): pay at the counter; the order goes to the kitchen at once and staff mark it paid. `mock`: an in-app fake card page for demos. `stripe`: Stripe Checkout in **test mode only**. Live keys (`sk_live_`/`rk_live_`) are refused at start-up and a live-mode response stops the order. An order counts as paid only when Stripe confirms `paid` for that order id and that exact amount, checked on return (no webhook needed) or by a signed `checkout.session.completed` webhook if `STRIPE_WEBHOOK_SECRET` is set. Loyalty rewards go to Stripe as a one-off coupon, so the receipt stays itemised. |
| Booking | Slots from opening hours, covers-per-slot capacity, max party size, booking horizon, 30-minute same-day notice. Bookings are serialised, so two guests can't take the last table at once (tested with parallel requests). |
| Loyalty | Join by mobile number with a sign-up bonus, points per $1 on the pre-tax amount paid, rewards (free item or $ off) redeemed at checkout. A reward's points are **held** when the order is placed, so two orders can't spend the same points; paying keeps the hold as the spend, and a cancelled, failed or expired order releases it. Every change is a ledger entry with a fixed id per order (`pt_<order>_hold`, `_release`, `_earn`), so replays and retries never move points twice. |
| Backend | `mock` (default): JSON file. `airtable`: Orders, Bookings, Members, PointsLedger tables (see `airtable/SCHEMA.md`). |
| Staff | `GET /api/admin/day?date=YYYY-MM-DD` lists that day's orders and bookings. `POST /api/admin/orders/paid?id=ord_…` marks a **pay-at-pickup** order paid and awards points once; card orders (mock or Stripe) are refused with 409. `POST /api/admin/orders/cancel?id=ord_…` cancels an unpaid order (no-show, abandoned checkout) and releases held points. All are off unless `ADMIN_PASSWORD` is set (Basic auth). |
| Site basics | Click-to-call (header, footer, phone call bar), mobile "View order" bar, schema.org `Restaurant` JSON-LD with the full menu, strict CSP, demo banner + `noindex` until the restaurant signs. |

## Run it (mock, $0)
```bash
cd money-plays/task-04-restaurant-app
npm test            # 36 tests: rules, adapters (fake fetch, fake Airtable), webhook signatures, HTTP order/booking/loyalty loops,
                    # overlapping redemptions, parallel replays, recovery after a failed write, staff route limits
npm run demo        # http://127.0.0.1:8094, pay at pickup, data in ./logs/task-04-build/data/store.json
PAYMENTS=mock npm run demo   # same, with the fake card page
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
The agent never sees or stores the key. Quickest check, in your own Terminal on the mini:
```bash
./stripe-test-run.sh    # asks for the sk_test_ key (hidden), opens a test Checkout, cleans up on Enter
```
Or run it yourself:
```bash
export PAYMENTS=stripe
export STRIPE_SECRET_KEY=...   # a TEST-mode secret or restricted key from the Stripe dashboard (Developers > API keys, "Test mode" on)
export PUBLIC_BASE_URL=http://127.0.0.1:8094
node server.mjs
```
Pay with Stripe's test card `4242 4242 4242 4242`, any future date, any CVC. Test mode moves no money. A restricted key needs write access to **Checkout Sessions** and **Coupons** (coupons are only used when a reward is redeemed).

Optional webhook: `stripe listen --forward-to 127.0.0.1:8094/api/stripe/webhook` (Stripe CLI, free) prints a `whsec_` secret; set it as `STRIPE_WEBHOOK_SECRET`. Not needed for the test run above.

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
- Settlement is one store transition: with the JSON store, the order change and its ledger entries are one file write. Airtable has no multi-table transaction, so the ledger is written first, the order last, and a member's balance is recomputed from the ledger; a retry after a failure finishes the job without doubling points.
- A pay-at-pickup order that redeems a reward holds those points until staff mark it paid or cancel it. A Stripe checkout that expires (`checkout.session.expired` webhook) releases them automatically.
- One app process per restaurant: the lock that serialises bookings and point spends is in-process.
- Pickup only. Delivery needs a delivery partner or driver flow and is out of scope.
- No SMS or email confirmations are sent (no sending rule). The confirmation shows on screen.
- `/api/loyalty?phone=` returns a points balance for any number entered. It shows no name or history, but a client who cares should add a one-time code before showing points.
- Not verified yet: a real Stripe test-mode charge (needs Nathan's test key on the mini), the webhook against the Stripe CLI, a real Airtable base, and the Docker build (no Docker daemon in the cloud sandbox).
