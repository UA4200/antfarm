import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateConfig } from "../src/config.mjs";
import { priceOrder, pointsEarned, availability, checkBooking, slotsFor, normPhone } from "../src/domain.mjs";

const cfg = JSON.parse(readFileSync(new URL("../restaurant.example.json", import.meta.url)));
// Thursday 2026-12-03 15:00 in Chicago (21:00 UTC). Friday is 2026-12-04, Monday 2026-12-07 (closed).
const NOW = new Date("2026-12-03T21:00:00Z");

test("example config is valid", () => assert.deepEqual(validateConfig(cfg), []));

test("config validation lists every bad field", () => {
  const bad = structuredClone(cfg);
  bad.phoneE164 = "555"; bad.brand.primary = "red"; bad.menu[0].items[1].id = bad.menu[0].items[0].id; bad.menu[0].items[2].priceCents = 7.5;
  const e = validateConfig(bad);
  assert.ok(e.some(x => x.includes("phoneE164")));
  assert.ok(e.some(x => x.includes("brand.primary")));
  assert.ok(e.some(x => x.includes("duplicated")));
  assert.ok(e.some(x => x.includes("priceCents")));
});

test("prices come from the server menu, merges duplicate lines, adds tax", () => {
  const q = priceOrder(cfg, [{ id: "m-burger", qty: 1, priceCents: 1 }, { id: "m-burger", qty: 1 }, { id: "s-soup", qty: 1 }]);
  assert.equal(q.items.length, 2);
  assert.equal(q.subtotalCents, 1900 * 2 + 800);
  assert.equal(q.taxCents, Math.round(4600 * 0.0875));
  assert.equal(q.totalCents, 4600 + q.taxCents);
});

test("order rejects unknown, sold-out, bad qty, too many, under minimum", () => {
  assert.throws(() => priceOrder(cfg, [{ id: "nope", qty: 1 }]), /Unknown/);
  assert.throws(() => priceOrder(cfg, [{ id: "d-sorbet", qty: 1 }]), /sold out/);
  assert.throws(() => priceOrder(cfg, [{ id: "m-burger", qty: 0 }]), /whole number/);
  assert.throws(() => priceOrder(cfg, [{ id: "m-burger", qty: 1.5 }]), /whole number/);
  assert.throws(() => priceOrder(cfg, [{ id: "m-burger", qty: 21 }]), /Max 20/);
  assert.throws(() => priceOrder(cfg, [{ id: "d-sorbet-x", qty: 1 }]), /Unknown/);
  assert.throws(() => priceOrder(cfg, [{ id: "s-soup", qty: 1 }]), /Minimum order/);
  assert.throws(() => priceOrder(cfg, []), /empty/);
});

test("rewards need enough points and never discount below zero", () => {
  assert.throws(() => priceOrder(cfg, [{ id: "m-burger", qty: 1 }], { rewardId: "r-5off", points: 99 }), /need 100 points/);
  const q = priceOrder(cfg, [{ id: "m-burger", qty: 1 }], { rewardId: "r-15off", points: 300 });
  assert.equal(q.discountCents, 1500);
  assert.equal(q.taxCents, Math.round(400 * 0.0875));
  const dessert = priceOrder(cfg, [{ id: "m-burger", qty: 1 }], { rewardId: "r-dessert", points: 80 });
  assert.equal(dessert.discountCents, 0);
  assert.equal(dessert.reward.id, "r-dessert");
});

test("points are earned on the pre-tax amount actually paid", () => {
  const q = priceOrder(cfg, [{ id: "m-short-rib", qty: 2 }], { rewardId: "r-5off", points: 100 });
  assert.equal(pointsEarned(cfg, q), Math.floor((5800 - 500) / 100));
});

test("slots respect opening hours; last seating one slot before close", () => {
  const fri = slotsFor(cfg, "2026-12-04");
  assert.equal(fri[0], "17:00");
  assert.equal(fri.at(-1), "22:00");
  assert.deepEqual(slotsFor(cfg, "2026-12-07"), []); // Monday closed
});

test("availability: no past dates, horizon, same-day notice, capacity", () => {
  assert.throws(() => availability(cfg, "2026-12-02", [], NOW), /passed/);
  assert.throws(() => availability(cfg, "2027-03-01", [], NOW), /days ahead/);
  const late = new Date("2026-12-04T03:00:00Z"); // Thu 21:00 Chicago: only 21:00 left, but it's within 30 min
  assert.deepEqual(availability(cfg, "2026-12-03", [], late), []);
  const s = availability(cfg, "2026-12-04", [{ date: "2026-12-04", time: "19:00", partySize: 20 }, { date: "2026-12-04", time: "19:00", partySize: 4, status: "cancelled" }], NOW);
  assert.equal(s.find(x => x.time === "19:00").coversLeft, 4);
});

test("booking: party limits, full slot, closed day, valid contact", () => {
  const base = { date: "2026-12-04", time: "19:00", partySize: 2, name: "Ann", phone: "(555) 010-0199" };
  assert.equal(checkBooking(cfg, base, [], NOW).phone, "+15550100199");
  assert.throws(() => checkBooking(cfg, { ...base, partySize: 9 }, [], NOW), /call us/);
  assert.throws(() => checkBooking(cfg, { ...base, partySize: 0 }, [], NOW), /at least 1/);
  assert.throws(() => checkBooking(cfg, base, [{ date: "2026-12-04", time: "19:00", partySize: 23 }], NOW), /full/);
  assert.throws(() => checkBooking(cfg, { ...base, date: "2026-12-07" }, [], NOW), /not available/);
  assert.throws(() => checkBooking(cfg, { ...base, phone: "12" }, [], NOW), /phone/);
});

test("phone normalisation", () => {
  assert.equal(normPhone("555-010-0199"), "+15550100199");
  assert.equal(normPhone("+44 20 7946 0958"), "+442079460958");
});
