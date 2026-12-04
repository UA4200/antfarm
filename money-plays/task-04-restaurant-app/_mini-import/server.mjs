// TASK-04 restaurant app: online ordering (pickup), table booking, loyalty points. Zero deps, Node 22+.
// Run:  node server.mjs            -> http://127.0.0.1:8095  (local JSON store, pay-at-pickup; no accounts needed)
// Opt-in backends via environment variables (names only; values live in the client's own secret store, never in git):
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET   Stripe Checkout + webhook. Test keys (sk_test_) only unless STRIPE_ALLOW_LIVE=yes.
//   AIRTABLE_TOKEN, AIRTABLE_BASE_ID           Airtable as the database (see AIRTABLE-SCHEMA.md).
//   ADMIN_TOKEN                                staff endpoint to mark pay-at-pickup orders paid (disabled if unset).
//   PORT (default 8095), HOST (default 127.0.0.1), PUBLIC_URL (for Stripe redirect URLs), DATA_FILE, CONFIG_FILE
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname, normalize, resolve } from "node:path";
import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { localStore, airtableStore } from "./store.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// ---------- pure domain logic (exported for tests) ----------
export const normPhone = raw => {
  const d = String(raw || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  if (String(raw).trim().startsWith("+") && d.length >= 8 && d.length <= 15) return "+" + d;
  return "";
};

// Prices always come from the server's menu, never from the client.
export function priceOrder(cfg, items, { redeem = false, points = 0 } = {}) {
  const menu = new Map(cfg.menu.map(m => [m.id, m]));
  if (!Array.isArray(items) || !items.length) throw httpErr(400, "cart is empty");
  if (items.length > 50) throw httpErr(400, "too many lines");
  const lines = items.map(({ id, qty }) => {
    const m = menu.get(id);
    if (!m) throw httpErr(400, `unknown item ${String(id).slice(0, 40)}`);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw httpErr(400, "qty must be 1-20");
    return { id, name: m.name, qty, unitCents: m.priceCents, lineCents: m.priceCents * qty };
  });
  const subtotalCents = lines.reduce((s, l) => s + l.lineCents, 0);
  if (subtotalCents < (cfg.ordering.minOrderCents || 0)) throw httpErr(400, `minimum order is ${money(cfg.ordering.minOrderCents)}`);
  const L = cfg.loyalty;
  const discountCents = redeem && points >= L.rewardAtPoints ? Math.min(L.rewardValueCents, subtotalCents) : 0;
  const taxCents = Math.round((subtotalCents - discountCents) * (cfg.ordering.taxRate || 0));
  return { items: lines, subtotalCents, discountCents, taxCents, totalCents: subtotalCents - discountCents + taxCents, pointsRedeemed: discountCents ? L.rewardAtPoints : 0 };
}

export function slotsFor(cfg) {
  const [oh, om] = cfg.booking.openTime.split(":").map(Number), [ch, cm] = cfg.booking.closeTime.split(":").map(Number);
  const out = [];
  for (let t = oh * 60 + om; t + cfg.booking.slotMinutes <= ch * 60 + cm; t += cfg.booking.slotMinutes)
    out.push(`${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`);
  return out;
}

export function validateBooking(cfg, b, today = new Date().toISOString().slice(0, 10)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || "") || Number.isNaN(Date.parse(b.date))) throw httpErr(400, "date must be YYYY-MM-DD");
  if (b.date < today) throw httpErr(400, "date is in the past");
  if (!slotsFor(cfg).includes(b.time)) throw httpErr(400, "time is not a bookable slot");
  if (!Number.isInteger(b.party) || b.party < 1 || b.party > cfg.booking.maxPartySize) throw httpErr(400, `party must be 1-${cfg.booking.maxPartySize}`);
  if (!String(b.name || "").trim()) throw httpErr(400, "name required");
  if (!normPhone(b.phone)) throw httpErr(400, "valid phone required");
}

export const pointsFor = (cfg, paidCents) => Math.floor(paidCents / 100) * cfg.loyalty.pointsPerDollar;

// Stripe webhook signature: header "t=<ts>,v1=<hex>", HMAC-SHA256 of `${t}.${rawBody}` with the endpoint secret.
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300, now = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=")).filter(p => p.length === 2).map(([k, v]) => [k.trim(), v]));
  const t = Number(parts.t), sigs = header.split(",").filter(p => p.startsWith("v1=")).map(p => p.slice(3));
  if (!t || !sigs.length || Math.abs(now - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return sigs.some(s => { const b = Buffer.from(s, "hex"); return b.length === expected.length && timingSafeEqual(b, expected); });
}

function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
const money = c => `$${(c / 100).toFixed(2)}`;
const newId = p => `${p}_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

// ---------- Stripe Checkout (REST, no SDK) ----------
async function createCheckout({ key, order, cfg, publicUrl, fetchImpl }) {
  const f = new URLSearchParams({ mode: "payment", client_reference_id: order.id, "metadata[order_id]": order.id,
    success_url: `${publicUrl}/?paid=${order.id}`, cancel_url: `${publicUrl}/?cancelled=${order.id}` });
  order.items.forEach((l, i) => {
    f.set(`line_items[${i}][quantity]`, String(l.qty));
    f.set(`line_items[${i}][price_data][currency]`, cfg.currency);
    f.set(`line_items[${i}][price_data][unit_amount]`, String(l.unitCents));
    f.set(`line_items[${i}][price_data][product_data][name]`, l.name);
  });
  // Tax and loyalty discount as their own lines keep the Stripe total equal to ours.
  let n = order.items.length;
  if (order.taxCents) { f.set(`line_items[${n}][quantity]`, "1"); f.set(`line_items[${n}][price_data][currency]`, cfg.currency);
    f.set(`line_items[${n}][price_data][unit_amount]`, String(order.taxCents)); f.set(`line_items[${n}][price_data][product_data][name]`, "Sales tax"); n++; }
  if (order.discountCents) {
    // Stripe line items can't be negative: apply the reward as a one-off coupon instead.
    const c = await stripe(fetchImpl, key, "coupons", new URLSearchParams({ amount_off: String(order.discountCents), currency: cfg.currency, duration: "once", name: "Loyalty reward" }));
    f.set("discounts[0][coupon]", c.id);
  }
  return stripe(fetchImpl, key, "checkout/sessions", f);
}
async function stripe(fetchImpl, key, path, form) {
  const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
  const j = await res.json();
  if (!res.ok) throw httpErr(502, `payment provider error: ${j.error?.type || res.status}`);
  return j;
}

// ---------- app ----------
export function createApp({ env = process.env, fetchImpl = fetch, today } = {}) {
  const cfg = JSON.parse(readFileSync(env.CONFIG_FILE || join(here, "restaurant.json"), "utf8"));
  const stripeKey = env.STRIPE_SECRET_KEY || "";
  if (stripeKey && !stripeKey.startsWith("sk_test_") && env.STRIPE_ALLOW_LIVE !== "yes")
    throw new Error("Refusing to start: STRIPE_SECRET_KEY is not a test key (sk_test_). Set STRIPE_ALLOW_LIVE=yes only after the client signs off.");
  const store = env.AIRTABLE_TOKEN && env.AIRTABLE_BASE_ID
    ? airtableStore({ token: env.AIRTABLE_TOKEN, baseId: env.AIRTABLE_BASE_ID, fetchImpl })
    : localStore(env.DATA_FILE || join(here, "data", "store.json"));
  const publicUrl = (env.PUBLIC_URL || `http://127.0.0.1:${env.PORT || 8095}`).replace(/\/$/, "");
  const mode = { payments: stripeKey ? "stripe" : "pay-at-pickup", store: store.kind };

  async function markPaid(order) {
    if (order.status === "paid") return order;
    const pts = order.phone ? pointsFor(cfg, order.totalCents) : 0;
    const updated = await store.updateOrder(order.id, { status: "paid", paidAt: new Date().toISOString(), pointsAwarded: pts });
    if (order.phone) { const c = await store.getCustomer(order.phone); await store.upsertCustomer(order.phone, { points: (c?.points || 0) + pts }); }
    return updated;
  }

  const routes = {
    "GET /api/config": async () => ({ name: cfg.name, tagline: cfg.tagline, phoneDisplay: cfg.phoneDisplay, phoneE164: cfg.phoneE164, address: cfg.address,
      brand: cfg.brand, hours: cfg.hours, menu: cfg.menu, ordering: cfg.ordering, loyalty: cfg.loyalty, slots: slotsFor(cfg), maxPartySize: cfg.booking.maxPartySize, mode }),
    "POST /api/orders": async ({ body }) => {
      const phone = body.phone ? normPhone(body.phone) : "";
      if (body.phone && !phone) throw httpErr(400, "phone not valid");
      if (!String(body.name || "").trim()) throw httpErr(400, "name required");
      const cust = phone ? await store.getCustomer(phone) : null;
      const priced = priceOrder(cfg, body.items, { redeem: !!body.redeem, points: cust?.points || 0 });
      const order = { id: newId("ord"), status: "pending", name: String(body.name).trim().slice(0, 80), phone, ...priced,
        payment: mode.payments, createdAt: new Date().toISOString() };
      if (priced.pointsRedeemed) await store.upsertCustomer(phone, { points: cust.points - priced.pointsRedeemed });
      await store.createOrder(order);
      if (mode.payments === "stripe") {
        const s = await createCheckout({ key: stripeKey, order, cfg, publicUrl, fetchImpl });
        await store.updateOrder(order.id, { stripeSessionId: s.id });
        return { order: { ...order, stripeSessionId: s.id }, checkoutUrl: s.url };
      }
      return { order, checkoutUrl: null, message: `Order placed. Pay ${money(order.totalCents)} at pickup.` };
    },
    "GET /api/orders/:id": async ({ params }) => {
      const o = await store.getOrder(params.id); if (!o) throw httpErr(404, "order not found");
      return { id: o.id, status: o.status, totalCents: o.totalCents, items: o.items };
    },
    "POST /api/bookings": async ({ body }) => {
      const b = { date: body.date, time: body.time, party: Number(body.party), name: String(body.name || "").trim().slice(0, 80), phone: body.phone, notes: String(body.notes || "").slice(0, 300) };
      validateBooking(cfg, b, today?.());
      const taken = await store.seatsBooked(b.date, b.time);
      if (taken + b.party > cfg.booking.seatsPerSlot) throw httpErr(409, "that time is full, please pick another slot");
      const booking = { id: newId("bk"), ...b, phone: normPhone(b.phone), status: "confirmed", createdAt: new Date().toISOString() };
      await store.createBooking(booking);
      return { booking };
    },
    "GET /api/loyalty": async ({ query }) => {
      const phone = normPhone(query.get("phone")); if (!phone) throw httpErr(400, "valid phone required");
      const c = await store.getCustomer(phone);
      const points = c?.points || 0;
      return { points, rewardAtPoints: cfg.loyalty.rewardAtPoints, rewardValueCents: cfg.loyalty.rewardValueCents, canRedeem: points >= cfg.loyalty.rewardAtPoints };
    },
    "POST /api/stripe/webhook": async ({ raw, headers }) => {
      if (!verifyStripeSignature(raw, headers["stripe-signature"], env.STRIPE_WEBHOOK_SECRET)) throw httpErr(400, "bad signature");
      const ev = JSON.parse(raw);
      if (ev.type === "checkout.session.completed" && ev.data?.object?.payment_status === "paid") {
        const id = ev.data.object.metadata?.order_id || ev.data.object.client_reference_id;
        const o = id && await store.getOrder(id);
        if (o) await markPaid(o);
      }
      return { received: true };
    },
    "POST /api/admin/orders/:id/paid": async ({ params, headers }) => {
      const tok = env.ADMIN_TOKEN || "";
      const given = Buffer.from(String(headers["x-admin-token"] || "")), want = Buffer.from(tok);
      if (!tok || given.length !== want.length || !timingSafeEqual(given, want)) throw httpErr(403, "forbidden");
      const o = await store.getOrder(params.id); if (!o) throw httpErr(404, "order not found");
      return { order: await markPaid(o) };
    },
  };

  const match = (method, path) => {
    for (const [k, fn] of Object.entries(routes)) {
      const [m, pat] = k.split(" "); if (m !== method) continue;
      const ps = pat.split("/"), xs = path.split("/"); if (ps.length !== xs.length) continue;
      const params = {}; let ok = true;
      ps.forEach((p, i) => { if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(xs[i]); else if (p !== xs[i]) ok = false; });
      if (ok) return { fn, params };
    }
    return null;
  };

  const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript", ".svg": "image/svg+xml", ".json": "application/json" };
  const pub = join(here, "public");
  const security = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "SAMEORIGIN" };

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://x");
    try {
      if (url.pathname === "/health") { res.writeHead(200, { "content-type": "text/plain", ...security }); return res.end("ok\n"); }
      if (url.pathname.startsWith("/api/")) {
        const m = match(req.method, url.pathname); if (!m) throw httpErr(404, "not found");
        let raw = ""; for await (const c of req) { raw += c; if (raw.length > 32768) throw httpErr(413, "body too large"); }
        let body = {}; if (raw && !url.pathname.endsWith("/webhook")) { try { body = JSON.parse(raw); } catch { throw httpErr(400, "invalid JSON"); } }
        const out = await m.fn({ body, raw, params: m.params, query: url.searchParams, headers: req.headers });
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", ...security });
        return res.end(JSON.stringify(out));
      }
      let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
      if (p.endsWith("/")) p += "index.html";
      const f = join(pub, p);
      if (!f.startsWith(pub) || !existsSync(f) || statSync(f).isDirectory()) throw httpErr(404, "not found");
      res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream", ...security });
      res.end(readFileSync(f));
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      res.writeHead(status, { "content-type": "application/json", ...security });
      res.end(JSON.stringify({ error: status === 500 ? "server error" : e.message }));
    }
  };
  return { handler, cfg, store, mode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = createApp();
  const host = process.env.HOST || "127.0.0.1", port = Number(process.env.PORT || 8095);
  createServer(app.handler).listen(port, host, () => console.log(`${app.cfg.name}: http://${host}:${port}  (payments: ${app.mode.payments}, store: ${app.mode.store})`));
}
