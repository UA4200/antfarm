# TASK-04: restaurant ordering, booking and loyalty app (template)

A restaurant's own app that replaces a monthly ordering/booking SaaS: pickup ordering, table booking, and loyalty points. It's one Node file with no npm packages, a plain HTML/JS front end, and an optional Stripe + Airtable backend. Template only: no accounts are touched and no keys are included. Cost to run the template: $0.

| Feature | How it works |
|---|---|
| Ordering (pickup) | Menu from `restaurant.json`. The server prices every order from its own menu (client prices are ignored), adds tax, and enforces a minimum order. |
| Payment | **Default: pay at pickup.** Staff mark orders paid with `POST /api/admin/orders/:id/paid` (needs `ADMIN_TOKEN`; disabled if unset). **Stripe (opt-in):** Stripe Checkout via the REST API (no SDK), plus a webhook (`/api/stripe/webhook`) with signature check and a 5-minute replay window. Only `sk_test_` keys are accepted until `STRIPE_ALLOW_LIVE=yes` (set only after the client signs off). |
| Booking | 30-minute slots between `openTime` and `closeTime`. Party-size limit, seats-per-slot capacity (409 when full), no past dates. |
| Loyalty | Points per $1 paid, keyed by phone. A reward unlocks at `rewardAtPoints` and is redeemed at checkout as money off (a one-off coupon in Stripe). Points are awarded once, on payment. |
| Database | **Default:** `data/store.json` (local file). **Airtable (opt-in):** set `AIRTABLE_TOKEN` + `AIRTABLE_BASE_ID`. Tables and fields are in `AIRTABLE-SCHEMA.md`. |

## Run
```bash
node test.mjs          # 38 tests; Stripe and Airtable are faked, no network
node server.mjs        # http://127.0.0.1:8095 (local store, pay at pickup)
```
Configure a client by editing `restaurant.json` (name, brand colours, hours, menu in cents, tax rate, booking hours and capacity, loyalty rules).

## Going live for a client (after they sign; their accounts, their keys)
1. The client creates their own Stripe account and Airtable base (free tiers work). We never use our own accounts for client money.
2. Put the keys in the client's host secret store as environment variables: see `.env.example` (names only). Never commit them.
3. Test end to end with Stripe **test** keys and a Stripe CLI webhook forward. Then switch to live keys with `STRIPE_ALLOW_LIVE=yes`.
4. Host behind HTTPS (`PUBLIC_URL` = the https address) so Stripe redirects and webhooks work.

## Limits (template)
- Pickup only: no delivery, no tipping, no item modifiers yet.
- No staff dashboard UI. Staff use the admin endpoint or the Airtable base views.
- Redeemed points are deducted when the order is placed, even if a Stripe checkout is then abandoned.
- Booking capacity is per slot. Table-level seating plans aren't modelled.
- No SMS/email notifications (TASK-01 handles messaging; nothing is sent from here).
- Sample data in `restaurant.json` is fictional (555 number).
