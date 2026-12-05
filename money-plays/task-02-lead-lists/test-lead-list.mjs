// Offline tests for lead-list.mjs (no network: fetch is mocked). Run: node test-lead-list.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { run, score, toBusiness, dedupe, normaliseUrl, overpassQuery, toCsv, TYPES, checkSite, robotsBlocksHome } from "./lead-list.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };

const ELEMENTS = [
  { type: "node", id: 1, lat: 41.9, lon: -87.65, tags: { amenity: "dentist", name: "Lakeview Smiles", phone: "+1 312-555-0101",
    "addr:housenumber": "100", "addr:street": "W Belmont Ave", "addr:city": "Chicago", "addr:state": "IL", "addr:postcode": "60657" } },
  { type: "way", id: 2, center: { lat: 41.88, lon: -87.63 }, tags: { amenity: "dentist", name: "Loop Dental", website: "loopdental.example",
    phone: "(312) 555-0102", "addr:housenumber": "1", "addr:street": "N State St" } },
  { type: "node", id: 3, lat: 41.8, lon: -87.6, tags: { amenity: "dentist", name: "Booked Up Dental", website: "https://booked.example/",
    phone: "312-555-0103", "addr:housenumber": "5", "addr:street": "S Main St" } },
  { type: "node", id: 4, lat: 41.7, lon: -87.7, tags: { amenity: "dentist", name: "Gone Dental", website: "https://gone.example" } },
  { type: "node", id: 5, lat: 41.6, lon: -87.7, tags: { amenity: "dentist" } },                                     // unnamed -> dropped
  { type: "node", id: 7, lat: 41.5, lon: -87.6, tags: { amenity: "dentist", name: "Walled Dental", website: "https://walled.example", phone: "312-555-0107" } },
  { type: "node", id: 8, lat: 41.5, lon: -87.6, tags: { amenity: "dentist", name: "Aardvark Dental" } },              // no site, no phone/street
  { type: "node", id: 6, lat: 41.9, lon: -87.65, tags: { healthcare: "dentist", name: "Lakeview Smiles", phone: "312.555.0101" } }, // dup of 1
];
const mockFetch = async (url, opts = {}) => {
  const u = String(url), ok = (body, type = "json") => ({ ok: true, status: 200, json: async () => body, text: async () => body });
  if (u.includes("nominatim")) return ok([{ osm_type: "relation", osm_id: 122604, type: "administrative", addresstype: "city", display_name: "Chicago, Cook County, Illinois, United States" }]);
  if (u.includes("interpreter")) { assert.match(decodeURIComponent(opts.body), /area\(id:3600122604\)/); return ok({ elements: ELEMENTS }); }
  if (u.endsWith("/robots.txt")) {
    if (u.includes("walled")) return ok("User-agent: *\nDisallow: /\n");
    if (u.includes("gone")) throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (u.includes("blocked")) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    return { ok: false, status: 404, text: async () => "" };
  }
  if (u.includes("loopdental")) return ok("<html><h1>Loop Dental</h1><p>Call us</p></html>");
  if (u.includes("booked")) return ok('<a href="https://www.zocdoc.com/practice/x">Book online</a>');
  if (u.includes("gone")) throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
  throw new Error("unexpected url " + u);
};

await t("normaliseUrl adds scheme and keeps first of a list", () => {
  assert.equal(normaliseUrl("example.com"), "https://example.com/");
  assert.equal(normaliseUrl("http://a.example;http://b.example"), "http://a.example/");
  assert.equal(normaliseUrl(""), "");
});
await t("overpassQuery targets the area and each selector", () => {
  const q = overpassQuery(3600122604, TYPES.dentist.selectors);
  assert.match(q, /area\(id:3600122604\)/); assert.match(q, /nwr\["amenity"="dentist"\]\(area\.a\)/); assert.match(q, /nwr\["healthcare"="dentist"\]/);
});
await t("toBusiness uses way center and city/region fallback", () => {
  const b = toBusiness(ELEMENTS[1], "Dentist", "Chicago", "IL");
  assert.equal(b.lat, 41.88); assert.equal(b.city, "Chicago"); assert.equal(b.region, "IL"); assert.equal(b.website, "https://loopdental.example/");
  assert.equal(b.address, "1 N State St, Chicago, IL");
});
await t("dedupe drops unnamed and merges same name+phone, keeping richer record", () => {
  const d = dedupe(ELEMENTS.map(e => toBusiness(e, "Dentist", "Chicago", "IL")));
  assert.equal(d.length, 6);
  assert.equal(d.find(b => b.name === "Lakeview Smiles").postal, "60657");
});
await t("score uses the pack scale 3/2/2/1; unchecked or HTTP-error sites score 0", () => {
  assert.equal(score({ website_status: "none", online_booking: "no", rating: "" }).distress_score, 5);
  assert.equal(score({ website_status: "ok", online_booking: "no", rating: "" }).distress_score, 2);
  assert.equal(score({ website_status: "ok", online_booking: "yes", rating: "" }).distress_score, 0);
  assert.equal(score({ website_status: "broken (ENOTFOUND)", online_booking: "unknown", rating: "" }).distress_score, 5);
  assert.equal(score({ website_status: "broken (HTTP 403)", online_booking: "unknown", rating: "" }).distress_score, 0);
  assert.equal(score({ website_status: "unchecked (network: ECONNREFUSED)", online_booking: "unknown", rating: "" }).distress_score, 0);
  const now = new Date("2026-12-05");
  assert.equal(score({ website_status: "ok", online_booking: "yes", rating: "3.4", last_review_date: "2026-08-01" }, now).distress_score, 3);
  assert.equal(score({ website_status: "ok", online_booking: "yes", rating: "3.5", last_review_date: "2026-10-01" }, now).distress_score, 0);
});
await t("robots.txt parsing: '*' Disallow / blocks; other agents or paths don't", () => {
  assert.equal(robotsBlocksHome("User-agent: *\nDisallow: /"), true);
  assert.equal(robotsBlocksHome("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin"), false);
  assert.equal(robotsBlocksHome("User-agent: BadBot\nUser-agent: *\nDisallow: /"), true);
  assert.equal(robotsBlocksHome(""), false);
});
await t("checkSite: none / ok-no-booking / booking / broken", async () => {
  assert.equal((await checkSite("")).website_status, "none");
  assert.deepEqual((await checkSite("https://loopdental.example/", { fetchImpl: mockFetch })).online_booking, "no");
  assert.equal((await checkSite("https://booked.example/", { fetchImpl: mockFetch })).online_booking, "yes");
  assert.equal((await checkSite("https://gone.example/", { fetchImpl: mockFetch })).website_status, "broken (ENOTFOUND)");
  assert.equal((await checkSite("https://walled.example/", { fetchImpl: mockFetch })).website_status, "unchecked (robots.txt)");
  assert.match((await checkSite("https://blocked.example/", { fetchImpl: mockFetch })).website_status, /^unchecked \(network: ECONNREFUSED\)/);
});
await t("toCsv quotes commas and quotes", () => {
  const csv = toCsv([{ name: 'A, "B"', rank: 1 }]);
  assert.match(csv, /"A, ""B"""/);
});

const out = mkdtempSync(join(tmpdir(), "t02-"));
let res;
await t("run end-to-end (mocked): ranked CSV + receipt + task-02.log, pitchable rows first on ties, $0", async () => {
  res = await run({ city: "Chicago", region: "IL", type: "dentist", out: join(out, "task-02-lists"), fetchImpl: mockFetch, log: () => {}, now: new Date("2026-12-05T12:00:00Z") });
  assert.ok(res.csvPath.endsWith("chicago-dentist-2026-12-05.csv"));
  assert.deepEqual(res.rows.map(r => [r.name, r.distress_score]),
    [["Lakeview Smiles", 5], ["Aardvark Dental", 5], ["Gone Dental", 5], ["Loop Dental", 2], ["Booked Up Dental", 0], ["Walled Dental", 0]]);
  const logTxt = readFileSync(join(out, "task-02.log"), "utf8");
  assert.match(logTxt, /6 rows ->/); assert.match(logTxt, /1\. \[5\] Lakeview Smiles/);
  assert.ok(res.rows.every(r => r.rating === "" && r.review_count === "" && r.last_review_date === ""));
  const rc = JSON.parse(readFileSync(res.receiptPath, "utf8"));
  assert.equal(rc.costUsd, 0); assert.equal(rc.llmCalls, 0); assert.equal(rc.rows, 6); assert.equal(rc.warning, undefined); assert.match(rc.attribution, /OpenStreetMap/);
});

await t("receipt warns when most homepage checks hit network errors (sandboxed run)", async () => {
  const blockedFetch = async (u, o) => /nominatim|interpreter/.test(String(u)) ? mockFetch(u, o) : (() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); })();
  const r = await run({ city: "Chicago", region: "IL", out: join(out, "b"), fetchImpl: blockedFetch, log: () => {}, logFile: join(out, "b.log") });
  assert.match(r.receipt.warning, /outbound HTTP is probably blocked/);
  assert.ok(r.rows.filter(x => x.website).every(x => x.distress_score === 0 && /^unchecked/.test(x.website_status)));
});

// Contract with TASK-03's mapper (antfarm PR #4). Runs when that file sits beside this folder.
const mapperPath = join(here, "../task-03-prospect-site/map-prospects.mjs");
if (existsSync(mapperPath)) {
  await t("TASK-03 map-prospects reads this CSV (top no-website row maps with source coords)", async () => {
    const m = await import(pathToFileURL(mapperPath).href);
    const rows = m.readSource(res.csvPath).map(m.pick);
    const top = rows[0];
    assert.equal(top.name, "Lakeview Smiles"); assert.equal(top.score, "5"); assert.equal(top.street, "100 W Belmont Ave");
    assert.equal(top.region, "IL"); assert.equal(top.postal, "60657"); assert.equal(m.phoneE164(top.phone), "+13125550101");
    const mout = mkdtempSync(join(tmpdir(), "t02m-"));
    const r = await m.run([res.csvPath], { out: mout, log: () => {}, noGeocode: true, cachePath: join(mout, ".gc.json") });
    assert.equal(r.built.length, 1); assert.equal(r.built[0].geo, "source");
    assert.equal(r.skipped.length, 1); assert.match(r.skipped[0].reason, /missing phone/);
    rmSync(mout, { recursive: true, force: true });
  });
} else console.log("skip TASK-03 mapper contract test (../task-03-prospect-site not present on this branch)");

rmSync(out, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
