// In-memory stand-in for the Airtable REST API, enough for the store adapter: list with a simple
// {field}='value' or LEFT({field},10)='value' formula, create, patch. `failOnce(method, table)` makes
// the next matching call return a 503, to test recovery after a failure part-way through a write.
export function fakeAirtable() {
  const tables = { Orders: [], Bookings: [], Members: [], PointsLedger: [] };
  const calls = [];
  let n = 0; const fails = [];
  const match = (formula, f) => {
    const unq = s => s.replace(/\\'/g, "'");
    let m = /^\{(\w+)\}='((?:[^'\\]|\\.)*)'$/.exec(formula);
    if (m) return String(f[m[1]] ?? "") === unq(m[2]);
    m = /^LEFT\(\{(\w+)\},(\d+)\)='((?:[^'\\]|\\.)*)'$/.exec(formula);
    if (m) return String(f[m[1]] ?? "").slice(0, Number(m[2])) === unq(m[3]);
    throw new Error("fake airtable: unsupported formula " + formula);
  };
  const fetchImpl = async (url, init) => {
    const u = new URL(url); const table = decodeURIComponent(u.pathname.split("/").pop()); const method = init.method;
    calls.push({ method, table, url: decodeURIComponent(url), init });
    const i = fails.findIndex(f => f.method === method && f.table === table);
    if (i > -1) { fails.splice(i, 1); return new Response(JSON.stringify({ error: { type: "SERVICE_UNAVAILABLE" } }), { status: 503 }); }
    const t = tables[table];
    if (method === "GET") return new Response(JSON.stringify({ records: t.filter(r => match(u.searchParams.get("filterByFormula"), r.fields)) }));
    const body = JSON.parse(init.body);
    if (method === "POST") { const recs = body.records.map(r => ({ id: `rec${++n}`, fields: { ...r.fields } })); t.push(...recs); return new Response(JSON.stringify({ records: recs })); }
    if (method === "PATCH") { const recs = body.records.map(r => { const x = t.find(y => y.id === r.id); Object.assign(x.fields, r.fields); return x; }); return new Response(JSON.stringify({ records: recs })); }
  };
  return { tables, calls, fetchImpl, failOnce: (method, table) => fails.push({ method, table }) };
}
