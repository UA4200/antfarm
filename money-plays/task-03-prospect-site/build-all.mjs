// Builds every prospects/<slug>.json into sites/<slug>/ for the multi-site server.
// Usage: node build-all.mjs [prospectsDir] [sitesDir]
// Nightly pipeline: node map-prospects.mjs <task02-output.csv|json> && node build-all.mjs && node gate.mjs
// Fails the whole run if any site fails to build or its self-check fails.
import { readdirSync, existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const pdir = resolve(process.argv[2] || join(here, "prospects"));
const sdir = resolve(process.argv[3] || join(here, "sites"));
mkdirSync(sdir, { recursive: true });
const slugs = readdirSync(pdir).filter(f => /^[a-z0-9-]+\.json$/.test(f)).map(f => basename(f, ".json"));
if (!slugs.length) { console.error(`No prospects/*.json (lowercase-slug names) in ${pdir}`); process.exit(1); }
let failed = 0;
for (const slug of slugs) {
  const out = join(sdir, slug);
  try {
    const cfg = JSON.parse(readFileSync(join(pdir, `${slug}.json`), "utf8"));
    if (cfg.demo?.enabled === false) console.warn(`WARN ${slug}: demo mode OFF (only for signed clients)`);
    const tmp = out + ".tmp";
    rmSync(tmp, { recursive: true, force: true });
    execFileSync("node", [join(here, "site", "build.mjs"), join(pdir, `${slug}.json`), tmp], { stdio: "pipe" });
    const html = readFileSync(join(tmp, "index.html"), "utf8");
    // assets are relative, so subfolder hosting works; confirm before swapping in
    if (!/href="styles\.css"/.test(html)) throw new Error("expected relative asset paths");
    rmSync(out, { recursive: true, force: true });
    execFileSync("mv", [tmp, out]);
    console.log(`OK   ${slug} -> /${slug}/`);
  } catch (e) { failed++; console.error(`FAIL ${slug}: ${(e.stderr || e.message).toString().trim()}`); }
}
// Root page deliberately lists nothing, so one prospect can't discover another's preview.
writeFileSync(join(sdir, "index.html"), "<!doctype html><meta charset=utf-8><meta name=robots content=noindex><title>Preview</title><p>Nothing to see here.</p>\n");
writeFileSync(join(sdir, "robots.txt"), "User-agent: *\nDisallow: /\n");
writeFileSync(join(sdir, "health"), "ok\n");
console.log(`${slugs.length - failed}/${slugs.length} built into ${sdir}`);
process.exit(failed ? 1 : 0);
