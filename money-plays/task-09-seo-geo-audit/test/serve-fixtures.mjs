// Serves fixtures/good and fixtures/poor on local ports and audits both. Offline, $0.
// Usage: node test/serve-fixtures.mjs [outDir]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { auditUrl } from '../audit.mjs';
import { buildPdf } from '../src/report.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
export function serve(site) {
  const srv = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    try {
      const body = await readFile(join(root, site, file));
      res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain' }); res.end(body);
    } catch { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html><body>Not found</body></html>'); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}/` })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? './logs/task-09-build');
  for (const [site, name] of [['good', 'Bright Smile Dental (DEMO)'], ['poor', "Joe's Plumbing (DEMO)"]]) {
    const { srv, url } = await serve(site);
    const r = await auditUrl(url, { business: name });
    srv.close();
    const dir = join(out, `demo-${site}`); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
    writeFileSync(join(dir, 'report.pdf'), buildPdf(r));
    appendFileSync(join(out, 'run.log'), `${new Date().toISOString()} demo=${site} overall=${r.overall} grade=${r.grade} cost_usd=0 out=${dir}\n`);
    console.log(`demo-${site}: ${r.overall}/100 (${r.grade}) -> ${join(dir, 'report.pdf')}`);
  }
}
