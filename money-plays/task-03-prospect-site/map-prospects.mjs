// TASK-02 -> TASK-03 mapper. Turns TASK-02 ranked prospects (CSV or JSON) into prospects/<slug>.json site configs.
// Zero dependencies. Never invents business data: anything the source lacks stays empty and is listed in "_todo".
// Usage: node map-prospects.mjs <task02.csv|task02.json> [more files...] [--out prospects] [--limit 5] [--include-websites] [--no-geocode]
//   Coordinates: lat/lng from the TASK-02 row when present; otherwise the full address is geocoded with OpenStreetMap
//   Nominatim (free, keyless; max 1 request/second, generic User-Agent, results cached in .geocache.json). --no-geocode disables it.
//   --limit N            take the top N by distress score (default 5, per the TASK-03 spec; 0 = all)
//   --include-websites   also map businesses that already have a website (default: only those with none)
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));

// ---------- input parsing ----------
export function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(v => v.trim() !== ""));
  if (!head) return [];
  const keys = head.map(h => h.trim());
  return body.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

export function readSource(file) {
  const text = readFileSync(file, "utf8");
  if (/\.json$/i.test(file) || /^\s*[[{]/.test(text)) {
    const j = JSON.parse(text);
    return Array.isArray(j) ? j : (j.prospects || j.businesses || j.rows || j.items || []);
  }
  return parseCsv(text);
}

// Header aliases: TASK-02 spec fields = name, address, public phone, website or none, review count, last review date, distress score.
const ALIASES = {
  name: ["name", "business", "business_name", "businessname", "company", "title"],
  address: ["address", "full_address", "formatted_address", "street_address", "location"],
  street: ["street", "street1", "address1", "address_line_1"],
  city: ["city", "locality", "town"],
  region: ["region", "state", "province"],
  postal: ["postal", "zip", "zipcode", "postal_code", "postcode"],
  country: ["country", "country_code"],
  phone: ["phone", "public_phone", "phone_number", "telephone", "tel"],
  website: ["website", "url", "site", "web", "website_url"],
  category: ["category", "vertical", "type", "industry", "primary_category"],
  lat: ["lat", "latitude"],
  lng: ["lng", "lon", "long", "longitude"],
  rating: ["rating", "stars", "avg_rating", "google_rating"],
  reviewCount: ["review_count", "reviews", "reviews_count", "num_reviews", "user_ratings_total"],
  lastReview: ["last_review_date", "last_review", "latest_review"],
  score: ["distress_score", "score", "distress", "rank_score"],
};
const norm = k => String(k).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
export function pick(row) {
  const n = Object.fromEntries(Object.entries(row).map(([k, v]) => [norm(k), v]));
  const out = {};
  for (const [f, names] of Object.entries(ALIASES)) {
    const hit = names.find(a => n[a] !== undefined && String(n[a]).trim() !== "");
    out[f] = hit ? String(n[hit]).trim() : "";
  }
  return out;
}

// ---------- normalisers (format only, no invention) ----------
export function phoneE164(raw) {
  if (!raw) return "";
  const d = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("+") && d.length >= 8 && d.length <= 15) return "+" + d;
  if (d.length === 10) return "+1" + d;               // US/Canada 10-digit
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return "";
}
const phoneDisplay = e => /^\+1\d{10}$/.test(e) ? `(${e.slice(2, 5)}) ${e.slice(5, 8)}-${e.slice(8)}` : e;
export function splitAddress(p) {
  if (p.street && p.city) return { street: p.street, city: p.city, region: p.region, postal: p.postal, country: p.country };
  const parts = (p.address || "").split(",").map(s => s.trim()).filter(Boolean);
  const a = { street: p.street || parts[0] || "", city: p.city || parts[1] || "", region: p.region, postal: p.postal, country: p.country };
  const tail = parts[2] || "";
  const m = tail.match(/^([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
  if (m) { a.region ||= m[1].toUpperCase(); a.postal ||= m[2]; }
  else if (tail && !a.region) a.region = tail;
  if (parts[3] && !a.country) a.country = parts[3];
  return a;
}
export const kebab = s => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/, "");
const noWebsite = w => !w || /^(none|no|n\/a|na|null|-|false|0)$/i.test(w.trim());

// Category -> schema.org type + a short generic service list (flagged in _todo, never presented as the business's own data).
const VERTICALS = [
  [/dent/i, "Dentist", ["Checkups & cleanings", "Fillings", "Teeth whitening", "Emergency visits"]],
  [/med\s*-?spa|aesthetic|botox/i, "MedicalBusiness", ["Consultations", "Injectables", "Skin treatments", "Laser treatments"]],
  [/hvac|heating|cooling|air cond/i, "HVACBusiness", ["Heating repair", "AC repair", "Installations", "Maintenance plans"]],
  [/plumb/i, "Plumber", ["Repairs", "Drain cleaning", "Water heaters", "Emergency service"]],
  [/salon|hair|barber/i, "HairSalon", ["Cuts", "Colour", "Styling"]],
];
const TEMPLATE_BRAND = { primary: "#0f5c8c", accent: "#f2a541", ink: "#14212b" };

export function toConfig(p, slug) {
  const e164 = phoneE164(p.phone);
  const a = splitAddress(p);
  const v = VERTICALS.find(([re]) => re.test(p.category));
  const category = p.category || "Local business";
  const todo = [];
  if (!p.category) todo.push("category missing from source; set category/schemaType");
  todo.push(`services are a generic ${v ? category : "placeholder"} list; replace with the business's real services`);
  todo.push("brand colours are template defaults; match the business's branding");
  todo.push("reviews empty: add only real, permitted reviews with attribution");
  if (noWebsite(p.website)) todo.push("siteUrl empty: set the real domain before going live (demo.enabled=false)");
  if (!a.postal || !a.region) todo.push("address region/postal incomplete in source");
  const services = (v ? v[2] : ["Services", "Appointments", "Consultations"]).map(name => ({ name, desc: "", price: "" }));
  return {
    _note: "Generated by map-prospects.mjs from TASK-02 data. Demo preview only until the business signs.",
    _todo: todo,
    _source: { file: p._file, row: p._row, distressScore: p.score || "", website: noWebsite(p.website) ? "" : p.website,
      rating: p.rating || "", reviewCount: p.reviewCount || "", lastReview: p.lastReview || "" },
    name: p.name,
    tagline: `${category} in ${a.city}`,
    category,
    schemaType: v ? v[1] : "LocalBusiness",
    phoneDisplay: phoneDisplay(e164),
    phoneE164: e164,
    whatsappE164: "",
    email: "",
    address: { street: a.street, city: a.city, region: a.region || "", postal: a.postal || "", country: a.country || "" },
    geo: { lat: Number(p.lat), lng: Number(p.lng) },
    _geo: p._geo || "source",
    hours: [],
    brand: { ...TEMPLATE_BRAND },
    siteUrl: noWebsite(p.website) ? "" : p.website,
    booking: { mode: "request", embedUrl: "", ctaLabel: "Book an appointment" },
    services,
    reviews: { rating: 0, count: 0, sourceLabel: "", sourceUrl: "", items: [] },
    faq: [],
    demo: { enabled: true, preparedFor: p.name },
  };
}

// Why a row can't become a buildable config (build.mjs would reject it). Empty string = OK. Geo is resolved separately.
export function skipReason(p) {
  if (!p.name) return "missing name";
  if (!p.phone) return "missing phone";
  if (!phoneE164(p.phone)) return `phone not normalisable (${p.phone.replace(/\d(?=\d{2})/g, "•")})`;
  const a = splitAddress(p);
  if (!a.street || !a.city) return "missing address (street + city)";
  return "";
}

const key = (name, e164) => `${name.toLowerCase().replace(/[^a-z0-9]/g, "")}|${e164}`;
const validCoord = (lat, lng) => lat !== "" && lng !== "" && lat != null && lng != null &&
  Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180;
export const fullAddress = p => { const a = splitAddress(p); return [a.street, a.city, [a.region, a.postal].filter(Boolean).join(" "), a.country].filter(Boolean).join(", "); };
export const addrKey = s => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// OpenStreetMap Nominatim, per its usage policy: identifying generic UA (no personal details), <= 1 request/second, cached.
const UA = "open-empire-prospect-mapper/1.0";
let lastCall = 0;
export async function nominatim(address) {
  const wait = lastCall + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastCall = Date.now();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(address)}`;
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return j[0] ? { lat: Number(j[0].lat), lng: Number(j[0].lon) } : null;
}

export function loadCache(path) { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return {}; } }

// Returns { lat, lng, via } or { reason }. Cache stores hits and misses so an address is never looked up twice.
export async function resolveGeo(p, { geocode = nominatim, noGeocode = false, cache = {}, stats = {} } = {}) {
  if (validCoord(p.lat, p.lng)) return { lat: Number(p.lat), lng: Number(p.lng), via: "source" };
  if (noGeocode) return { reason: "no coordinates (not in source; geocoding off)" };
  const addr = fullAddress(p), k = addrKey(addr);
  if (k in cache) { stats.cacheHits = (stats.cacheHits || 0) + 1; return cache[k] ? { ...cache[k], via: "nominatim" } : { reason: "no coordinates (geocoder found nothing, cached)" }; }
  let hit = null;
  try { stats.lookups = (stats.lookups || 0) + 1; hit = await geocode(addr); }
  catch (e) { return { reason: `no coordinates (geocoder error: ${e.cause?.code || e.message})` }; }   // errors aren't cached: retry next run
  cache[k] = hit && validCoord(hit.lat, hit.lng) ? { lat: hit.lat, lng: hit.lng } : null;
  return cache[k] ? { ...cache[k], via: "nominatim" } : { reason: "no coordinates (geocoder found nothing)" };
}

export async function run(files, { out = join(here, "prospects"), limit = 5, includeWebsites = false, log = console.log,
  geocode = nominatim, noGeocode = false, cachePath = join(here, ".geocache.json") } = {}) {
  mkdirSync(out, { recursive: true });
  // Existing configs: match by name + phone so a business keeps its slug and is never overwritten.
  const existing = new Map();
  for (const f of readdirSync(out).filter(f => f.endsWith(".json"))) {
    try { const c = JSON.parse(readFileSync(join(out, f), "utf8")); existing.set(key(c.name || "", c.phoneE164 || ""), basename(f, ".json")); } catch {}
  }
  let rows = [];
  for (const file of files) readSource(file).forEach((r, i) => rows.push({ ...pick(r), _file: basename(file), _row: i + 2 }));
  rows.sort((x, y) => (Number(y.score) || 0) - (Number(x.score) || 0));
  if (!includeWebsites) rows = rows.filter(r => noWebsite(r.website));
  if (limit > 0) rows = rows.slice(0, limit);
  const cache = loadCache(cachePath), stats = {};
  const built = [], skipped = [], seen = new Set();
  for (const p of rows) {
    const label = `${p._file}:${p._row}`;
    const why = skipReason(p);
    if (why) { skipped.push({ label, reason: why }); continue; }
    const k = key(p.name, phoneE164(p.phone));
    if (seen.has(k)) { skipped.push({ label, reason: "duplicate in input (same name + phone)" }); continue; }
    seen.add(k);
    if (existing.has(k)) { skipped.push({ label, reason: `already mapped as ${existing.get(k)} (kept, not overwritten)` }); continue; }
    const g = await resolveGeo(p, { geocode, noGeocode, cache, stats });
    if (g.reason) { skipped.push({ label, reason: g.reason }); continue; }
    Object.assign(p, { lat: g.lat, lng: g.lng, _geo: g.via });
    const slug = `${kebab(p.name) || "prospect"}-${randomBytes(3).toString("hex")}`;
    writeFileSync(join(out, `${slug}.json`), JSON.stringify(toConfig(p, slug), null, 2) + "\n", { flag: "wx" });
    existing.set(k, slug);
    built.push({ label, slug, geo: g.via });
  }
  if (stats.lookups) writeFileSync(cachePath, JSON.stringify(cache, null, 2) + "\n");
  built.forEach(b => log(`MAPPED  ${b.label} -> prospects/${b.slug}.json (geo: ${b.geo})`));
  skipped.forEach(s => log(`SKIPPED ${s.label}: ${s.reason}`));
  log(`${built.length} mapped, ${skipped.length} skipped (from ${rows.length} candidate rows; geocoder lookups ${stats.lookups || 0}, cache hits ${stats.cacheHits || 0})`);
  return { built, skipped, stats };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values: a, positionals } = parseArgs({ allowPositionals: true, options: {
    out: { type: "string" }, limit: { type: "string", default: "5" }, "include-websites": { type: "boolean", default: false },
    "no-geocode": { type: "boolean", default: false }, help: { type: "boolean", short: "h" } } });
  if (a.help || !positionals.length) { console.log("Usage: node map-prospects.mjs <task02.csv|json> [...] [--out prospects] [--limit 5] [--include-websites] [--no-geocode]"); process.exit(a.help ? 0 : 2); }
  const missing = positionals.filter(f => !existsSync(f));
  if (missing.length) { console.error(`Not found: ${missing.join(", ")}`); process.exit(2); }
  await run(positionals.map(f => resolve(f)), { out: a.out ? resolve(a.out) : undefined, limit: Number(a.limit),
    includeWebsites: a["include-websites"], noGeocode: a["no-geocode"] });
}
