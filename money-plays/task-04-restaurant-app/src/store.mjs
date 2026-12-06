// Storage adapters. Same interface for both:
//   listBookings(date) · createBooking(b) · getOrder(id) · listOrders(date)
//   createOrder(o, entries) · transition(id, fromStatus, patch, entries) · updateOrder(id, patch)
//   getMember(phone) · addPoints(phone, name, delta, reason, ref, key) · ledger(phone)
//
// Points only move through ledger entries, and every entry has a fixed id (its idempotency key, e.g.
// "pt_<order>_earn"). An entry whose id is already in the ledger is skipped, so replaying a settlement,
// or retrying one that died half-way, never moves points twice. An entry can carry `requires: <id>`:
// it is then applied only if that other entry exists (used to release a reward hold that was placed).
//
// "mock" (default): a local JSON file. Each createOrder/transition is one file write (temp file + rename),
// so an order change and its ledger entries land together or not at all. No account, no network, $0.
// "airtable": Airtable REST API. Only used when STORE=airtable AND both env vars are set. The token is
// read from the environment at call time and never logged, stored, or returned. Airtable has no
// multi-table transaction, so a transition writes the ledger entries first and the order last, and a
// member's balance is always recomputed from the ledger. A retry after a failure finishes the job.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export const newId = p => `${p}_${randomBytes(6).toString("hex")}`;
const notEnough = () => Object.assign(new Error("Not enough points."), { status: 409 });

// One write at a time inside this process, so two guests can't book the last table or spend the same
// points at once. Run one app process per restaurant.
export function mutex() {
  let tail = Promise.resolve();
  return fn => { const run = tail.then(fn, fn); tail = run.catch(() => {}); return run; };
}

export function mockStore(file) {
  const empty = { orders: [], bookings: [], members: [], ledger: [] };
  const load = () => existsSync(file) ? { ...empty, ...JSON.parse(readFileSync(file, "utf8")) } : structuredClone(empty);
  const save = db => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + ".tmp", JSON.stringify(db, null, 2)); renameSync(file + ".tmp", file); };
  const now = () => new Date().toISOString();
  // Apply entries to the in-memory copy. Throws before anything is saved if a balance would go negative.
  const apply = (db, entries = []) => {
    for (const e of entries) {
      if (db.ledger.some(l => l.id === e.id)) continue;
      if (e.requires && !db.ledger.some(l => l.id === e.requires)) continue;
      let m = db.members.find(x => x.phone === e.phone);
      if (!m) { m = { phone: e.phone, name: e.name, points: 0, joinedAt: now() }; db.members.push(m); }
      if (e.name && !m.name) m.name = e.name;
      if (m.points + e.delta < 0) throw notEnough();
      m.points += e.delta;
      db.ledger.push({ id: e.id, phone: e.phone, delta: e.delta, reason: e.reason, ref: e.ref ?? null, at: now() });
    }
  };
  return {
    kind: "mock",
    async listBookings(date) { return load().bookings.filter(b => b.date === date); },
    async createBooking(b) { const db = load(); const r = { id: newId("bk"), status: "confirmed", createdAt: now(), ...b }; db.bookings.push(r); save(db); return r; },
    async createOrder(o, entries = []) { const db = load(); const r = { id: newId("ord"), createdAt: now(), ...o }; apply(db, entries); db.orders.push(r); save(db); return r; },
    async getOrder(id) { return load().orders.find(o => o.id === id) || null; },
    async listOrders(date) { return load().orders.filter(o => (o.createdAt || "").slice(0, 10) === date); },
    async updateOrder(id, patch) { const db = load(); const o = db.orders.find(x => x.id === id); if (!o) return null; Object.assign(o, patch, { updatedAt: now() }); save(db); return o; },
    async transition(id, from, patch, entries = []) {
      const db = load(); const o = db.orders.find(x => x.id === id);
      if (!o || o.status !== from) return o || null;
      apply(db, entries); Object.assign(o, patch, { updatedAt: now() }); save(db); return o;
    },
    async getMember(phone) { return load().members.find(m => m.phone === phone) || null; },
    async addPoints(phone, name, delta, reason, ref, key = newId("pt")) {
      const db = load(); apply(db, [{ id: key, phone, name, delta, reason, ref }]); save(db);
      return db.members.find(m => m.phone === phone);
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
  const find = async (table, formula) => {
    const out = []; let offset = "";
    do {
      const j = await api("GET", `${encodeURIComponent(table)}?filterByFormula=${encodeURIComponent(formula)}&pageSize=100${offset ? `&offset=${encodeURIComponent(offset)}` : ""}`);
      out.push(...(j.records || [])); offset = j.offset || "";
    } while (offset);
    return out;
  };
  const flat = r => r && { airtableId: r.id, ...r.fields };
  const JSONF = ["items", "customer", "reward"];
  const toFields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSONF.includes(k) && v != null ? JSON.stringify(v) : v]));
  const fromFields = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSONF.includes(k) && typeof v === "string" ? JSON.parse(v) : v]));
  const create = async (table, fields) => flat((await api("POST", encodeURIComponent(table), { records: [{ fields }], typecast: true })).records[0]);
  const hasEntry = async id => (await find("PointsLedger", `{id}='${q(id)}'`)).length > 0;
  const balance = async phone => (await find("PointsLedger", `{phone}='${q(phone)}'`)).reduce((s, r) => s + (r.fields.delta || 0), 0);
  // Members.points is a cached copy of the ledger total; rewriting it from the ledger repairs a crash
  // between the ledger write and the member write.
  const syncMember = async (phone, name) => {
    const pts = await balance(phone);
    const [r] = await find("Members", `{phone}='${q(phone)}'`);
    if (r) return flat((await api("PATCH", "Members", { records: [{ id: r.id, fields: { points: pts, ...(name && !r.fields.name ? { name } : {}) } }] })).records[0]);
    return create("Members", { phone, name, points: pts, joinedAt: new Date().toISOString() });
  };
  const apply = async (entries = []) => {
    // Check every new spend first, so a refused order writes nothing.
    for (const e of entries) if (e.delta < 0 && !(await hasEntry(e.id)) && (await balance(e.phone)) + e.delta < 0) throw notEnough();
    const touched = new Map();
    for (const e of entries) {
      if (e.requires && !(await hasEntry(e.requires))) continue;
      if (!(await hasEntry(e.id))) await create("PointsLedger", { id: e.id, phone: e.phone, delta: e.delta, reason: e.reason, ref: e.ref ?? "", at: new Date().toISOString() });
      touched.set(e.phone, e.name);
    }
    let m = null;
    for (const [phone, name] of touched) m = await syncMember(phone, name);
    return m;
  };
  const getOrderRec = async id => (await find("Orders", `{id}='${q(id)}'`))[0];
  const patchOrder = async (rec, patch) => fromFields(flat((await api("PATCH", "Orders", { records: [{ id: rec.id, fields: toFields({ ...patch, updatedAt: new Date().toISOString() }) }], typecast: true })).records[0]));
  return {
    kind: "airtable",
    async listBookings(date) { return (await find("Bookings", `{date}='${q(date)}'`)).map(flat); },
    async createBooking(b) { return create("Bookings", { id: newId("bk"), status: "confirmed", createdAt: new Date().toISOString(), ...b }); },
    async createOrder(o, entries = []) {
      // Order first, then its hold. If a write fails after the order exists, the app cancels the order
      // as failed, which releases the hold if it was written. If the process dies in between, settling
      // the order writes the hold (same fixed id) and cancelling has nothing to release.
      for (const e of entries) if (e.delta < 0 && (await balance(e.phone)) + e.delta < 0) throw notEnough();
      const rec = await create("Orders", toFields({ id: newId("ord"), createdAt: new Date().toISOString(), ...o }));
      await apply(entries);
      return fromFields(rec);
    },
    async getOrder(id) { const r = await getOrderRec(id); return r ? fromFields(flat(r)) : null; },
    async listOrders(date) { return (await find("Orders", `LEFT({createdAt},10)='${q(date)}'`)).map(r => fromFields(flat(r))); },
    async updateOrder(id, patch) { const r = await getOrderRec(id); return r ? patchOrder(r, patch) : null; },
    async transition(id, from, patch, entries = []) {
      const r = await getOrderRec(id);
      if (!r) return null;
      if (r.fields.status !== from) return fromFields(flat(r));
      await apply(entries); // ledger first, order last: a retry sees the order still in `from` and finishes
      return patchOrder(r, patch);
    },
    async getMember(phone) { const [r] = await find("Members", `{phone}='${q(phone)}'`); return flat(r) || null; },
    async addPoints(phone, name, delta, reason, ref, key = newId("pt")) { return apply([{ id: key, phone, name, delta, reason, ref }]); },
    async ledger(phone) { return (await find("PointsLedger", `{phone}='${q(phone)}'`)).map(flat); },
  };
}

export function makeStore(env = process.env, dataFile) {
  return env.STORE === "airtable" ? airtableStore() : mockStore(dataFile);
}
