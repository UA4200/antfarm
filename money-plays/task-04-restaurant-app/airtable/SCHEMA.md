# Airtable base for TASK-04 (optional)

Only needed when a client wants their orders, bookings and members in Airtable. The default mock store needs nothing.

Create one base with four tables. Field names are case-sensitive. "Text" means single line text; `items`, `customer` and `reward` hold JSON as long text.

| Table | Fields |
|---|---|
| **Orders** | id (Text, primary), createdAt (Text), updatedAt (Text), status (Text), mode (Text), customer (Long text), items (Long text), subtotalCents (Number), discountCents (Number), reward (Long text), taxCents (Number), totalCents (Number), currency (Text), sessionId (Text), pointsEarned (Number), readyAt (Text) |
| **Bookings** | id (Text, primary), createdAt (Text), status (Text), date (Text, YYYY-MM-DD), time (Text, HH:MM), partySize (Number), name (Text), phone (Text), email (Text), notes (Long text) |
| **Members** | phone (Text, primary, E.164), name (Text), points (Number), joinedAt (Text) |
| **PointsLedger** | id (Text, primary), phone (Text), delta (Number), reason (Text), ref (Text), at (Text) |

The app sends `typecast: true`, so a single-select `status` also works. Order status is one of `pending_payment`, `paid`, `cancelled`, `failed`.

`PointsLedger.id` is the idempotency key: entries are written with fixed ids per order (`pt_<order>_hold`, `pt_<order>_release`, `pt_<order>_earn`) and never written twice. `Members.points` is a cached total, rewritten from the ledger after every change, so a failed write is repaired by the next one.

## Connect (Nathan or the client does this, never the agent)
1. Create a personal access token in the Airtable account that owns the base, scoped to `data.records:read` and `data.records:write` on **that base only**.
2. Put it in the environment of the process, never in a file in this repo:
   `export STORE=airtable AIRTABLE_BASE_ID=app... AIRTABLE_TOKEN=...`
3. `node server.mjs`. The start line shows `store=airtable`.

## Limits to know before quoting a client
- Airtable's free plan caps records per base and API calls per month. Check the current numbers on Airtable's pricing page before relying on it. A busy restaurant will outgrow the free plan; the mock store (a JSON file) or a paid plan is the answer then.
- Booking capacity is enforced inside one app process. Run a single instance per restaurant when using Airtable.
