import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { robotsAllows, extract } from '../src/html.mjs';
import { buildPdf } from '../src/report.mjs';
import { auditUrl } from '../audit.mjs';
import { serve } from './serve-fixtures.mjs';

test('robots.txt group matching', () => {
  const r = 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nUser-agent: PerplexityBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\n';
  assert.equal(robotsAllows(r, 'GPTBot'), false);
  assert.equal(robotsAllows(r, 'PerplexityBot'), false, 'shared group applies to every listed agent');
  assert.equal(robotsAllows(r, 'Google-Extended'), true, 'falls back to *');
  assert.equal(robotsAllows(r, 'Google-Extended', '/admin/x'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\nAllow: /$', 'x', '/'), true, 'longest match wins, $ anchor');
  assert.equal(robotsAllows(null, 'GPTBot'), true);
});

test('extracts head, schema graph and NAP signals', () => {
  const x = extract('<html lang="en"><head><title>A &amp; B</title><script type="application/ld+json">{"@graph":[{"@type":"Plumber","telephone":"555-010-0001"}]}</script></head>' +
    '<body><h1>Hi</h1><a href="tel:5550100001">Call</a><img src=a.jpg></body></html>');
  assert.equal(x.title, 'A & B');
  assert.equal(x.jsonLd[0]['@type'], 'Plumber');
  assert.deepEqual(x.telLinks, ['tel:5550100001']);
  assert.equal(x.images.missingAlt, 1);
});

test('good fixture outscores poor fixture end-to-end, and PDFs are valid', async () => {
  const results = {};
  for (const site of ['good', 'poor']) {
    const { srv, url } = await serve(site);
    try { results[site] = await auditUrl(url); } finally { srv.close(); }
  }
  const { good, poor } = results;
  assert.ok(good.overall >= 85, `good=${good.overall}`);
  assert.ok(poor.overall <= 40, `poor=${poor.overall}`);
  assert.equal(good.cost_usd, 0);
  const geo = poor.categories.find((c) => c.id === 'geo').checks.find((k) => k.id === 'ai_crawlers');
  assert.match(geo.detail, /GPTBot.*ClaudeBot.*PerplexityBot/);
  assert.equal(poor.categories.find((c) => c.id === 'schema').checks.find((k) => k.id === 'ld_valid').status, 'fail');

  const dir = mkdtempSync(join(tmpdir(), 'seo-'));
  for (const [k, r] of Object.entries(results)) {
    const buf = buildPdf(r);
    assert.equal(buf.subarray(0, 8).toString('latin1'), '%PDF-1.4');
    // xref offsets must point at "N 0 obj"
    const s = buf.toString('latin1');
    const xref = Number(s.match(/startxref\n(\d+)/)[1]);
    const offs = s.slice(xref).split('\n').slice(3).filter((l) => / n $/.test(l)).map((l) => Number(l.slice(0, 10)));
    offs.forEach((o, i) => assert.ok(s.startsWith(`${i + 1} 0 obj`, o), `obj ${i + 1} offset`));
    const f = join(dir, `${k}.pdf`); writeFileSync(f, buf);
    const pt = spawnSync('pdftotext', [f, '-'], { encoding: 'utf8' });
    if (pt.error) continue; // pdftotext not installed (e.g., stock macOS): structural check above still ran
    assert.equal(pt.status, 0, pt.stderr);
    assert.match(pt.stdout, /SEO \+ AI-Search Audit/);
    assert.match(pt.stdout, new RegExp(`${r.overall}`));
  }
});

test('markdown queue parsing, next-N cursor and teaser file', async () => {
  const { parseQueue } = await import('../audit.mjs');
  const q = parseQueue('# Queue\n\n- https://a.example.com/\n1. [ ] `b.example.org`\n* [Shop](https://c.example.net/x).\nnotes about the week\n- https://a.example.com/\n');
  assert.deepEqual(q, ['https://a.example.com/', 'b.example.org', 'https://c.example.net/x']);

  const { srv, url } = await serve('poor');
  try {
    const dir = mkdtempSync(join(tmpdir(), 'q-'));
    const queue = join(dir, 'queue.md'), cursor = join(dir, '.cursor'), out = join(dir, 'out');
    writeFileSync(queue, `- ${url}\n- ${url}/second\n`);
    // async child: the fixture server lives in this process, so spawnSync would deadlock it
    const { execFile } = await import('node:child_process');
    const run = () => new Promise((res) => execFile(process.execPath, ['audit.mjs', '--urls', queue, '--limit', '1', '--cursor', cursor, '--teasers', '--out', out],
      (err, stdout) => res({ status: err ? err.code ?? 1 : 0, stdout })));
    assert.equal((await run()).status, 0);
    assert.equal((await run()).status, 0);
    const third = await run();
    assert.match(third.stdout, /Queue empty/);
    const { readFileSync, readdirSync } = await import('node:fs');
    assert.equal(readFileSync(cursor, 'utf8').trim().split('\n').length, 2);
    const t = readdirSync(out).find((f) => f.startsWith('task-09-teasers-'));
    const body = readFileSync(join(out, t), 'utf8');
    assert.match(body, /DRAFTS ONLY/);
    assert.equal((body.match(/^1\. /gm) ?? []).length, 2, 'one teaser per audited site');
  } finally { srv.close(); }
});
