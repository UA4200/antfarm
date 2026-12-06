// Settlement and reward-point safety: holds, overlap, idempotent replays, recovery after a failure part-way,
// and the staff mark-paid route refusing card orders. All offline: JSON file store or a fake Airtable.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { loadConfig } from "../src/config.mjs";
import { mockStore, airtableStore } from "../src/store.mjs";
import { pickupPayments, mockPayments, stripePayments } from "../src/payments.mjs";
import { normPhone } from "../src/domain.mjs";
import { createApp } from "../src/app.mjs";
import { fakeAirtable } from "./fake-airtable.mjs";

const cfg = loadConfig(new URL("../restaurant.example.json", import.meta.url).pathname);
const NOW = new Date("2026-12-03T21:00:00Z");
const ann = { name: "Ann Lee", phone: "555-010-0199" };
const PHONE = normPhone(ann.phone);
const staff = { Authorization: "Basic " + Buffer.from("staff:staff-test").toString("base64") };
const servers = [];
after(() => servers.forEach(s => s.close()));
const quiet = console.error; console.error = () => {}; after(() => { console.error = quiet; });

async function start({ payments = pickupPayments(), store = mockStore(join(mkdtempSync(join(tmpdir(), "t04s-")), "store.json")), ...extra } = {}) {
  const s = http.createServer(createApp(cfg, { store, payments, baseUrl: "http://127.0.0.1", adminPassword: "staff-test", now: () => NOW, postsPerMinute: 1000, ...extra }));
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const B = `http://127.0.0.1:${s.address().port}`;
  const post = (p, body = {}, headers = {}) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const get = p => fetch(B + p).then(r => r.json());
  const points = async () => (await get("/api/loyalty?phone=5550100199")).points;
  return { store, post, get, points };
}
const order = (post, extra = {}) => post("/api/orders", { lines: [{ id: "m-burger", qty: 1 }], customer: ann, ...extra });

test("overlap: two orders redeeming the same points at once, only one gets the reward", async () => {
  const { store, post, points } = await start();
  await store.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");
  const rs = await Promise.all([order(post, { rewardId: "r-5off" }), order(post, { rewardId: "r-5off" })]);
  assert.deepEqual(rs.map(r => r.status).sort(), [201, 400]);
  assert.equal(await points(), 20, "100 points held by the order that got the reward");
  assert.equal((await store.ledger(PHONE)).filter(l => l.reason === "redeem r-5off").length, 1);
});

test("cancel releases held points once; paying keeps the hold and awards points once under parallel replays", async () => {
  const { store, post, get, points } = await start();
  await store.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");
  const o1 = await (await order(post, { rewardId: "r-5off" })).json();
  assert.equal(await points(), 20);
  await Promise.all([1, 2, 3].map(() => post(`/api/admin/orders/cancel?id=${o1.orderId}`, {}, staff)));
  assert.equal((await get(`/api/orders/status?id=${o1.orderId}`)).status, "cancelled");
  assert.equal(await points(), 120, "released exactly once");
  assert.equal((await post(`/api/admin/orders/paid?id=${o1.orderId}`, {}, staff)).status, 200);
  assert.equal((await get(`/api/orders/status?id=${o1.orderId}`)).status, "cancelled", "a cancelled order can't be paid later");

  const o2 = await (await order(post, { rewardId: "r-5off" })).json();
  await Promise.all([1, 2, 3, 4, 5].map(() => post(`/api/admin/orders/paid?id=${o2.orderId}`, {}, staff)));
  await post(`/api/admin/orders/cancel?id=${o2.orderId}`, {}, staff);
  assert.equal((await get(`/api/orders/status?id=${o2.orderId}`)).status, "paid", "a paid order can't be cancelled");
  assert.equal(await points(), 120 - 100 + 14, "spent 100 once, earned 14 once ($19 - $5)");
});

test("staff mark-paid refuses card orders (mock and Stripe) and leaves them unpaid", async () => {
  const { post, get } = await start({ payments: mockPayments() });
  const o = await (await order(post)).json();
  const r = await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /pay-at-pickup/);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "pending_payment");

  const saved = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = ["sk", "test", "FAKE0000000000000000"].join("_");
  const stripe = await start({ payments: stripePayments({ fetchImpl: async () => new Response(JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", livemode: false })) }) });
  process.env.STRIPE_SECRET_KEY = saved;
  const so = await (await order(stripe.post)).json();
  assert.equal((await stripe.post(`/api/admin/orders/paid?id=${so.orderId}`, {}, staff)).status, 409);
  assert.equal((await stripe.get(`/api/orders/status?id=${so.orderId}`)).status, "pending_payment");
});

test("checkout that can't be created: order marked failed and held points released", async () => {
  const failing = { ...mockPayments(), async createCheckout() { throw new Error("provider down"); } };
  const { store, post, points } = await start({ payments: failing });
  await store.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");
  assert.equal((await order(post, { rewardId: "r-5off" })).status, 500);
  assert.equal(await points(), 120);
  const [o] = await store.listOrders(new Date().toISOString().slice(0, 10));
  assert.equal(o.status, "failed");
});

test("Stripe checkout expired webhook cancels the order and releases the hold", async () => {
  const saved = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = ["sk", "test", "FAKE0000000000000000"].join("_");
  const whsec = ["whsec", "FAKE", "for", "tests"].join("_");
  const t = await start({ webhookSecret: whsec, payments: stripePayments({ fetchImpl: async u => new Response(JSON.stringify(u.endsWith("/coupons") ? { id: "coupon_1" } : { id: "cs_test_9", url: "https://checkout.stripe.com/c/pay/cs_test_9", livemode: false })) }) });
  process.env.STRIPE_SECRET_KEY = saved;
  await t.store.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");
  const o = await (await order(t.post, { rewardId: "r-5off" })).json();
  assert.equal(await t.points(), 20);
  const body = JSON.stringify({ type: "checkout.session.expired", data: { object: { id: "cs_test_9", livemode: false, client_reference_id: o.orderId } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = `t=${ts},v1=${createHmac("sha256", whsec).update(`${ts}.${body}`).digest("hex")}`;
  assert.equal((await t.post("/api/stripe/webhook", body, { "stripe-signature": sig })).status, 200);
  assert.equal((await t.get(`/api/orders/status?id=${o.orderId}`)).status, "cancelled");
  assert.equal(await t.points(), 120);
});

test("recovery (JSON store): a settlement that fails part-way changes nothing, and the retry settles once", async () => {
  const base = mockStore(join(mkdtempSync(join(tmpdir(), "t04r-")), "store.json"));
  let failNext = true;
  const store = { ...base, async transition(...a) { if (failNext) { failNext = false; throw new Error("disk full"); } return base.transition(...a); } };
  const { post, get, points } = await start({ store });
  await base.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");
  const o = await (await order(post, { rewardId: "r-5off" })).json();
  assert.equal((await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff)).status, 500);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "pending_payment");
  assert.equal(await points(), 20, "only the hold, no earned points yet");
  assert.equal((await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff)).status, 200);
  await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "paid");
  assert.equal(await points(), 34);
});

test("recovery (Airtable): failures between ledger, member and order writes are finished by a retry, never doubled", async () => {
  process.env.AIRTABLE_TOKEN = "fake-token-for-tests";
  const at = fakeAirtable();
  const store = airtableStore({ baseId: "appABCDEFGHIJKLMN", fetchImpl: at.fetchImpl });
  const { post, get, points } = await start({ store });
  await store.addPoints(PHONE, ann.name, 120, "seed", null, "pt_seed");

  // Order write OK, member balance write fails after the hold is in the ledger.
  at.failOnce("PATCH", "Members");
  const r = await order(post, { rewardId: "r-5off" });
  assert.equal(r.status, 500);
  const [failed] = at.tables.Orders.map(x => x.fields);
  assert.equal(failed.status, "failed");

  const o = await (await order(post, { rewardId: "r-5off" })).json();
  // Settlement: ledger written, then the order PATCH fails.
  at.failOnce("PATCH", "Orders");
  assert.equal((await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff)).status, 500);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "pending_payment");
  assert.equal((await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff)).status, 200);
  await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "paid");
  const led = at.tables.PointsLedger.map(x => x.fields);
  assert.equal(led.filter(l => l.id === `pt_${o.orderId}_earn`).length, 1, "earned points written once");
  assert.equal(led.filter(l => l.id === `pt_${o.orderId}_hold`).length, 1, "hold written once");
  // The failed first order's hold was released, so Ann is charged only for the paid order.
  assert.equal(led.filter(l => l.id === `pt_${failed.id}_release`).length, 1, "failed order's hold released");
  assert.equal(await points(), 120 - 100 + 14);
  assert.equal(await points(), led.filter(l => l.phone === PHONE).reduce((s, l) => s + l.delta, 0), "member balance matches the ledger");
});
