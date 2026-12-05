// Regression fixtures for Dot's review (DOT-20261205-PR-ANT-02): approved-host boundary,
// error pages are failures (never scored), and every audit gets its own evidence folder.
// Offline: local HTTP servers only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditUrl } from '../audit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const goodHtml = readFileSync(join(root, 'fixtures', 'good', 'index.html'));

/** routes: path -> (req, res, port) handler. Records the Host header of every request. */
function server(routes) {
  const hosts = [];
  const srv = createServer((req, res) => {
    hosts.push(req.headers.host);
    const p = new URL(req.url, 'http://x').pathname;
    const h = routes[p];
    if (h) return h(req, res, srv.address().port);
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('nope');
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, hosts, base: `http://127.0.0.1:${srv.address().port}` })));
}
const page = (_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(goodHtml); };

test('a redirect off the approved host is refused and the other host is never fetched', async () => {
  const { srv, hosts, base } = await server({
    '/': (_q, res, port) => { res.writeHead(302, { location: `http://localhost:${port}/landing` }); res.end(); },
    '/landing': page,
  });
  try {
    await assert.rejects(auditUrl(`${base}/`), /outside the approved host/);
    assert.ok(hosts.every((h) => h.startsWith('127.0.0.1')), `requests reached: ${hosts}`);
  } finally { srv.close(); }
});

test('a redirect within the approved host is followed', async () => {
  const { srv, base } = await server({
    '/old': (_q, res) => { res.writeHead(301, { location: '/' }); res.end(); },
    '/': page,
  });
  try {
    const r = await auditUrl(`${base}/old`);
    assert.equal(new URL(r.final_url).pathname, '/');
    assert.ok(r.overall > 0);
  } finally { srv.close(); }
});

for (const status of [404, 500]) {
  test(`an HTTP ${status} page is a failed audit, not a score`, async () => {
    const { srv, base } = await server({
      '/': (_q, res) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(goodHtml); },
    });
    try {
      await assert.rejects(auditUrl(`${base}/`), (e) => {
        assert.match(e.message, new RegExp(`HTTP ${status}`));
        assert.equal(e.retriable, status >= 500);
        return true;
      });
    } finally { srv.close(); }
  });
}

const cli = (args) => new Promise((res) => execFile(process.execPath, ['audit.mjs', ...args], { cwd: root },
  (err, stdout, stderr) => res({ status: err ? err.code ?? 1 : 0, stdout, stderr })));

test('queue mode: an error page writes no report and does not advance the cursor', async () => {
  const { srv, base } = await server({ '/': (_q, res) => { res.writeHead(503); res.end('down'); } });
  try {
    const dir = mkdtempSync(join(tmpdir(), 'seo-err-'));
    const queue = join(dir, 'q.md'), cursor = join(dir, '.cursor'), out = join(dir, 'out');
    writeFileSync(queue, `- ${base}/\n`);
    const r = await cli(['--urls', queue, '--cursor', cursor, '--teasers', '--out', out]);
    assert.equal(r.status, 1);
    assert.ok(!existsSync(cursor) || readFileSync(cursor, 'utf8').trim() === '', 'failed URL must stay in the queue');
    assert.deepEqual(readdirSync(out).filter((f) => !f.startsWith('task-09-teasers-') && f !== 'run.log'), []);
    assert.match(readFileSync(join(out, 'run.log'), 'utf8'), /ERROR .*HTTP 503.*retriable=true/);
  } finally { srv.close(); }
});

test('two audits of the same host on the same day keep separate evidence', async () => {
  const { srv, base } = await server({ '/': page });
  try {
    const out = join(mkdtempSync(join(tmpdir(), 'seo-ev-')), 'out');
    assert.equal((await cli(['--url', `${base}/`, '--out', out])).status, 0);
    assert.equal((await cli(['--url', `${base}/`, '--out', out])).status, 0);
    const dirs = readdirSync(out).filter((f) => f !== 'run.log');
    assert.equal(dirs.length, 2, `report dirs: ${dirs}`);
    const ids = dirs.map((d) => JSON.parse(readFileSync(join(out, d, 'report.json'), 'utf8')).evidence_id);
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual(ids.sort(), dirs.sort(), 'folder name is the evidence id');
  } finally { srv.close(); }
});
