#!/usr/bin/env node
// TASK-09 SEO/GEO audit agent. Usage:
//   node audit.mjs --url https://example.com [--business "Name"] [--out DIR] [--psi]
//   node audit.mjs --urls urls.txt --out DIR        (one URL per line; batch mode)
// $0: plain HTTP fetches + optional keyless Google PageSpeed Insights. No paid APIs, no LLM calls.
import { writeFileSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { fetchSite } from './src/fetch.mjs';
import { extract } from './src/html.mjs';
import { score } from './src/checks.mjs';
import { buildPdf, summarize } from './src/report.mjs';

export async function auditUrl(url, { business, psi = false, now = new Date() } = {}) {
  const fetched = await fetchSite(url, { psi });
  const notes = [];
  if (fetched.status >= 400) notes.push(`Page returned HTTP ${fetched.status}; scores reflect the error page.`);
  if (psi && !fetched.psi) notes.push(`PageSpeed Insights unavailable (${fetched.psiError}); speed uses server timing only.`);
  const x = extract(fetched.body);
  const s = score(x, fetched);
  const result = { task: 'TASK-09 SEO/GEO audit', url, final_url: fetched.finalUrl, business: business ?? null, audited_at: now.toISOString(),
    http_status: fetched.status, cost_usd: 0, ...s, notes };
  result.summary = summarize(result);
  return result;
}

const rootCause = (e) => { let c = e; while (c?.cause) c = c.cause; return c?.code ? `${c.code}: ${c.message}` : String(c?.message ?? e); };

async function main() {
  const { values: a } = parseArgs({ options: {
    url: { type: 'string' }, urls: { type: 'string' }, business: { type: 'string' },
    out: { type: 'string', default: './logs/task-09-build' }, psi: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' } } });
  if (a.help || (!a.url && !a.urls)) { console.log('Usage: node audit.mjs --url URL [--business NAME] [--out DIR] [--psi] | --urls FILE'); process.exit(a.help ? 0 : 2); }
  const urls = a.url ? [a.url] : readFileSync(a.urls, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const outRoot = resolve(a.out); mkdirSync(outRoot, { recursive: true });
  let failures = 0;
  for (const raw of urls) {
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const r = await auditUrl(url, { business: a.business, psi: a.psi });
      const slug = `${new URL(r.final_url).hostname.replace(/[^a-z0-9.-]/gi, '_')}-${r.audited_at.slice(0, 10)}`;
      const dir = join(outRoot, slug); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
      writeFileSync(join(dir, 'report.pdf'), buildPdf(r));
      appendFileSync(join(outRoot, 'run.log'), `${new Date().toISOString()} url=${url} status=${r.http_status} overall=${r.overall} grade=${r.grade} cost_usd=0 out=${dir}\n`);
      console.log(`${url}: ${r.overall}/100 (${r.grade}) -> ${join(dir, 'report.pdf')}`);
    } catch (e) {
      failures++;
      appendFileSync(join(outRoot, 'run.log'), `${new Date().toISOString()} url=${url} ERROR ${rootCause(e)}\n`);
      console.error(`${url}: FAILED ${rootCause(e)}`);
    }
  }
  process.exit(failures ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
