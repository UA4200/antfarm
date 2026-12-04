// Self-check for TASK-03 builds. Zero deps. Run: node build.test.mjs
// Exits 1 on any failure. For the scored gate, also run TASK-09 audit.mjs (PR UA4200/antfarm#2) against the served dist and require >= 85.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(readFileSync(join(here, "business.json"), "utf8"));
let fails = 0;
const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); if (!c) fails++; };
function build(cfg) {
  const d = mkdtempSync(join(tmpdir(), "t03-"));
  writeFileSync(join(d, "b.json"), JSON.stringify(cfg));
  execFileSync("node", [join(here, "build.mjs"), join(d, "b.json"), join(d, "dist")], { stdio: "pipe" });
  const r = f => readFileSync(join(d, "dist", f), "utf8");
  return { html: r("index.html"), robots: r("robots.txt"), llms: r("llms.txt") };
}
// demo mode (default)
const demo = build({ ...base, sameAs: ["https://example.com/profile"], demo: { enabled: true, preparedFor: "Test Biz" } });
ok(/Demo preview prepared for Test Biz/.test(demo.html), "demo banner visible");
ok(/name="robots" content="noindex/.test(demo.html), "demo page is noindex");
ok(/Disallow: \//.test(demo.robots), "demo robots.txt disallows all");
ok(/not their official website/.test(demo.llms), "llms.txt carries demo note");
const ld = [...demo.html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(m => JSON.parse(m[1]));
ok(ld.length === 2, "two JSON-LD blocks parse");
ok(ld[0].sameAs?.[0] === "https://example.com/profile", "sameAs emitted");
ok((demo.html.match(/href="tel:/g) || []).length >= 3, "click-to-call links present");
ok(/id="services"/.test(demo.html) && /id="reviews"/.test(demo.html) && /class="map"/.test(demo.html) && /id="book"/.test(demo.html), "services, reviews, map, booking sections present");
// live mode
const live = build({ ...base, demo: { enabled: false } });
ok(!/demo-banner/.test(live.html) && !/noindex/.test(live.html), "live mode: no banner, indexable");
ok(/Allow: \//.test(live.robots), "live robots.txt allows");
// validation rejects bad config
let threw = false; try { build({ ...base, phoneE164: "555" }); } catch { threw = true; }
ok(threw, "invalid phone rejected");
console.log(fails ? `${fails} FAILED` : "ALL PASS");
process.exit(fails ? 1 : 0);
