// Storage adapters. Same interface for both:
//   listBookings(date) · createBooking(b) · createOrder(o) · getOrder(id) · listOrders(date) · updateOrder(id, patch)
//   getMember(phone) · addPoints(phone, name, delta, reason, ref) · ledger(phone)
// "mock" (default): a local JSON file. No account, no network, $0.
// "airtable": Airtable REST API. Only used when STORE=airtable AND both env vars are set. The token is
// read from the environment at call time and never logged, stored, or returned.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export const newId = p => `${p}_${randomBytes(6).toString("hex")}`;

// One write at a time inside this process, so two guests can't book the last table at once.
export function mutex() {
  let tail = Promise.resolve();
  return fn => { const run = tail.then(fn, fn); tail = run.catch(() => {}); return run; };
}

export function mockStore(file) {
  const empty = { orders: [], bookings: [], members: [], ledger: [] };
  const load = () => existsSync(file) ? { ...empty, ...JSON.parse(readFileSync(file, "utf8")) } : structuredClone(empty);
  const save = db => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + ".tmp", JSON.stringify(db, null, 2)); renameSync(file + ".tmp", file); };
  const now = () => new Date().toISOString();
  return {
    kind: "mock",
    async listBookings(date) { return load().bookings.filter(b => b.date === date); },
    async createBooking(b) { const db = load(); const r = { id: newId("bk"), status: "confirmed", createdAt: now(), ...b }; db.bookings.push(r); save(db); return r; },
    async createOrder(o) { const db = load(); const r = { id: newId("ord"), createdAt: now(), ...o }; db.orders.push(r); save(db); return r; },
    async getOrder(id) { return load().orders.find(o => o.id === id) || null; },
    async listOrders(date) { return load().orders.filter(o => (o.createdAt || "").slice(0, 10) === date); },
    async updateOrder(id, patch) { const db = load(); const o = db.orders.find(x => x.id === id); if (!o) return null; Object.assign(o, patch, { updatedAt: now() }); save(db); return o; },
    async getMember(phone) { return load().members.find(m => m.phone === phone) || null; },
    async addPoints(phone, name, delta, reason, ref) {
      const db = load();
      let m = db.members.find(x => x.phone === phone);
      if (!m) { m = { phone, name, points: 0, joinedAt: now() }; db.members.push(m); }
      if (name && !m.name) m.name = name;
      if (m.points + delta < 0) throw Object.assign(new Error("Not enough points."), { status: 409 });
      m.points += delta;
      db.ledger.push({ id: newId("pt"), phone, delta, reason, ref, at: now() });
      save(db);
      return m;
    },
    async ledger(phone) { return load().ledger.filter(l => l.phone === phone); },
  };
}

// ---------- Airtable ----------
// Table and field names are in airtable/SCHEMA.md. Free-plan limits apply (records per base, API calls
// per month), so this adapter is for a pilot. Check current limits before quoting a client.
export function airtableStore({ baseId = process.env.AIRTABLE_BASE_ID, fetchImpl = globalThis.fetch } = {}) {
  if (!process.env.AIRTABLE_TOKEN || !baseId) throw new Error("STORE=airtable needs AIRTABLE_TOKEN and AIRTABLE_BASE_ID in the environment");
  if (!/^app[A-Za-z0-9]{14}$/.test(baseId)) throw new Error("AIRTABLE_BASE_ID should look like app + 14 characters");
  const api = async (method, path, body) => {
    const res = await fetchImpl(`https://api.airtable.com/v0/${baseId}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${process.env.AIRTABLE_TOKEN}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Airtable ${method} ${path.split("?")[0]} failed: ${res.status} ${j?.error?.type || ""}`);
    return j;
  };
  const q = s => String(s).replace(/'/g, "\\'");
  const find = async (table, formula) => (await api("GET", `${encodeURIComponent(table)}?filterByFormula=${encodeURIComponent(formula)}&pageSize=100`)).records || [];
  const flat = r => r && { airtableId: r.id, ...r.fields };
  const JSONF = ["items", "customer", "reward"];
  const toFields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSONF.includes(k) && v != null ? JSON.stringify(v) : v]));
  const fromFields = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSONF.includes(k) && typeof v === "string" ? JSON.parse(v) : v]));
  const create = async (table, fields) => flat((await api("POST", encodeURIComponent(table), { records: [{ fields }], typecast: true })).records[0]);
  return {
    kind: "airtable",
    async listBookings(date) { return (await find("Bookings", `{date}='${q(date)}'`)).map(flat); },
    async createBooking(b) { return create("Bookings", { id: newId("bk"), status: "confirmed", createdAt: new Date().toISOString(), ...b }); },
    async createOrder(o) { return fromFields(await create("Orders", toFields({ id: newId("ord"), createdAt: new Date().toISOString(), ...o }))); },
    async getOrder(id) { const [r] = await find("Orders", `{id}='${q(id)}'`); return r ? fromFields(flat(r)) : null; },
    async listOrders(date) { return (await find("Orders", `LEFT({createdAt},10)='${q(date)}'`)).map(r => fromFields(flat(r))); },
    async updateOrder(id, patch) {
      const [r] = await find("Orders", `{id}='${q(id)}'`);
      if (!r) return null;
      const j = await api("PATCH", "Orders", { records: [{ id: r.id, fields: toFields({ ...patch, updatedAt: new Date().toISOString() }) }], typecast: true });
      return fromFields(flat(j.records[0]));
    },
    async getMember(phone) { const [r] = await find("Members", `{phone}='${q(phone)}'`); return flat(r) || null; },
    async addPoints(phone, name, delta, reason, ref) {
      const [r] = await find("Members", `{phone}='${q(phone)}'`);
      const current = r?.fields?.points || 0;
      if (current + delta < 0) throw Object.assign(new Error("Not enough points."), { status: 409 });
      let m;
      if (r) m = flat((await api("PATCH", "Members", { records: [{ id: r.id, fields: { points: current + delta } }] })).records[0]);
      else m = await create("Members", { phone, name, points: delta, joinedAt: new Date().toISOString() });
      await create("PointsLedger", { id: newId("pt"), phone, delta, reason, ref, at: new Date().toISOString() });
      return m;
    },
    async ledger(phone) { return (await find("PointsLedger", `{phone}='${q(phone)}'`)).map(flat); },
  };
}

export function makeStore(env = process.env, dataFile) {
  return env.STORE === "airtable" ? airtableStore() : mockStore(dataFile);
}
