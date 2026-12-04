// TASK-04 tests. Zero deps, no network: Stripe and Airtable are replaced by in-memory fakes. Run: node test.mjs
// All keys below are obviously fake test strings, not real credentials.
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, priceOrder, verifyStripeSignature, slotsFor } from "./server.mjs";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); if (!c) fails++; };
const dir = mkdtempSync(join(tmpdir(), "t04-"));
const TODAY = "2026-12-03", FUTURE = "2026-12-20";

async function boot(env, fetchImpl) {
  const app = createApp({ env: { DATA_FILE: join(dir, `store-${Math.random()}.json`), ...env }, fetchImpl, today: () => TODAY });
  const srv = await new Promise(r => { const s = createServer(app.handler).listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const req = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  return { app, srv, req, base };
}

// ---------- pure logic ----------
const { app: pure } = await boot({});
const p = priceOrder(pure.cfg, [{ id: "main-1", qty: 2, priceCents: 1 }]);
ok(p.subtotalCents === 3390 && p.taxCents === Math.round(3390 * 0.1025) && p.totalCents === 3390 + p.taxCents, "server prices from menu, ignores client price");
let threw = ""; try { priceOrder(pure.cfg, [{ id: "app-1", qty: 1 }]); } catch (e) { threw = e.message; }
ok(/minimum order/.test(threw), "minimum order enforced");
threw = ""; try { priceOrder(pure.cfg, [{ id: "nope", qty: 1 }]); } catch (e) { threw = e.message; }
ok(/unknown item/.test(threw), "unknown item rejected");
threw = ""; try { priceOrder(pure.cfg, [{ id: "main-1", qty: 0 }]); } catch (e) { threw = e.message; }
ok(/qty/.test(threw), "bad quantity rejected");
ok(slotsFor(pure.cfg).join(",") === "17:00,17:30,18:00,18:30,19:00,19:30,20:00,20:30", "booking slots from open/close/slotMinutes");

// ---------- local store, pay at pickup ----------
{
  const { srv, req } = await boot({ ADMIN_TOKEN: "test-admin-token" });
  ok((await req("GET", "/health")).status === 200, "health 200");
  const cfg = (await req("GET", "/api/config")).json;
  ok(cfg.mode.payments === "pay-at-pickup" && cfg.mode.store === "local" && cfg.menu.length === 7, "config: pay-at-pickup + local store by default");
  const o = await req("POST", "/api/orders", { name: "Test Guest", phone: "(555) 010-0300", items: [{ id: "main-2", qty: 5 }, { id: "drk-1", qty: 2 }] });
  ok(o.status === 200 && o.json.order.status === "pending" && o.json.checkoutUrl === null, "order placed, pending, no checkout URL");
  const total = o.json.order.totalCents;
  ok((await req("POST", `/api/admin/orders/${o.json.order.id}/paid`, {})).status === 403, "admin endpoint refuses without token");
  ok((await req("POST", `/api/admin/orders/${o.json.order.id}/paid`, {}, { "x-admin-token": "wrong-token-xxxxx" })).status === 403, "admin endpoint refuses wrong token");
  const paid = await req("POST", `/api/admin/orders/${o.json.order.id}/paid`, {}, { "x-admin-token": "test-admin-token" });
  ok(paid.status === 200 && paid.json.order.status === "paid", "staff marks order paid");
  const pts = (await req("GET", "/api/loyalty?phone=5550100300")).json;
  ok(pts.points === Math.floor(total / 100) && pts.canRedeem === true, `loyalty points awarded (${pts.points}) and reward unlocked`);
  await req("POST", `/api/admin/orders/${o.json.order.id}/paid`, {}, { "x-admin-token": "test-admin-token" });
  ok((await req("GET", "/api/loyalty?phone=5550100300")).json.points === pts.points, "marking paid twice doesn't double-award");
  const r = await req("POST", "/api/orders", { name: "Test Guest", phone: "555-010-0300", redeem: true, items: [{ id: "main-1", qty: 1 }] });
  ok(r.json.order.discountCents === 1000 && r.json.order.subtotalCents === 1695, "reward redeemed as $10 off");
  ok((await req("GET", "/api/loyalty?phone=5550100300")).json.points === pts.points - 100, "redeemed points deducted");
  const r2 = await req("POST", "/api/orders", { name: "New Guest", phone: "555-010-0301", redeem: true, items: [{ id: "main-1", qty: 1 }] });
  ok(r2.json.order.discountCents === 0, "no reward without enough points");
  ok((await req("POST", "/api/orders", { name: "", items: [{ id: "main-1", qty: 1 }] })).status === 400, "order without name rejected");

  // bookings
  const b = await req("POST", "/api/bookings", { date: FUTURE, time: "19:00", party: 4, name: "Test Guest", phone: "5550100300" });
  ok(b.status === 200 && b.json.booking.status === "confirmed", "booking confirmed");
  ok((await req("POST", "/api/bookings", { date: "2026-12-01", time: "19:00", party: 2, name: "A", phone: "5550100300" })).status === 400, "past date rejected");
  ok((await req("POST", "/api/bookings", { date: FUTURE, time: "19:15", party: 2, name: "A", phone: "5550100300" })).status === 400, "non-slot time rejected");
  ok((await req("POST", "/api/bookings", { date: FUTURE, time: "19:00", party: 9, name: "A", phone: "5550100300" })).status === 400, "party over max rejected");
  for (let i = 0; i < 5; i++) await req("POST", "/api/bookings", { date: FUTURE, time: "20:00", party: 4, name: "A", phone: "5550100300" });
  const full = await req("POST", "/api/bookings", { date: FUTURE, time: "20:00", party: 5, name: "A", phone: "5550100300" });
  ok(full.status === 409, "slot capacity enforced (24 seats)");
  ok((await req("GET", "/../server.mjs")).status === 404 && (await req("GET", "/%2e%2e/server.mjs")).status === 404, "path traversal blocked");
  srv.close();
}

// ---------- Stripe (fake API) ----------
{
  threw = ""; try { createApp({ env: { STRIPE_SECRET_KEY: "sk_live_fake_not_real", DATA_FILE: join(dir, "x.json") } }); } catch (e) { threw = e.message; }
  ok(/not a test key/.test(threw), "live Stripe key refused unless STRIPE_ALLOW_LIVE=yes");
  const calls = [];
  const fakeStripe = async (url, opts) => {
    calls.push({ url, body: new URLSearchParams(opts.body), auth: opts.headers.authorization });
    if (url.endsWith("/coupons")) return new Response(JSON.stringify({ id: "coupon_fake" }), { status: 200 });
    return new Response(JSON.stringify({ id: "cs_test_fake", url: "https://checkout.stripe.com/c/pay/cs_test_fake" }), { status: 200 });
  };
  const whsec = "whsec_test_fake_secret";
  const { srv, req } = await boot({ STRIPE_SECRET_KEY: "sk_test_fake_not_real", STRIPE_WEBHOOK_SECRET: whsec, PUBLIC_URL: "http://127.0.0.1:9" }, fakeStripe);
  const o = await req("POST", "/api/orders", { name: "Card Guest", phone: "5550100400", items: [{ id: "main-3", qty: 1 }] });
  ok(o.json.checkoutUrl === "https://checkout.stripe.com/c/pay/cs_test_fake", "Stripe mode returns Checkout URL");
  const sent = calls.at(-1).body;
  ok(sent.get("line_items[0][price_data][unit_amount]") === "1895" && sent.get("line_items[1][price_data][product_data][name]") === "Sales tax" && sent.get("metadata[order_id]") === o.json.order.id, "Checkout session built from server prices + tax + order id");
  ok(calls.at(-1).auth === "Bearer sk_test_fake_not_real", "Stripe called with the configured key only");
  const ev = JSON.stringify({ type: "checkout.session.completed", data: { object: { payment_status: "paid", metadata: { order_id: o.json.order.id } } } });
  ok((await req("POST", "/api/stripe/webhook", ev, { "stripe-signature": "t=1,v1=deadbeef" })).status === 400, "webhook with bad signature rejected");
  const t = Math.floor(Date.now() / 1000), sig = createHmac("sha256", whsec).update(`${t}.${ev}`).digest("hex");
  ok((await req("POST", "/api/stripe/webhook", ev, { "stripe-signature": `t=${t},v1=${sig}` })).status === 200, "webhook with valid signature accepted");
  ok((await req("GET", `/api/orders/${o.json.order.id}`)).json.status === "paid", "order marked paid by webhook");
  ok((await req("GET", "/api/loyalty?phone=5550100400")).json.points === Math.floor(o.json.order.totalCents / 100), "points awarded on card payment");
  ok(!verifyStripeSignature(ev, `t=${t - 1000},v1=${createHmac("sha256", whsec).update(`${t - 1000}.${ev}`).digest("hex")}`, whsec), "stale webhook timestamp rejected");
  srv.close();
}

// ---------- Airtable (fake API) ----------
{
  const tables = { Orders: [], Bookings: [], Customers: [] };
  const seen = [];
  const fakeAirtable = async (url, opts) => {
    const u = new URL(url), table = decodeURIComponent(u.pathname.split("/").pop());
    seen.push(`${opts.method} ${table}`);
    if (opts.headers.authorization !== "Bearer pat_fake_test_token") return new Response("{}", { status: 401 });
    if (opts.method === "POST") { const b = JSON.parse(opts.body); b.records.forEach(r => tables[table].push({ id: "rec" + Math.random().toString(36).slice(2, 8), fields: r.fields })); return new Response(JSON.stringify({ records: [] })); }
    if (opts.method === "PATCH") { const b = JSON.parse(opts.body); b.records.forEach(r => Object.assign(tables[table].find(x => x.id === r.id).fields, r.fields)); return new Response(JSON.stringify({ records: [] })); }
    const f = u.searchParams.get("filterByFormula") || "";
    const m = [...f.matchAll(/\{([^}]+)\}='([^']*)'/g)].map(x => [x[1], x[2]]);
    const rows = tables[table].filter(r => m.every(([k, v]) => String(r.fields[k]) === v) && !(f.includes("{Status}!='cancelled'") && r.fields.Status === "cancelled"));
    return new Response(JSON.stringify({ records: rows }));
  };
  const { srv, req } = await boot({ AIRTABLE_TOKEN: "pat_fake_test_token", AIRTABLE_BASE_ID: "appFAKE123", ADMIN_TOKEN: "test-admin-token" }, fakeAirtable);
  ok((await req("GET", "/api/config")).json.mode.store === "airtable", "Airtable store selected when env vars set");
  const o = await req("POST", "/api/orders", { name: "Air Guest", phone: "5550100500", items: [{ id: "main-1", qty: 1 }] });
  ok(tables.Orders.length === 1 && tables.Orders[0].fields["Order ID"] === o.json.order.id && tables.Orders[0].fields["Total Cents"] === o.json.order.totalCents, "order written to Airtable Orders");
  await req("POST", `/api/admin/orders/${o.json.order.id}/paid`, {}, { "x-admin-token": "test-admin-token" });
  ok(tables.Orders[0].fields.Status === "paid" && tables.Customers[0]?.fields.Points === Math.floor(o.json.order.totalCents / 100), "Airtable order updated + customer points upserted");
  for (let i = 0; i < 4; i++) await req("POST", "/api/bookings", { date: FUTURE, time: "18:00", party: 6, name: "B", phone: "5550100500" });
  const full = await req("POST", "/api/bookings", { date: FUTURE, time: "18:00", party: 1, name: "B", phone: "5550100500" });
  ok(tables.Bookings.length === 4 && full.status === 409, "bookings written to Airtable; capacity read back from Airtable (409 when full)");
  ok(seen.every(s => /^(GET|POST|PATCH) (Orders|Bookings|Customers)$/.test(s)), "only the three documented tables are touched");
  srv.close();
}

console.log(fails ? `${fails} FAILED` : "ALL PASS");
process.exit(fails ? 1 : 0);
