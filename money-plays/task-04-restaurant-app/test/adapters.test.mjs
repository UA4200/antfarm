// Stripe and Airtable adapters, tested against a fake fetch. No network, no account, no real key.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTestKey, stripePayments, makePayments } from "../src/payments.mjs";
import { airtableStore, makeStore } from "../src/store.mjs";

const saved = { ...process.env };
afterEach(() => { for (const k of ["STRIPE_SECRET_KEY", "AIRTABLE_TOKEN", "AIRTABLE_BASE_ID", "PAYMENTS", "STORE"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

// Fake values built at runtime so no key-shaped string sits in the repo.
const fakeKey = mode => ["sk", mode, "FAKE0000000000000000"].join("_");

test("defaults are mock and offline", () => {
  assert.equal(makePayments({}).kind, "mock");
  assert.equal(makeStore({}, "/tmp/t04-unused.json").kind, "mock");
});

test("live Stripe keys are refused; only test keys pass", () => {
  assert.throws(() => assertTestKey(fakeKey("live")), /LIVE/);
  assert.throws(() => assertTestKey(["rk", "live", "x"].join("_")), /LIVE/);
  assert.throws(() => assertTestKey("pk_test_abc"), /test-mode key/);
  assert.throws(() => assertTestKey(undefined), /needs STRIPE_SECRET_KEY/);
  assert.doesNotThrow(() => assertTestKey(fakeKey("test")));
  process.env.STRIPE_SECRET_KEY = fakeKey("live");
  assert.throws(() => stripePayments(), /LIVE/);
});

const order = { id: "ord_abc", currency: "usd", items: [{ name: "Harbor burger", unitCents: 1900, qty: 2 }], subtotalCents: 3800, discountCents: 0, taxCents: 333, totalCents: 4133 };

test("Stripe checkout: form-encoded line items, test-mode session, verify by amount + order", async () => {
  process.env.STRIPE_SECRET_KEY = fakeKey("test");
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") return new Response(JSON.stringify({ id: "cs_test_123", url: "https://checkout.stripe.com/c/pay/cs_test_123", livemode: false }), { status: 200 });
    return new Response(JSON.stringify({ id: "cs_test_123", payment_status: "paid", livemode: false, client_reference_id: "ord_abc", amount_total: 4133 }), { status: 200 });
  };
  const p = stripePayments({ fetchImpl });
  const s = await p.createCheckout(order, "http://127.0.0.1:8094");
  assert.equal(s.sessionId, "cs_test_123");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(calls[0].url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "1900");
  assert.equal(body.get("line_items[0][quantity]"), "2");
  assert.equal(body.get("line_items[1][price_data][product_data][name]"), "Sales tax");
  assert.equal(body.get("client_reference_id"), "ord_abc");
  assert.ok(body.get("success_url").includes("{CHECKOUT_SESSION_ID}"));
  assert.equal(await p.isPaid("cs_test_123", order), true);
  assert.equal(await p.isPaid("cs_test_123", { ...order, totalCents: 1 }), false, "amount mismatch is not paid");
  assert.equal(await p.isPaid("cs_live_123", order), false, "non-test session id is never trusted");
});

test("Stripe: a live-mode session response stops the order", async () => {
  process.env.STRIPE_SECRET_KEY = fakeKey("test");
  const p = stripePayments({ fetchImpl: async () => new Response(JSON.stringify({ id: "cs_live_1", url: "x", livemode: true })) });
  await assert.rejects(p.createCheckout(order, "http://x"), /live-mode/);
});

test("Stripe errors don't leak the key", async () => {
  process.env.STRIPE_SECRET_KEY = fakeKey("test");
  const p = stripePayments({ fetchImpl: async () => new Response(JSON.stringify({ error: { type: "invalid_request_error" } }), { status: 401 }) });
  await assert.rejects(p.createCheckout(order, "http://x"), e => !e.message.includes(process.env.STRIPE_SECRET_KEY) && /401/.test(e.message));
});

test("Airtable store: needs env, builds filter formulas, keeps points from going negative", async () => {
  assert.throws(() => airtableStore(), /AIRTABLE_TOKEN/);
  process.env.AIRTABLE_TOKEN = "fake-token-for-tests";
  assert.throws(() => airtableStore({ baseId: "nope" }), /AIRTABLE_BASE_ID/);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: decodeURIComponent(url), init });
    if (url.includes("Members?filterByFormula")) return new Response(JSON.stringify({ records: [{ id: "rec1", fields: { phone: "+15550100199", points: 30 } }] }));
    return new Response(JSON.stringify({ records: [{ id: "rec2", fields: JSON.parse(init.body || "{}").records?.[0]?.fields || {} }] }));
  };
  const s = airtableStore({ baseId: "appABCDEFGHIJKLMN", fetchImpl });
  assert.equal((await s.getMember("+15550100199")).points, 30);
  assert.ok(calls[0].url.includes("{phone}='+15550100199'"));
  assert.equal(calls[0].init.headers.Authorization, "Bearer fake-token-for-tests");
  await assert.rejects(s.addPoints("+15550100199", "Ann", -100, "redeem", "ord"), /Not enough points/);
  await s.addPoints("+15550100199", "Ann", 10, "order", "ord");
  const patch = calls.find(c => c.init.method === "PATCH");
  assert.equal(JSON.parse(patch.init.body).records[0].fields.points, 40);
  assert.ok(calls.some(c => c.url.includes("/PointsLedger") && c.init.method === "POST"));
  await s.getOrder("x' OR 1=1 OR '");
  assert.ok(calls.at(-1).url.includes("{id}='x\\' OR 1=1 OR \\''"), "quotes are escaped in formulas");
});
