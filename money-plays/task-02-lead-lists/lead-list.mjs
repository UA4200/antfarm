// TASK-02 lead list builder. One city + one business type per run -> ranked "struggling business" CSV.
// Zero dependencies, $0: OpenStreetMap Nominatim (city lookup) + Overpass (businesses), optional homepage check for
// online booking. No LLM, no paid API, nothing sent anywhere. Data (c) OpenStreetMap contributors, ODbL.
//
// Usage: node lead-list.mjs --city "Chicago" --region IL --type dentist [--out DIR] [--no-site-check] [--limit N]
//   --type          dentist | med-spa | hvac | plumber | salon | restaurant  (or --osm-tag key=value for anything else)
//   --out           output folder (default ~/workspace/money-plays/logs/task-02-lists)
//   --no-site-check skip the one-GET homepage check (online booking then stays "unknown" for businesses with a site)
//   --limit N       keep the top N rows (default 500, the pack's cap; 0 = all)
//   --max-site-checks N  homepage-check budget, separate from --limit (default 300; most pitchable sites first)
//   --log FILE      run log (default <out>/../task-02.log; pack step 5: count + top 10, appended)
// Output: <out>/<city>-<type>-<YYYY-MM-DD>.csv and a matching .receipt.json. Homepage checks read robots.txt first.
// Columns are what TASK-03's map-prospects.mjs reads (name, street, city, region, postal, phone, website, lat, lng,
// rating, review_count, last_review_date, distress_score). rating / review_count / last_review_date stay BLANK: OSM has
// no review data and no review source is approved yet. Those score signals are therefore not counted.
import { writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const UA = "open-empire-lead-lister/1.0";   // generic, no personal details (Nominatim/Overpass usage policy)
export const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

export const TYPES = {
  dentist:    { label: "Dentist",    selectors: ['["amenity"="dentist"]', '["healthcare"="dentist"]'] },
  "med-spa":  { label: "Med spa",    selectors: ['["shop"="beauty"]["beauty"~"spa|medical|aesthetic",i]', '["healthcare"="cosmetic_surgery"]'] },
  hvac:       { label: "HVAC",       selectors: ['["craft"="hvac"]', '["shop"="hvac"]'] },
  plumber:    { label: "Plumber",    selectors: ['["craft"="plumber"]'] },
  salon:      { label: "Hair salon", selectors: ['["shop"="hairdresser"]'] },
  restaurant: { label: "Restaurant", selectors: ['["amenity"="restaurant"]'] },
};

// Score weights = task pack TASK-02 step (3): no website +3, no online booking +2, <3.5 stars +2, no review in 90 days +1.
// Max 8 once review data exists; today only website + booking are counted (max 5).
export const WEIGHTS = { noWebsite: 3, noOnlineBooking: 2, lowRating: 2, noRecentReviews: 1 };
export const LOW_RATING = 3.5, STALE_REVIEW_DAYS = 90;

// Online booking fingerprints seen on small-business homepages (widgets + common CTA wording).
export const BOOKING_PATTERNS = [
  /zocdoc\.com/i, /localmed\.com/i, /nexhealth\.com/i, /lighthouse360|lh360/i, /flexbook|flex\.dental/i, /dentrix/i,
  /opendental.*web\s*sched|webschedvia/i, /yapi\.?me/i, /weave\.?com/i, /solutionreach/i, /modento/i, /carestack/i,
  /calendly\.com/i, /acuityscheduling\.com/i, /squareup\.com\/appointments|square\.site\/book/i, /vagaro\.com/i,
  /booksy\.com/i, /fresha\.com/i, /mindbodyonline/i, /setmore\.com/i, /schedulicity/i, /housecallpro\.com/i,
  /servicetitan/i, /opentable\.com/i, /resy\.com/i, /tock(hq)?\.com/i,
  /book\s+(an?\s+)?(appointment|online|now|a\s+visit)/i, /schedule\s+(an?\s+)?(appointment|online|now|a\s+visit)/i,
  /request\s+(an?\s+)?appointment/i, /online\s+(booking|scheduling)/i,
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = v => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());

// ---------- OSM lookups ----------
export async function findCityArea(city, region, { fetchImpl = fetch } = {}) {
  const q = [city, region].filter(Boolean).join(", ");
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&addressdetails=0&q=${encodeURIComponent(q)}`;
  const res = await fetchImpl(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const hits = (await res.json()).filter(h => h.osm_type === "relation");
  const hit = hits.find(h => /city|town|village|administrative/.test(`${h.type} ${h.addresstype}`)) || hits[0];
  if (!hit) throw new Error(`No OSM boundary found for "${q}"`);
  return { areaId: 3600000000 + Number(hit.osm_id), displayName: hit.display_name, osmId: Number(hit.osm_id) };
}

export function overpassQuery(areaId, selectors) {
  return `[out:json][timeout:90];area(id:${areaId})->.a;(${selectors.map(s => `nwr${s}(area.a);`).join("")});out center tags;`;
}

export async function overpass(query, { fetchImpl = fetch, endpoints = OVERPASS, log = () => {} } = {}) {
  let lastErr;
  for (const ep of endpoints) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetchImpl(ep, { method: "POST", headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(query), signal: AbortSignal.timeout(120000) });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { json: await res.json(), endpoint: ep };
      } catch (e) { lastErr = e; log(`overpass ${ep} attempt ${attempt} failed: ${e.cause?.code || e.message}`); await sleep(5000 * attempt); }
    }
  }
  throw new Error(`All Overpass endpoints failed: ${lastErr?.cause?.code || lastErr?.message}`);
}

// ---------- normalise ----------
export function normaliseUrl(u) {
  u = clean(u).split(/[;\s]/)[0];
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  try { return new URL(u).href; } catch { return ""; }
}

export function toBusiness(el, label, cityFallback = "", regionFallback = "") {
  const t = el.tags || {};
  const name = clean(t.name || t["name:en"] || t.brand);
  const street = clean([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" "));
  const city = clean(t["addr:city"]) || cityFallback;
  const region = clean(t["addr:state"]) || regionFallback;
  const postal = clean(t["addr:postcode"]);
  const country = clean(t["addr:country"]) || "US";
  const phone = clean((t.phone || t["contact:phone"] || "").split(";")[0]);
  const website = normaliseUrl(t.website || t["contact:website"] || t.url);
  const lat = el.lat ?? el.center?.lat ?? "", lng = el.lon ?? el.center?.lon ?? "";
  return {
    name, street, city, region, postal, country,
    address: [street, city, [region, postal].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    phone, website, category: label, lat, lng,
    osm_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    _osmBooking: clean(t["booking"] || t["reservation"] || t["contact:booking"] || ""),
  };
}

const dkey = b => `${b.name.toLowerCase().replace(/[^a-z0-9]/g, "")}|${(b.phone.replace(/\D/g, "").slice(-10)) || b.street.toLowerCase()}`;
export function dedupe(list) {
  const seen = new Map();
  for (const b of list) {
    if (!b.name) continue;
    const k = dkey(b), prev = seen.get(k);
    // keep the richer record (more filled fields)
    const filled = x => Object.values(x).filter(v => v !== "" && v != null).length;
    if (!prev || filled(b) > filled(prev)) seen.set(k, b);
  }
  return [...seen.values()];
}

// ---------- website + booking check (one GET of the homepage) ----------
// robots.txt: true when the "*" group disallows "/" (the homepage). Missing/unreadable robots.txt = allowed.
export function robotsBlocksHome(txt) {
  let applies = false, blocked = false, inGroup = false;
  for (const line of String(txt).split(/\r?\n/)) {
    const [k, ...rest] = line.replace(/#.*/, "").split(":"); const key = k.trim().toLowerCase(), v = rest.join(":").trim();
    if (key === "user-agent") { if (!inGroup) applies = false; inGroup = true; if (v === "*" || /open-empire/i.test(v)) applies = true; }
    else if (key) { inGroup = false; if (applies && key === "disallow" && (v === "/" || v === "/*")) blocked = true; }
  }
  return blocked;
}

const netErr = e => `unchecked (network: ${e.cause?.code || e.code || e.name || "error"})`;
const res_ = (website_status, check, online_booking = "unknown", booking_evidence = "") => ({ website_status, online_booking, booking_evidence, _check: check });

// Approved destinations: public http(s) hosts only. Blocks loopback, private, link-local, CGNAT and metadata ranges,
// .local/.internal/.localhost names, and anything that resolves to them (checked again on every redirect hop).
export function isPrivateIp(ip) {
  ip = String(ip).toLowerCase().replace(/^\[|\]$/g, "");
  const m = ip.replace(/^::ffff:/, "").match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return ip === "::" || ip === "::1" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}
export async function destinationProblem(url, lookup) {
  let u; try { u = new URL(url); } catch { return "bad url"; }
  if (!/^https?:$/.test(u.protocol)) return `scheme ${u.protocol}`;
  if (u.username || u.password) return "credentials in url";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host) || !host.includes(".") && !host.includes(":")) return `non-public host ${host}`;
  if (/^[\d.]+$/.test(host) || host.includes(":")) return isPrivateIp(host) ? `private address ${host}` : "";
  const addrs = await lookup(host);                       // throws ENOTFOUND for dead domains
  const bad = addrs.find(a => isPrivateIp(a.address ?? a));
  return bad ? `resolves to private address` : "";
}
const dnsLookup = async host => (await import("node:dns")).promises.lookup(host, { all: true });

export async function checkSite(url, { fetchImpl = fetch, lookup = dnsLookup, timeoutMs = 12000, maxRedirects = 5 } = {}) {
  if (!url) return res_("none", "none", "no");
  const headers = { "user-agent": UA, accept: "text/html" };
  try {
    const bad = await destinationProblem(url, lookup);
    if (bad) return res_(`unchecked (destination: ${bad})`, "redirect");
  } catch (e) {
    if (/ENOTFOUND/.test(e.code || e.cause?.code || "")) return res_("broken (ENOTFOUND)", "dead");
    return res_(netErr(e), "network");
  }
  try {
    const r = await fetchImpl(new URL("/robots.txt", url).href, { headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    if (r.ok && robotsBlocksHome(await r.text())) return res_("unchecked (robots.txt)", "robots");
  } catch (e) { return res_(netErr(e), "network"); }
  try {
    let cur = url, res;
    for (let hop = 0; ; hop++) {
      res = await fetchImpl(cur, { redirect: "manual", headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status < 300 || res.status > 399 || !res.headers?.get?.("location")) break;
      if (hop >= maxRedirects) return res_(`unchecked (destination: over ${maxRedirects} redirects)`, "redirect");
      cur = new URL(res.headers.get("location"), cur).href;
      const bad = await destinationProblem(cur, lookup);
      if (bad) return res_(`unchecked (destination: redirect to ${bad})`, "redirect");
    }
    if (!res.ok) return res_(`broken (HTTP ${res.status})`, "http");
    const html = (await res.text()).slice(0, 600000);
    const hit = BOOKING_PATTERNS.find(re => re.test(html));
    return res_("ok", "ok", hit ? "yes" : "no", hit ? (html.match(hit)?.[0] || "").slice(0, 60) : "");
  } catch (e) {
    if (/ENOTFOUND/.test(e.code || e.cause?.code || "")) return res_("broken (ENOTFOUND)", "dead");
    return res_(netErr(e), "network");
  }
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// ---------- scoring ----------
export function score(b, now = new Date()) {
  const reasons = []; let s = 0;
  // A dead domain (DNS ENOTFOUND) counts as no website; HTTP errors and network failures score nothing (could be bot walls or our sandbox).
  if (b.website_status === "none" || b.website_status === "broken (ENOTFOUND)") { s += WEIGHTS.noWebsite; reasons.push(`${b.website_status === "none" ? "no website" : "dead website domain"} +${WEIGHTS.noWebsite}`); }
  if (b.online_booking === "no" || (b.website_status === "broken (ENOTFOUND)")) { s += WEIGHTS.noOnlineBooking; reasons.push(`no online booking +${WEIGHTS.noOnlineBooking}`); }
  // Review signals: counted only when a source fills them (blank today, pending Nathan's data-source decision).
  if (b.rating !== "" && b.rating != null && Number(b.rating) < LOW_RATING) { s += WEIGHTS.lowRating; reasons.push(`rating ${b.rating} < ${LOW_RATING} +${WEIGHTS.lowRating}`); }
  if (b.last_review_date) {
    const days = (now - new Date(b.last_review_date)) / 864e5;
    if (days > STALE_REVIEW_DAYS) { s += WEIGHTS.noRecentReviews; reasons.push(`no review in ${Math.round(days)}d +${WEIGHTS.noRecentReviews}`); }
  }
  return { distress_score: s, score_reasons: reasons.join("; ") };
}

// Ties broken by how pitchable a row is: phone + street address first, then phone, then street, then name.
const pitch = b => (b.phone ? 2 : 0) + (b.street ? 1 : 0);
export function rank(list) {
  return [...list].sort((a, b) => b.distress_score - a.distress_score || pitch(b) - pitch(a) || a.name.localeCompare(b.name))
    .map((b, i) => ({ rank: i + 1, ...b }));
}

// ---------- CSV ----------
export const COLUMNS = ["rank", "distress_score", "name", "category", "address", "street", "city", "region", "postal", "country",
  "phone", "website", "website_status", "online_booking", "booking_evidence", "rating", "review_count", "last_review_date",
  "score_reasons", "lat", "lng", "osm_url"];
const cell = v => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = rows => [COLUMNS.join(","), ...rows.map(r => COLUMNS.map(c => cell(r[c])).join(","))].join("\n") + "\n";
export const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------- run ----------
export async function run({ city, region = "", type = "dentist", osmTag = "", out, siteCheck = true, limit = 500, logFile,
  maxSiteChecks = 300, fetchImpl = fetch, lookup, log = console.log, now = new Date() } = {}) {
  if (!city) throw new Error("--city is required");
  const t0 = Date.now();
  const def = osmTag ? { label: osmTag, selectors: [`["${osmTag.split("=")[0]}"="${osmTag.split("=")[1]}"]`] } : TYPES[type];
  if (!def) throw new Error(`Unknown --type ${type}. Known: ${Object.keys(TYPES).join(", ")} (or use --osm-tag key=value)`);
  const area = await findCityArea(city, region, { fetchImpl });
  log(`area: ${area.displayName} (relation ${area.osmId})`);
  const q = overpassQuery(area.areaId, def.selectors);
  const { json, endpoint } = await overpass(q, { fetchImpl, log });
  const raw = (json.elements || []).map(el => toBusiness(el, def.label, city, region));
  const unnamed = raw.filter(b => !b.name).length;
  let list = dedupe(raw);
  log(`overpass: ${json.elements?.length || 0} elements, ${unnamed} unnamed dropped, ${list.length} unique businesses`);
  // Site checks have their own budget, separate from the row limit. Most pitchable sites (phone + street) go first.
  const withSite = list.map((b, i) => ({ b, i })).filter(x => x.b.website)
    .sort((x, y) => pitch(y.b) - pitch(x.b) || x.b.name.localeCompare(y.b.name));
  const budgeted = new Set(withSite.slice(0, siteCheck ? Math.max(0, maxSiteChecks) : 0).map(x => x.i));
  const checks = await pool(list, 4, (b, i) => !b.website ? checkSite("")
    : !siteCheck ? Promise.resolve(res_("unchecked (site check off)", "off"))
    : !budgeted.has(i) ? Promise.resolve(res_(`unchecked (over site-check budget ${maxSiteChecks})`, "budget"))
    : checkSite(b.website, { fetchImpl, ...(lookup ? { lookup } : {}) }));
  const tally = k => checks.filter(c => c._check === k).length;
  const siteChecks = { withWebsite: withSite.length, budget: siteCheck ? maxSiteChecks : 0,
    attempted: checks.filter(c => !["none", "off", "budget"].includes(c._check)).length,
    ok: tally("ok"), robotsSkipped: tally("robots"), networkFailed: tally("network"), httpError: tally("http"),
    deadDomain: tally("dead"), destinationBlocked: tally("redirect"), overBudget: tally("budget"), off: tally("off") };
  const fetched = siteChecks.attempted - siteChecks.robotsSkipped - siteChecks.destinationBlocked;
  list = list.map((b, i) => {
    const { _check, ...c } = checks[i];
    if (c.online_booking !== "yes" && b._osmBooking) Object.assign(c, { online_booking: "yes", booking_evidence: `OSM tag: ${b._osmBooking}`.slice(0, 60) });
    const row = { ...b, ...c, rating: "", review_count: "", last_review_date: "" };
    delete row._osmBooking;
    return { ...row, ...score(row, now) };
  });
  let rows = rank(list);
  if (limit > 0) rows = rows.slice(0, limit);
  const outDir = out || join(homedir(), "workspace/money-plays/logs/task-02-lists");
  mkdirSync(outDir, { recursive: true });
  const base = `${slug(city)}-${slug(osmTag || type)}-${now.toISOString().slice(0, 10)}`;
  const csvPath = join(outDir, `${base}.csv`), receiptPath = join(outDir, `${base}.receipt.json`);
  writeFileSync(csvPath, toCsv(rows));
  const count = f => rows.filter(f).length;
  const receipt = {
    task: "TASK-02", city, region, type: osmTag || type, generatedAt: now.toISOString(), durationSec: Math.round((Date.now() - t0) / 1000),
    costUsd: 0, llmCalls: 0, sources: { area: "nominatim.openstreetmap.org", businesses: endpoint, siteCheck: siteCheck ? "robots.txt + one homepage GET, public destinations only" : "off" },
    attribution: "Business data (c) OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
    overpassQuery: q, rows: rows.length, siteChecks,
    signals: { website: "observed (OSM tags + homepage check)", onlineBooking: siteCheck ? "observed where the homepage was fetched; 'unknown' otherwise" : "not observed (site check off)",
      rating: "not observed", reviewCount: "not observed", lastReviewDate: "not observed" },
    counts: { noWebsite: count(r => r.website_status === "none"), brokenWebsite: count(r => /^broken/.test(r.website_status)),
      siteUnchecked: count(r => /^unchecked/.test(r.website_status)), pitchable: count(r => r.phone && r.street),
      noOnlineBooking: count(r => r.online_booking === "no"), bookingUnknown: count(r => r.online_booking === "unknown"),
      withPhone: count(r => r.phone), withStreetAddress: count(r => r.street), topScore: count(r => r.distress_score === (rows[0]?.distress_score ?? -1)) },
    scale: "task pack: no website +3, no online booking +2, <3.5 stars +2, no review in 90 days +1",
    pending: "rating, review_count, last_review_date are blank: OSM has no review data and no review source is approved. Scores count website + booking only (max 5 today, 8 once reviews exist).",
    csv: csvPath,
  };
  // Warning is based on check attempts (not final rows), and robots/destination skips are not counted as failures.
  if (siteCheck && fetched > 0 && siteChecks.networkFailed / fetched > 0.5)
    receipt.warning = `${siteChecks.networkFailed}/${fetched} homepage fetch attempts failed on network errors: outbound HTTP is probably blocked here. Website/booking columns for those rows are not real results; rerun with open network.`;
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  // Task pack step (5): count + top 10 to logs/task-02.log (appended, one block per run).
  const logPath = logFile || join(dirname(outDir), "task-02.log");
  appendFileSync(logPath, [`[${receipt.generatedAt}] lead-list.mjs ${city}${region ? ", " + region : ""} / ${osmTag || type}: ${rows.length} rows -> ${csvPath}`,
    ...(receipt.warning ? [`  WARNING: ${receipt.warning}`] : []),
    ...rows.slice(0, 10).map(r => `  ${r.rank}. [${r.distress_score}] ${r.name} | ${r.phone || "no phone"} | ${r.address || "no address"}`), ""].join("\n"));
  if (receipt.warning) log(`WARNING: ${receipt.warning}`);
  log(`wrote ${rows.length} rows -> ${csvPath}`);
  log(`receipt -> ${receiptPath}`);
  log(`log -> ${logPath}`);
  return { rows, receipt, csvPath, receiptPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values: a } = parseArgs({ options: {
    city: { type: "string" }, region: { type: "string", default: "" }, type: { type: "string", default: "dentist" },
    "osm-tag": { type: "string", default: "" }, "max-site-checks": { type: "string", default: "300" }, out: { type: "string" }, "no-site-check": { type: "boolean", default: false },
    limit: { type: "string", default: "500" }, log: { type: "string" }, help: { type: "boolean", short: "h" } } });
  if (a.help || !a.city) { console.log('Usage: node lead-list.mjs --city "Chicago" --region IL --type dentist [--out DIR] [--no-site-check] [--limit N]'); process.exit(a.help ? 0 : 2); }
  try {
    await run({ city: a.city, region: a.region, type: a.type, osmTag: a["osm-tag"], out: a.out ? resolve(a.out) : undefined,
      siteCheck: !a["no-site-check"], limit: Number(a.limit), maxSiteChecks: Number(a["max-site-checks"]), logFile: a.log ? resolve(a.log) : undefined });
  } catch (e) { console.error(`FAILED: ${e.message}`); process.exit(1); }
}
