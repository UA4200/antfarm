// Pay-at-pickup with staff mark-paid, and Stripe test mode confirmed by a signed webhook. All offline (fake fetch).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { loadConfig } from "../src/config.mjs";
import { mockStore } from "../src/store.mjs";
import { pickupPayments, stripePayments } from "../src/payments.mjs";
import { createApp } from "../src/app.mjs";

const cfg = loadConfig(new URL("../restaurant.example.json", import.meta.url).pathname);
const NOW = new Date("2026-12-03T21:00:00Z");
const servers = [];
after(() => servers.forEach(s => s.close()));
async function start(payments, extra = {}) {
  const store = mockStore(join(mkdtempSync(join(tmpdir(), "t04p-")), "store.json"));
  const s = http.createServer(createApp(cfg, { store, payments, baseUrl: "http://127.0.0.1", adminPassword: "staff-test", now: () => NOW, postsPerMinute: 1000, ...extra }));
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const B = `http://127.0.0.1:${s.address().port}`;
  const post = (p, body, headers = {}) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const get = p => fetch(B + p).then(r => r.json());
  return { post, get, B };
}
const staff = { Authorization: "Basic " + Buffer.from("staff:staff-test").toString("base64") };
const ann = { name: "Ann Lee", phone: "555-010-0199" };

test("pay at pickup: order goes to the kitchen, staff mark it paid, points awarded once", async () => {
  const { post, get, B } = await start(pickupPayments());
  const o = await (await post("/api/orders", { lines: [{ id: "m-salmon", qty: 2 }], customer: ann })).json();
  assert.equal(o.checkoutUrl, null);
  assert.equal(o.paymentsMode, "pickup");
  let st = await get(`/api/orders/status?id=${o.orderId}`);
  assert.equal(st.status, "pending_payment");
  assert.equal(st.payment, "pickup");
  assert.ok(st.readyAt, "pickup order has a ready time straight away");

  assert.equal((await post(`/api/admin/orders/paid?id=${o.orderId}`, {})).status, 401, "staff endpoint needs the password");
  const paid = await (await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff)).json();
  assert.equal(paid.status, "paid");
  assert.equal(paid.pointsEarned, 52);
  await post(`/api/admin/orders/paid?id=${o.orderId}`, {}, staff);
  assert.equal((await get("/api/loyalty?phone=5550100199")).points, 52, "marking paid twice doesn't double-award");

  // A forged return URL can't mark a pickup order paid.
  const o2 = await (await post("/api/orders", { lines: [{ id: "m-salmon", qty: 1 }], customer: ann })).json();
  await fetch(`${B}/order/return?order=${o2.orderId}&session=x`, { redirect: "manual" });
  assert.equal((await get(`/api/orders/status?id=${o2.orderId}`)).status, "pending_payment");
});

test("Stripe test mode: signed webhook marks the order paid; bad signature, wrong amount and live events are ignored", async () => {
  const saved = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = ["sk", "test", "FAKE0000000000000000"].join("_");
  const whsec = ["whsec", "FAKE", "for", "tests"].join("_");
  let n = 0;
  const fetchImpl = async () => new Response(JSON.stringify({ id: `cs_test_${++n}`, url: `https://checkout.stripe.com/c/pay/cs_test_${n}`, livemode: false }));
  const { post, get } = await start(stripePayments({ fetchImpl }), { webhookSecret: whsec });
  process.env.STRIPE_SECRET_KEY = saved;

  const o = await (await post("/api/orders", { lines: [{ id: "m-burger", qty: 2 }], customer: ann })).json();
  assert.match(o.checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
  const sign = (body, secret = whsec) => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`; };
  const event = (over = {}) => JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_test_1", payment_status: "paid", livemode: false, client_reference_id: o.orderId, amount_total: o.totalCents, ...over } } });

  assert.equal((await post("/api/stripe/webhook", event(), { "stripe-signature": sign(event(), "wrong") })).status, 400);
  assert.equal((await post("/api/stripe/webhook", event({ amount_total: 1 }), { "stripe-signature": sign(event({ amount_total: 1 })) })).status, 200);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "pending_payment", "wrong amount ignored");
  assert.equal((await post("/api/stripe/webhook", event({ livemode: true }), { "stripe-signature": sign(event({ livemode: true })) })).status, 200);
  assert.equal((await get(`/api/orders/status?id=${o.orderId}`)).status, "pending_payment", "live event ignored");

  assert.equal((await post("/api/stripe/webhook", event(), { "stripe-signature": sign(event()) })).status, 200);
  const st = await get(`/api/orders/status?id=${o.orderId}`);
  assert.equal(st.status, "paid");
  assert.equal(st.pointsEarned, 38);
  await post("/api/stripe/webhook", event(), { "stripe-signature": sign(event()) });
  assert.equal((await get("/api/loyalty?phone=5550100199")).points, 38, "replayed webhook doesn't double-award");
});

test("webhook route is closed when payments aren't Stripe", async () => {
  const { post } = await start(pickupPayments(), { webhookSecret: "x" });
  assert.equal((await post("/api/stripe/webhook", "{}", { "stripe-signature": "t=1,v1=00" })).status, 400);
});
