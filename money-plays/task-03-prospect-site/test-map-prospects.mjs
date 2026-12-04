// Test for map-prospects.mjs. Zero deps, no network (the geocoder is mocked). Run: node test-map-prospects.mjs
// Fixture rows are fictional (555 numbers, Test St).
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { run, parseCsv, phoneE164, splitAddress } from "./map-prospects.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let fails = 0;
const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); if (!c) fails++; };
const quiet = () => {};
const d = mkdtempSync(join(tmpdir(), "map-"));
const csv = join(d, "chicago-dentists-2026-12-03.csv");
writeFileSync(csv, [
  "name,address,public_phone,website,review_count,last_review_date,distress_score,category,lat,lng",
  '"Sample Smiles Dental","10 Test St, Chicago, IL 60601",(555) 010-0101,none,12,2026-08-01,9,Dentist,41.88,-87.63',
  '"Missing Phone Dental","20 Test St, Chicago, IL 60601",,none,3,2026-01-01,8,Dentist,41.89,-87.62',
  '"Sample Smiles Dental","10 Test St, Chicago, IL 60601",555-010-0101,,12,2026-08-01,7,Dentist,41.88,-87.63',
  '"Geocode Me Dental","30 Test St, Chicago, IL 60601",(555) 010-0103,none,5,2026-05-01,6,Dentist,,',
  '"Nowhere Dental","40 Nowhere Rd, Chicago, IL 60601",(555) 010-0104,none,1,2025-01-01,5,Dentist,,',
].join("\n") + "\n");

// Mock geocoder: knows "30 Test St" only; counts calls.
let calls = 0;
const mock = async addr => { calls++; return /30 test st/i.test(addr) ? { lat: 41.9, lng: -87.6 } : null; };
const read = (out, f) => JSON.parse(readFileSync(join(out, f), "utf8"));
const byName = (out, n) => readdirSync(out).map(f => [f, read(out, f)]).find(([, c]) => c.name === n);

// unit bits
const q = parseCsv('a,b\n"x, y","q""z"\n')[0];
ok(q.a === "x, y" && q.b === 'q"z', "CSV parser handles quotes and commas");
ok(phoneE164("(555) 010-0101") === "+15550100101" && phoneE164("12") === "", "phone normalised to E.164, junk rejected");
ok(splitAddress({ address: "10 Test St, Chicago, IL 60601" }).postal === "60601", "address split into street/city/region/postal");

// run 1: mock geocoder
const cachePath = join(d, ".geocache.json");
const out = join(d, "prospects");
const r1 = await run([csv], { out, limit: 0, log: quiet, geocode: mock, cachePath });
ok(r1.built.length === 2, "complete row + geocodable row mapped");
ok(r1.skipped.some(s => s.reason === "missing phone"), "missing-phone row skipped with reason");
ok(r1.skipped.some(s => /duplicate in input/.test(s.reason)), "duplicate row skipped with reason");
const [fA, cA] = byName(out, "Sample Smiles Dental");
ok(/^sample-smiles-dental-[0-9a-f]{6}\.json$/.test(fA), "slug = kebab(name)-<6 hex>");
ok(cA._geo === "source" && cA.geo.lat === 41.88 && cA.geo.lng === -87.63, "source coordinates used (_geo: source)");
const [, cG] = byName(out, "Geocode Me Dental");
ok(cG._geo === "nominatim" && cG.geo.lat === 41.9, "geocode fallback used when source has none (_geo: nominatim)");
ok(r1.skipped.some(s => s.label.endsWith(":6") && /^no coordinates/.test(s.reason)), "geocoder miss -> skipped 'no coordinates'");
ok(calls === 2, "geocoder called only for rows without source coords");
ok(existsSync(cachePath) && Object.keys(JSON.parse(readFileSync(cachePath, "utf8"))).length === 2, "hits and misses cached by normalised address");
ok(cA.demo.enabled === true && cA.demo.preparedFor === "Sample Smiles Dental", "demo mode on, preparedFor = name");
ok(cA.reviews.items.length === 0 && cA.reviews.count === 0, "no invented reviews");
ok(cA.email === "" && cA.hours.length === 0 && cA.faq.length === 0, "no invented email/hours/FAQ");
ok(Array.isArray(cA._todo) && cA._todo.some(t => /services/.test(t)), "generic services flagged in _todo");

// run 2: same input + same out: no overwrite, and no geocoder calls for already-mapped businesses
const before = readFileSync(join(out, fA), "utf8");
const n0 = calls;
const r2 = await run([csv], { out, limit: 0, log: quiet, geocode: mock, cachePath });
ok(r2.built.length === 0 && readdirSync(out).length === 2 && readFileSync(join(out, fA), "utf8") === before, "re-run keeps existing slugs, never overwrites");
ok(calls === n0, "re-run: cached miss not looked up again");

// run 3: fresh output dir, same cache -> cache hit, zero geocoder calls
const out3 = join(d, "p3");
const r3 = await run([csv], { out: out3, limit: 0, log: quiet, geocode: mock, cachePath });
ok(calls === n0 && r3.stats.cacheHits === 2 && byName(out3, "Geocode Me Dental")?.[1]._geo === "nominatim", "cache hit: same address never geocoded twice");

// run 4: --no-geocode
const out4 = join(d, "p4");
const r4 = await run([csv], { out: out4, limit: 0, log: quiet, geocode: mock, noGeocode: true, cachePath: join(d, "c4.json") });
ok(calls === n0 && r4.built.length === 1 && r4.skipped.filter(s => /geocoding off/.test(s.reason)).length === 2, "--no-geocode: source coords only, others skipped");

// run 5: geocoder error -> skipped, not cached (retried next run)
const out5 = join(d, "p5"), c5 = join(d, "c5.json");
const r5 = await run([csv], { out: out5, limit: 0, log: quiet, geocode: async () => { throw new Error("boom"); }, cachePath: c5 });
ok(r5.skipped.filter(s => /geocoder error: boom/.test(s.reason)).length === 2 && !Object.keys(existsSync(c5) ? JSON.parse(readFileSync(c5, "utf8")) : {}).length, "geocoder error skipped and not cached");

// generated configs must pass the real site builder
let built = true;
for (const f of readdirSync(out)) {
  try { execFileSync("node", [join(here, "site", "build.mjs"), join(out, f), join(d, "dist-" + f)], { stdio: "pipe" }); }
  catch (e) { built = false; console.error(String(e.stderr)); }
}
ok(built, "generated configs build with site/build.mjs");

console.log(fails ? `${fails} FAILED` : "ALL PASS");
process.exit(fails ? 1 : 0);
