// End-to-end over HTTP with the mock store and mock payments: order -> pay -> points -> redeem, booking, admin.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { mockStore } from "../src/store.mjs";
import { mockPayments } from "../src/payments.mjs";
import { createApp } from "../src/app.mjs";

const cfg = loadConfig(new URL("../restaurant.example.json", import.meta.url).pathname);
const NOW = new Date("2026-12-03T21:00:00Z");
const dataFile = join(mkdtempSync(join(tmpdir(), "t04-")), "store.json");
let server, B;
before(async () => {
  server = http.createServer(createApp(cfg, { store: mockStore(dataFile), payments: mockPayments(), baseUrl: "", adminPassword: "staff-test", now: () => NOW, postsPerMinute: 1000 }));
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  B = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = p => fetch(B + p, { redirect: "manual" });
const ann = { name: "Ann Lee", phone: "555-010-0199" };

test("home page: demo banner, noindex, Restaurant JSON-LD with menu, CSP", async () => {
  const r = await get("/");
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /Demo preview prepared for Harbor Street Kitchen/);
  assert.match(html, /name="robots" content="noindex/);
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.equal(ld["@type"], "Restaurant");
  assert.equal(ld.hasMenu.hasMenuSection.length, 3);
  assert.equal(ld.acceptsReservations, true);
  assert.match(await (await get("/robots.txt")).text(), /Disallow: \//);
  assert.match(await (await get("/brand.css")).text(), /--primary:#9b2c1f/);
});

test("public config never exposes backend secrets", async () => {
  const c = await (await get("/api/config")).json();
  assert.deepEqual(c.backends, { payments: "mock", paymentsTestMode: true, store: "mock" });
  assert.ok(!JSON.stringify(c).match(/token|secret|sk_/i));
});

test("full order loop: join -> order -> mock pay -> points -> redeem reward", async () => {
  const j = await (await post("/api/loyalty/join", ann)).json();
  assert.deepEqual(j, { joined: true, points: 25 });
  assert.equal((await (await post("/api/loyalty/join", ann)).json()).joined, false, "join is idempotent");

  // Order 1: 3 short ribs = $87 -> 87 points
  let r = await post("/api/orders", { lines: [{ id: "m-short-rib", qty: 3 }], customer: ann });
  assert.equal(r.status, 201);
  const o1 = await r.json();
  assert.match(o1.checkoutUrl, /^\/pay\/mock\?order=ord_/);
  assert.equal((await (await get(`/api/orders/status?id=${o1.orderId}`)).json()).status, "pending_payment");

  // A forged return without paying does nothing.
  await get(`/order/return?order=${o1.orderId}&session=mock_cs_${o1.orderId}`);
  assert.equal((await (await get(`/api/orders/status?id=${o1.orderId}`)).json()).status, "pending_payment");

  const page = await (await get(o1.checkoutUrl)).text();
  assert.match(page, /Mock checkout/);
  r = await fetch(B + "/pay/mock", { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `order=${o1.orderId}&session=mock_cs_${o1.orderId}` });
  assert.equal(r.status, 303);
  r = await get(r.headers.get("location"));
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), `/?order=${o1.orderId}#status`);
  const st = await (await get(`/api/orders/status?id=${o1.orderId}`)).json();
  assert.equal(st.status, "paid");
  assert.equal(st.pointsEarned, 87);
  assert.ok(st.readyAt);

  // Replaying the return URL must not award points twice.
  await get(`/order/return?order=${o1.orderId}&session=mock_cs_${o1.orderId}`);
  let pts = await (await get("/api/loyalty?phone=5550100199")).json();
  assert.equal(pts.points, 25 + 87);
  assert.equal(pts.rewards.find(x => x.id === "r-5off").unlocked, true);

  // Order 2 redeems $5 off: 112 - 100 + floor((19-5)) = 26
  r = await post("/api/orders", { lines: [{ id: "m-burger", qty: 1 }], customer: ann, rewardId: "r-5off" });
  const o2 = await r.json();
  assert.equal(o2.totalCents, 1400 + Math.round(1400 * 0.0875));
  await fetch(B + "/pay/mock", { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `order=${o2.orderId}&session=mock_cs_${o2.orderId}` });
  await get(`/order/return?order=${o2.orderId}&session=mock_cs_${o2.orderId}`);
  pts = await (await get("/api/loyalty?phone=5550100199")).json();
  assert.equal(pts.points, 112 - 100 + 14);

  // Not enough points for $15 off now.
  r = await post("/api/orders", { lines: [{ id: "m-burger", qty: 1 }], customer: ann, rewardId: "r-15off" });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /need 250 points/);
});

test("order validation errors are clear 4xx, not 500", async () => {
  const r1 = await post("/api/orders", { lines: [{ id: "m-burger", qty: 1 }], customer: { name: "", phone: "1" } });
  assert.equal(r1.status, 400);
  const r2 = await fetch(B + "/api/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
  assert.equal(r2.status, 400);
  const r3 = await post("/api/orders", { lines: [{ id: "d-sorbet", qty: 1 }], customer: ann });
  assert.match((await r3.json()).error, /sold out/);
  assert.equal((await get("/api/orders/status?id=nope")).status, 404);
});

test("booking: slots, confirm, capacity enforced across bookings", async () => {
  const a = await (await get("/api/availability?date=2026-12-04")).json();
  assert.equal(a.slots[0].time, "17:00");
  let r = await post("/api/bookings", { date: "2026-12-04", time: "19:00", partySize: 8, ...ann });
  assert.equal(r.status, 201);
  for (let i = 0; i < 2; i++) assert.equal((await post("/api/bookings", { date: "2026-12-04", time: "19:00", partySize: 8, ...ann })).status, 201);
  r = await post("/api/bookings", { date: "2026-12-04", time: "19:00", partySize: 1, ...ann });
  assert.equal(r.status, 409);
  const after = await (await get("/api/availability?date=2026-12-04")).json();
  assert.equal(after.slots.find(s => s.time === "19:00").coversLeft, 0);
  assert.equal((await post("/api/bookings", { date: "2026-12-07", time: "19:00", partySize: 2, ...ann })).status, 400);
});

test("concurrent bookings for the last seats don't overbook", async () => {
  // 2026-12-05 18:00 has 24 covers. Fire 4 parties of 8 at once: exactly 3 succeed.
  const rs = await Promise.all([1, 2, 3, 4].map(() => post("/api/bookings", { date: "2026-12-05", time: "18:00", partySize: 8, ...ann })));
  assert.deepEqual(rs.map(r => r.status).sort(), [201, 201, 201, 409]);
});

test("staff view needs the admin password", async () => {
  assert.equal((await get("/api/admin/day?date=2026-12-04")).status, 401);
  const r = await fetch(`${B}/api/admin/day?date=2026-12-04`, { headers: { Authorization: "Basic " + Buffer.from("staff:staff-test").toString("base64") } });
  const d = await r.json();
  assert.equal(d.bookings.length, 3);
});

test("data lands in the store file", () => {
  const db = JSON.parse(readFileSync(dataFile, "utf8"));
  assert.ok(db.orders.length >= 2 && db.bookings.length >= 3 && db.members.length === 1 && db.ledger.length >= 4);
});
