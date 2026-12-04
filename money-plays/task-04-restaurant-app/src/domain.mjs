// Pure business rules: order pricing, booking slots, loyalty points. No I/O, fully unit-tested.
import { menuIndex } from "./config.mjs";

export class UserError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// ---------- phone / contact ----------
export function normPhone(p) {
  const d = String(p || "").replace(/[^\d+]/g, "");
  const e164 = d.startsWith("+") ? d : d.length === 10 ? `+1${d}` : `+${d}`;
  if (!/^\+\d{8,15}$/.test(e164)) throw new UserError("Enter a valid phone number.");
  return e164;
}
const cleanName = n => {
  const s = String(n || "").trim().slice(0, 80);
  if (!s) throw new UserError("Name is required.");
  return s;
};
const cleanEmail = e => {
  const s = String(e || "").trim().slice(0, 120);
  if (s && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) throw new UserError("Email looks wrong.");
  return s;
};

// ---------- ordering ----------
// Prices always come from the server-side menu, never from the browser.
export function priceOrder(cfg, lines, { rewardId = null, points = 0 } = {}) {
  if (!cfg.ordering?.enabled) throw new UserError("Online ordering is off.", 403);
  if (!Array.isArray(lines) || !lines.length) throw new UserError("Your cart is empty.");
  const idx = menuIndex(cfg);
  const max = cfg.ordering.maxItemsPerLine || 20;
  const merged = new Map();
  for (const l of lines) {
    const it = idx.get(l?.id);
    if (!it) throw new UserError(`Unknown menu item: ${String(l?.id).slice(0, 40)}`);
    if (it.soldOut) throw new UserError(`${it.name} is sold out.`);
    const q = Number(l.qty);
    if (!Number.isInteger(q) || q < 1) throw new UserError(`Quantity for ${it.name} must be a whole number of 1 or more.`);
    merged.set(it.id, (merged.get(it.id) || 0) + q);
    if (merged.get(it.id) > max) throw new UserError(`Max ${max} of ${it.name} per order.`);
  }
  const items = [...merged].map(([id, qty]) => {
    const it = idx.get(id);
    return { id, name: it.name, qty, unitCents: it.priceCents, lineCents: it.priceCents * qty };
  });
  const subtotalCents = items.reduce((s, i) => s + i.lineCents, 0);
  if (subtotalCents < (cfg.ordering.minOrderCents || 0))
    throw new UserError(`Minimum order is ${fmt(cfg.ordering.minOrderCents, cfg.currency)}.`);
  let discountCents = 0, reward = null;
  if (rewardId) {
    reward = (cfg.loyalty?.rewards || []).find(r => r.id === rewardId);
    if (!cfg.loyalty?.enabled || !reward) throw new UserError("Unknown reward.");
    if (points < reward.points) throw new UserError(`You need ${reward.points} points for ${reward.name}.`);
    discountCents = Math.min(reward.discountCents || 0, subtotalCents);
  }
  const taxable = subtotalCents - discountCents;
  const taxCents = Math.round(taxable * cfg.taxRate);
  return { items, subtotalCents, discountCents, reward: reward && { id: reward.id, name: reward.name, points: reward.points }, taxCents, totalCents: taxable + taxCents, currency: cfg.currency };
}

export function validateCustomer(c) {
  return { name: cleanName(c?.name), phone: normPhone(c?.phone), email: cleanEmail(c?.email) };
}

export const fmt = (cents, cur = "usd") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: cur.toUpperCase() }).format(cents / 100);

// ---------- loyalty ----------
export function pointsEarned(cfg, order) {
  if (!cfg.loyalty?.enabled) return 0;
  // Points on what the guest actually paid before tax.
  return Math.floor(((order.subtotalCents - order.discountCents) / 100) * cfg.loyalty.pointsPerDollar);
}

// ---------- booking ----------
const toMin = hhmm => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function localNow(tz, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function dow(date) { return new Date(`${date}T12:00:00Z`).getUTCDay(); }
function addDays(date, n) { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// Every bookable start time for a date. The last seating starts one slot before close.
export function slotsFor(cfg, date) {
  const b = cfg.booking;
  const out = [];
  for (const h of b.hours) {
    if (!h.dow.includes(dow(date))) continue;
    for (let m = toMin(h.open); m + b.slotMinutes <= toMin(h.close); m += b.slotMinutes) out.push(toHHMM(m));
  }
  return [...new Set(out)].sort();
}

export function availability(cfg, date, existing, now = new Date()) {
  if (!cfg.booking?.enabled) throw new UserError("Online booking is off.", 403);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || isNaN(Date.parse(date))) throw new UserError("Pick a valid date.");
  const ln = localNow(cfg.timezone || "UTC", now);
  if (date < ln.date) throw new UserError("That date has passed.");
  if (date > addDays(ln.date, cfg.booking.daysAhead || 30)) throw new UserError(`Bookings open ${cfg.booking.daysAhead} days ahead.`);
  const taken = new Map();
  for (const r of existing) if (r.date === date && r.status !== "cancelled") taken.set(r.time, (taken.get(r.time) || 0) + r.partySize);
  return slotsFor(cfg, date)
    .filter(t => date > ln.date || toMin(t) > ln.minutes + 30) // same-day: at least 30 minutes' notice
    .map(t => ({ time: t, coversLeft: Math.max(0, cfg.booking.coversPerSlot - (taken.get(t) || 0)) }));
}

export function checkBooking(cfg, req, existing, now = new Date()) {
  const partySize = Number(req?.partySize);
  if (!Number.isInteger(partySize) || partySize < 1) throw new UserError("Party size must be at least 1.");
  if (partySize > cfg.booking.maxPartySize) throw new UserError(`For parties over ${cfg.booking.maxPartySize}, please call us.`);
  const slots = availability(cfg, req.date, existing, now);
  const slot = slots.find(s => s.time === req.time);
  if (!slot) throw new UserError("That time is not available.");
  if (slot.coversLeft < partySize) throw new UserError("That time is full. Try another slot.", 409);
  return { date: req.date, time: req.time, partySize, notes: String(req.notes || "").slice(0, 300), ...validateCustomer(req) };
}
