// Storage adapters for the restaurant app. Zero deps.
//   local    (default): data/store.json on disk. For demos and tests.
//   airtable (opt-in):  Airtable REST API, used when AIRTABLE_TOKEN and AIRTABLE_BASE_ID are set in the environment.
// Both expose the same async interface. Table and field names are in AIRTABLE-SCHEMA.md.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export function localStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  const load = () => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { orders: {}, bookings: [], customers: {} };
  let db = load();
  const save = () => { writeFileSync(path + ".tmp", JSON.stringify(db, null, 2)); renameSync(path + ".tmp", path); };
  return {
    kind: "local",
    async createOrder(o) { db.orders[o.id] = o; save(); return o; },
    async getOrder(id) { return db.orders[id] || null; },
    async updateOrder(id, patch) { if (!db.orders[id]) return null; Object.assign(db.orders[id], patch); save(); return db.orders[id]; },
    async seatsBooked(date, time) { return db.bookings.filter(b => b.date === date && b.time === time && b.status !== "cancelled").reduce((s, b) => s + b.party, 0); },
    async createBooking(b) { db.bookings.push(b); save(); return b; },
    async getCustomer(phone) { return db.customers[phone] || null; },
    async upsertCustomer(phone, patch) { db.customers[phone] = { phone, points: 0, ...(db.customers[phone] || {}), ...patch }; save(); return db.customers[phone]; },
  };
}

// Airtable: one table each for Orders, Bookings, Customers. Records are found by our own ID fields, not Airtable record ids.
export function airtableStore({ token, baseId, fetchImpl = fetch, tables = { orders: "Orders", bookings: "Bookings", customers: "Customers" } }) {
  const api = `https://api.airtable.com/v0/${encodeURIComponent(baseId)}`;
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${api}/${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw new Error(`Airtable ${method} ${path.split("?")[0]} -> HTTP ${res.status}`);
    return res.json();
  };
  const q = s => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const find = async (table, formula) => (await call("GET", `${encodeURIComponent(table)}?maxRecords=1&filterByFormula=${encodeURIComponent(formula)}`)).records?.[0] || null;
  const all = async (table, formula) => {
    let out = [], offset = "";
    do {
      const r = await call("GET", `${encodeURIComponent(table)}?pageSize=100&filterByFormula=${encodeURIComponent(formula)}${offset ? `&offset=${offset}` : ""}`);
      out = out.concat(r.records || []); offset = r.offset || "";
    } while (offset);
    return out;
  };
  const orderFields = o => ({ "Order ID": o.id, Status: o.status, Name: o.name, Phone: o.phone, "Items JSON": JSON.stringify(o.items),
    "Subtotal Cents": o.subtotalCents, "Discount Cents": o.discountCents, "Tax Cents": o.taxCents, "Total Cents": o.totalCents,
    "Payment": o.payment, "Stripe Session": o.stripeSessionId || "", "Created At": o.createdAt });
  const fromOrder = r => r && ({ id: r.fields["Order ID"], status: r.fields.Status, name: r.fields.Name, phone: r.fields.Phone,
    items: JSON.parse(r.fields["Items JSON"] || "[]"), subtotalCents: r.fields["Subtotal Cents"], discountCents: r.fields["Discount Cents"] || 0,
    taxCents: r.fields["Tax Cents"], totalCents: r.fields["Total Cents"], payment: r.fields.Payment, stripeSessionId: r.fields["Stripe Session"] || "",
    createdAt: r.fields["Created At"], _rid: r.id });
  const patchMap = { status: "Status", stripeSessionId: "Stripe Session", paidAt: "Paid At", pointsAwarded: "Points Awarded" };
  return {
    kind: "airtable",
    async createOrder(o) { await call("POST", encodeURIComponent(tables.orders), { records: [{ fields: orderFields(o) }], typecast: true }); return o; },
    async getOrder(id) { return fromOrder(await find(tables.orders, `{Order ID}='${q(id)}'`)); },
    async updateOrder(id, patch) {
      const r = await find(tables.orders, `{Order ID}='${q(id)}'`); if (!r) return null;
      const fields = Object.fromEntries(Object.entries(patch).filter(([k]) => patchMap[k]).map(([k, v]) => [patchMap[k], v]));
      await call("PATCH", encodeURIComponent(tables.orders), { records: [{ id: r.id, fields }], typecast: true });
      return { ...fromOrder(r), ...patch };
    },
    async seatsBooked(date, time) {
      const rs = await all(tables.bookings, `AND({Date}='${q(date)}',{Time}='${q(time)}',{Status}!='cancelled')`);
      return rs.reduce((s, r) => s + (Number(r.fields.Party) || 0), 0);
    },
    async createBooking(b) {
      await call("POST", encodeURIComponent(tables.bookings), { records: [{ fields: { "Booking ID": b.id, Date: b.date, Time: b.time, Party: b.party,
        Name: b.name, Phone: b.phone, Notes: b.notes || "", Status: b.status, "Created At": b.createdAt } }], typecast: true });
      return b;
    },
    async getCustomer(phone) { const r = await find(tables.customers, `{Phone}='${q(phone)}'`); return r && { phone, points: Number(r.fields.Points) || 0, name: r.fields.Name || "", _rid: r.id }; },
    async upsertCustomer(phone, patch) {
      const r = await find(tables.customers, `{Phone}='${q(phone)}'`);
      const cur = r ? { phone, points: Number(r.fields.Points) || 0, name: r.fields.Name || "" } : { phone, points: 0, name: "" };
      const next = { ...cur, ...patch };
      const fields = { Phone: phone, Points: next.points, Name: next.name || "" };
      if (r) await call("PATCH", encodeURIComponent(tables.customers), { records: [{ id: r.id, fields }], typecast: true });
      else await call("POST", encodeURIComponent(tables.customers), { records: [{ fields }], typecast: true });
      return next;
    },
  };
}
