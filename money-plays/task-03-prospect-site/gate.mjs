// TASK-09 score gate for TASK-03 sites. Zero deps. Uses TASK-09's audit.mjs read-only (imports auditUrl).
// Usage: node gate.mjs [--min 85] [--gate launch|preview] [--base http://127.0.0.1:8093] [--audit /path/to/audit.mjs]
//
// For every sites/<slug>/ it reports two scores:
//   preview: the live demo at <base>/<slug>/ exactly as a prospect sees it. Demo mode is noindex and blocks crawlers
//            on purpose, the preview server has no HTTPS, and the auditor reads robots/llms/sitemap from the server root,
//            so a correct demo preview tops out around 75-80. Reported, not gated, by default.
//   launch:  the same prospects/<slug>.json rebuilt with demo mode OFF, served at its own root on a throwaway
//            127.0.0.1 port, so the score reflects what the business would get. Only the HTTPS check is excluded
//            (a local server can't do HTTPS; the real host must). This is the gated score by default.
// Exit 1 if any gated score < --min, or any audit fails. Writes gate-report.json next to this file.
// --audit defaults to the in-repo TASK-09 auditor (../task-09-seo-geo-audit/audit.mjs, from PR #2).
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, extname, normalize } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const { values: a } = parseArgs({ options: {
  min: { type: "string", default: "85" }, gate: { type: "string", default: "launch" },
  base: { type: "string", default: "http://127.0.0.1:8093" },
  audit: { type: "string", default: join(here, "..", "task-09-seo-geo-audit", "audit.mjs") },
  sites: { type: "string", default: join(here, "sites") }, prospects: { type: "string", default: join(here, "prospects") },
  help: { type: "boolean", short: "h" } } });
if (a.help) { console.log("Usage: node gate.mjs [--min 85] [--gate launch|preview] [--base URL] [--audit PATH]"); process.exit(0); }
if (!["launch", "preview"].includes(a.gate)) { console.error("--gate must be launch or preview"); process.exit(2); }
if (!existsSync(a.audit)) { console.error(`audit.mjs not found: ${a.audit} (pass --audit)`); process.exit(2); }
const MIN = Number(a.min);
const { auditUrl } = await import(pathToFileURL(resolve(a.audit)).href);

// Same formula as TASK-09 checks.mjs: pass 1, warn 0.5, fail 0, na excluded; category = weighted mean; overall = mean.
const VALUE = { pass: 1, warn: 0.5, fail: 0 };
const grade = s => s >= 90 ? "A" : s >= 80 ? "B" : s >= 65 ? "C" : s >= 50 ? "D" : "F";
function rescore(r, excludeIds) {
  const cats = r.categories.map(c => {
    const scored = c.checks.filter(k => k.status !== "na" && !excludeIds.includes(k.id));
    const w = scored.reduce((s, k) => s + k.weight, 0);
    return w ? Math.round(scored.reduce((s, k) => s + k.weight * VALUE[k.status], 0) / w * 100) : 0;
  });
  const overall = Math.round(cats.reduce((s, x) => s + x, 0) / cats.length);
  const fixes = r.categories.flatMap(c => c.checks.filter(k => (k.status === "fail" || k.status === "warn") && !excludeIds.includes(k.id))
    .map(k => ({ id: k.id, label: k.label, status: k.status, detail: k.detail, impact: k.weight * (1 - VALUE[k.status]) })))
    .sort((x, y) => y.impact - x.impact);
  return { overall, grade: grade(overall), fixes };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript", ".txt": "text/plain", ".xml": "application/xml" };
function serve(dir) {
  return new Promise(res => {
    const srv = createServer((req, rsp) => {
      let p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
      if (p.endsWith("/")) p += "index.html";
      const f = join(dir, p);
      if (!f.startsWith(dir) || !existsSync(f) || statSync(f).isDirectory()) { rsp.writeHead(404); return rsp.end("not found"); }
      // gzip like the production nginx does, so "Text compression" isn't a false fail
      const gz = /gzip/.test(req.headers["accept-encoding"] || "");
      rsp.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream", ...(gz ? { "content-encoding": "gzip" } : {}) });
      rsp.end(gz ? gzipSync(readFileSync(f)) : readFileSync(f));
    }).listen(0, "127.0.0.1", () => res(srv));
  });
}

async function launchAudit(slug) {
  const cfgPath = join(a.prospects, `${slug}.json`);
  if (!existsSync(cfgPath)) return { error: "no prospects/<slug>.json" };
  const tmp = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    writeFileSync(join(tmp, "cfg.json"), JSON.stringify({ ...cfg, demo: { ...(cfg.demo || {}), enabled: false } }));
    execFileSync("node", [join(here, "site", "build.mjs"), join(tmp, "cfg.json"), join(tmp, "dist")], { stdio: "pipe" });
    const srv = await serve(join(tmp, "dist"));
    try { return await auditUrl(`http://127.0.0.1:${srv.address().port}/`); } finally { srv.close(); }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

const slugs = readdirSync(a.sites).filter(s => statSync(join(a.sites, s)).isDirectory() && !s.endsWith(".tmp")).sort();
if (!slugs.length) { console.error(`No sites in ${a.sites}. Run node build-all.mjs first.`); process.exit(1); }
const rows = [];
let bad = 0;
for (const slug of slugs) {
  const row = { slug };
  try { const r = await auditUrl(`${a.base.replace(/\/$/, "")}/${slug}/`); row.preview = { overall: r.overall, grade: r.grade, status: r.http_status }; }
  catch (e) { row.preview = { error: String(e.cause?.code || e.message) }; }
  try {
    const r = await launchAudit(slug);
    if (r.error) row.launch = r;
    else { const s = rescore(r, ["https"]); row.launch = { ...s, raw: r.overall, excluded: ["https"] }; }
  } catch (e) { row.launch = { error: String(e.stderr || e.message).trim().split("\n")[0] }; }
  const g = row[a.gate];
  row.pass = g && !g.error && g.overall >= MIN && (a.gate !== "preview" || g.status === 200);
  if (!row.pass) bad++;
  rows.push(row);
}

const fmt = s => s?.error ? `ERR ${s.error}` : s ? `${s.overall} ${s.grade}` : "-";
const w = Math.max(4, ...rows.map(r => r.slug.length));
console.log(`\nTASK-09 gate: ${a.gate} score >= ${MIN}   (audit: ${a.audit})\n`);
console.log(`${"site".padEnd(w)}  preview   launch    result`);
for (const r of rows) console.log(`${r.slug.padEnd(w)}  ${fmt(r.preview).padEnd(8)}  ${fmt(r.launch).padEnd(8)}  ${r.pass ? "PASS" : "FAIL"}`);
for (const r of rows) {
  const f = r.launch?.fixes?.slice(0, 5) || [];
  if (f.length) console.log(`\n${r.slug} top launch fixes:\n` + f.map(x => `  - ${x.label} [${x.status}]: ${x.detail}`).join("\n"));
}
writeFileSync(join(here, "gate-report.json"), JSON.stringify({ at: new Date().toISOString(), gate: a.gate, min: MIN, audit: a.audit, rows }, null, 2) + "\n");
console.log(`\n${rows.length - bad}/${rows.length} pass. Report: ${join(here, "gate-report.json")}`);
process.exit(bad ? 1 : 0);
