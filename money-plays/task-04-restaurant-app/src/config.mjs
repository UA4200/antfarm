// Loads and validates restaurant.json. Fails loudly so a broken config never serves.
import { readFileSync } from "node:fs";

const HEX = /^#[0-9a-f]{6}$/i;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateConfig(r) {
  const e = [];
  const need = (c, m) => { if (!c) e.push(m); };
  need(r && typeof r === "object", "config must be an object");
  if (!r || typeof r !== "object") return e;
  need(typeof r.name === "string" && r.name.trim(), "name is required");
  need(/^[a-z0-9-]+$/.test(r.slug || ""), "slug must be lowercase letters, digits, hyphens");
  need(/^\+\d{8,15}$/.test(r.phoneE164 || ""), "phoneE164 must look like +15550100142");
  need(/^[a-z]{3}$/.test(r.currency || ""), "currency must be a 3-letter ISO code like usd");
  need(typeof r.taxRate === "number" && r.taxRate >= 0 && r.taxRate < 0.5, "taxRate must be a number from 0 to 0.5");
  for (const k of ["primary", "accent", "ink", "paper"]) need(HEX.test(r.brand?.[k] || ""), `brand.${k} must be a 6-digit hex colour`);
  if (r.demo?.enabled !== false) need(r.demo?.preparedFor, "demo.preparedFor is required when demo mode is on");

  const ids = new Set();
  need(Array.isArray(r.menu) && r.menu.length, "menu needs at least one category");
  (r.menu || []).forEach((c, ci) => {
    need(c.category, `menu[${ci}].category is required`);
    (c.items || []).forEach((it, ii) => {
      const at = `menu[${ci}].items[${ii}]`;
      need(/^[a-z0-9-]+$/.test(it.id || ""), `${at}.id must be lowercase letters, digits, hyphens`);
      need(!ids.has(it.id), `${at}.id "${it.id}" is duplicated`);
      ids.add(it.id);
      need(it.name, `${at}.name is required`);
      need(Number.isInteger(it.priceCents) && it.priceCents > 0, `${at}.priceCents must be a positive whole number of cents`);
    });
  });

  if (r.booking?.enabled) {
    const b = r.booking;
    need(Number.isInteger(b.slotMinutes) && b.slotMinutes >= 15, "booking.slotMinutes must be a whole number >= 15");
    need(Number.isInteger(b.coversPerSlot) && b.coversPerSlot > 0, "booking.coversPerSlot must be > 0");
    need(Number.isInteger(b.maxPartySize) && b.maxPartySize > 0, "booking.maxPartySize must be > 0");
    need(Array.isArray(b.hours) && b.hours.length, "booking.hours needs at least one entry");
    (b.hours || []).forEach((h, i) => {
      need(Array.isArray(h.dow) && h.dow.every(d => Number.isInteger(d) && d >= 0 && d <= 6), `booking.hours[${i}].dow must be days 0-6 (0 = Sunday)`);
      need(HHMM.test(h.open || "") && HHMM.test(h.close || "") && h.open < h.close, `booking.hours[${i}] open/close must be HH:MM with open before close`);
    });
  }
  if (r.loyalty?.enabled) {
    const l = r.loyalty;
    need(typeof l.pointsPerDollar === "number" && l.pointsPerDollar >= 0, "loyalty.pointsPerDollar must be >= 0");
    (l.rewards || []).forEach((w, i) => {
      need(w.id && w.name, `loyalty.rewards[${i}] needs id and name`);
      need(Number.isInteger(w.points) && w.points > 0, `loyalty.rewards[${i}].points must be > 0`);
    });
  }
  return e;
}

export function loadConfig(path) {
  const r = JSON.parse(readFileSync(path, "utf8"));
  const errors = validateConfig(r);
  if (errors.length) {
    const err = new Error("restaurant config invalid:\n - " + errors.join("\n - "));
    err.errors = errors;
    throw err;
  }
  return r;
}

export function menuIndex(r) {
  const m = new Map();
  for (const c of r.menu) for (const it of c.items || []) m.set(it.id, it);
  return m;
}
