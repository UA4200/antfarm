#!/usr/bin/env node
// TASK-09 SEO/GEO audit agent. Usage:
//   node audit.mjs --url https://example.com [--business "Name"] [--out DIR] [--psi]
//   node audit.mjs --urls urls.txt --out DIR        (one URL per line; batch mode)
//   node audit.mjs --urls queue.md --limit 5 --cursor DIR/.cursor --teasers --out logs/task-09-reports
//        nightly queue mode: next N unaudited URLs, plus a 3-issue teaser file (draft only, never sent)
// $0: plain HTTP fetches + optional keyless Google PageSpeed Insights. No paid APIs, no LLM calls.
import { writeFileSync, mkdirSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { fetchSite } from './src/fetch.mjs';
import { extract } from './src/html.mjs';
import { score } from './src/checks.mjs';
import { buildPdf, summarize } from './src/report.mjs';

export async function auditUrl(url, { business, psi = false, now = new Date() } = {}) {
  const fetched = await fetchSite(url, { psi });
  const notes = [];
  if (psi && !fetched.psi) notes.push(`PageSpeed Insights unavailable (${fetched.psiError}); speed uses server timing only.`);
  const x = extract(fetched.body);
  const s = score(x, fetched);
  const result = { task: 'TASK-09 SEO/GEO audit', evidence_id: evidenceId(fetched.finalUrl, now), url, final_url: fetched.finalUrl, redirects: fetched.redirects, business: business ?? null, audited_at: now.toISOString(),
    http_status: fetched.status, cost_usd: 0, ...s, notes };
  result.summary = summarize(result);
  return result;
}

/** Unique per audit: host + UTC timestamp + short hash. Used as the report folder name. */
export function evidenceId(finalUrl, at) {
  const host = new URL(finalUrl).hostname.replace(/[^a-z0-9.-]/gi, '_');
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const hash = createHash('sha256').update(`${finalUrl}|${at.toISOString()}|${process.pid}|${Math.random()}`).digest('hex').slice(0, 8);
  return `${host}-${stamp}-${hash}`;
}

// Accepts plain lists and markdown queues: bullets, numbering, checkboxes, links, inline code.
export function parseQueue(text) {
  const out = [];
  for (let l of text.split(/\r?\n/)) {
    l = l.trim();
    if (!l || l.startsWith('#') || l.startsWith('<!--')) continue;
    const m = l.match(/https?:\/\/[^\s)>\]`'"]+/i) ?? l.replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '').replace(/`/g, '').match(/^([a-z0-9-]+\.)+[a-z]{2,}(\/[^\s]*)?$/i);
    if (m) { const u = m[0].replace(/[.,;]+$/, ''); if (!out.includes(u)) out.push(u); }
  }
  return out;
}

export function teaser(r) {
  const top = r.fixes.slice(0, 3);
  const lines = [`## ${r.business ?? new URL(r.final_url).hostname} (${r.overall}/100, grade ${r.grade})`, ''];
  if (!top.length) lines.push('- No material issues found.');
  top.forEach((f, i) => lines.push(`${i + 1}. **${f.label}** (${f.category}). ${f.fix ?? ''}`.trim()));
  return lines.join('\n') + '\n';
}

const rootCause = (e) => { let c = e; while (c?.cause) c = c.cause; return c?.code ? `${c.code}: ${c.message}` : String(c?.message ?? e); };

async function main() {
  const { values: a } = parseArgs({ options: {
    url: { type: 'string' }, urls: { type: 'string' }, business: { type: 'string' },
    out: { type: 'string', default: './logs/task-09-build' }, psi: { type: 'boolean', default: false },
    limit: { type: 'string' }, cursor: { type: 'string' }, teasers: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' } } });
  if (a.help || (!a.url && !a.urls)) { console.log('Usage: node audit.mjs --url URL [--business NAME] [--out DIR] [--psi] | --urls FILE'); process.exit(a.help ? 0 : 2); }
  let urls = a.url ? [a.url] : parseQueue(readFileSync(a.urls, 'utf8'));
  const done = a.cursor && existsSync(a.cursor) ? new Set(readFileSync(a.cursor, 'utf8').split('\n').filter(Boolean)) : new Set();
  urls = urls.filter((u) => !done.has(u));
  if (a.limit) urls = urls.slice(0, Number(a.limit));
  const outRoot = resolve(a.out); mkdirSync(outRoot, { recursive: true });
  if (!urls.length) { appendFileSync(join(outRoot, 'run.log'), `${new Date().toISOString()} queue empty, nothing to audit\n`); console.log('Queue empty: nothing to audit.'); return; }
  const teaserFile = a.teasers ? join(outRoot, `task-09-teasers-${new Date().toISOString().slice(0, 10)}.md`) : null;
  if (teaserFile && !existsSync(teaserFile)) writeFileSync(teaserFile, `# TASK-09 teasers ${new Date().toISOString().slice(0, 10)}\n\nDRAFTS ONLY. Do not send; Nathan sends.\n\n`);
  let failures = 0;
  for (const raw of urls) {
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const r = await auditUrl(url, { business: a.business, psi: a.psi });
      const dir = join(outRoot, r.evidence_id); mkdirSync(dir); // throws if it exists: never overwrite evidence
      writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
      writeFileSync(join(dir, 'report.pdf'), buildPdf(r));
      appendFileSync(join(outRoot, 'run.log'), `${new Date().toISOString()} url=${url} evidence=${r.evidence_id} status=${r.http_status} overall=${r.overall} grade=${r.grade} cost_usd=0 out=${dir}\n`);
      if (teaserFile) appendFileSync(teaserFile, teaser(r) + `\nFull report: ${join(dir, 'report.pdf')}\n\n`);
      if (a.cursor) appendFileSync(a.cursor, raw + '\n');
      console.log(`${url}: ${r.overall}/100 (${r.grade}) -> ${join(dir, 'report.pdf')}`);
    } catch (e) {
      failures++;
      appendFileSync(join(outRoot, 'run.log'), `${new Date().toISOString()} url=${url} ERROR ${rootCause(e)} retriable=${e.retriable ?? true}\n`);
      console.error(`${url}: FAILED ${rootCause(e)}`);
    }
  }
  process.exit(failures ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
