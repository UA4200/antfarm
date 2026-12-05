// Regression fixtures for Dot's review (DOT-20261205-PR-ANT-02): replay, duplicate rows,
// overlapping runs and a crash part-way through a batch must never queue or send twice.
// Everything runs offline. "Live" mode uses test/fixtures/fake-sendmail.sh, which sends nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const FAKE = join(here, 'fixtures', 'fake-sendmail.sh');
const NOW = '2026-12-03T18:00:00Z';
const sampleCsv = readFileSync(join(root, 'data', 'sample-appointments.csv'), 'utf8');

function setup({ sendmail = false, csv = sampleCsv } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'recover-'));
  const config = JSON.parse(readFileSync(join(root, 'config.example.json'), 'utf8'));
  if (sendmail) config.channels.email = { transport: 'sendmail', sendmail_path: FAKE };
  const cfg = join(dir, 'config.json'); writeFileSync(cfg, JSON.stringify(config));
  const input = join(dir, 'appts.csv'); writeFileSync(input, csv);
  const out = join(dir, 'out');
  const log = join(dir, 'sendmail-calls.log');
  const run = (mode, env = {}) => spawnSync(process.execPath,
    ['recover.mjs', '--config', cfg, '--input', input, '--out', out, '--now', NOW, '--mode', mode],
    { cwd: root, encoding: 'utf8', env: { ...process.env, FAKE_SENDMAIL_LOG: log, RECOVERY_ALLOW_LIVE: '1', ...env } });
  const lastRun = () => {
    const f = readdirSync(out).filter((n) => n.startsWith('run-') && n.endsWith('.json')).sort().pop();
    return JSON.parse(readFileSync(join(out, f), 'utf8'));
  };
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const state = () => JSON.parse(readFileSync(join(out, 'state.json'), 'utf8'));
  return { dir, out, run, lastRun, calls, state };
}

test('replay: a second queue run queues nothing new', () => {
  const t = setup();
  assert.equal(t.run('queue').status, 0);
  assert.equal(t.lastRun().queued, 4);
  assert.equal(t.run('queue').status, 0);
  assert.equal(t.lastRun().queued, 0);
});

test('state records queued and sent separately (click-to-chat and outbox are never "sent")', () => {
  const t = setup();
  t.run('queue');
  const msgs = Object.values(t.state().messages);
  assert.equal(msgs.length, 4);
  assert.ok(msgs.every((m) => m.status === 'queued'), JSON.stringify(msgs));
});

test('queued messages are not sent again by a later live run', () => {
  const t = setup({ sendmail: true });
  assert.equal(t.run('queue').status, 0);
  assert.equal(t.run('live').status, 0);
  assert.deepEqual(t.calls(), [], 'queue then live must not hand already-queued email to sendmail');
});

test('duplicate input rows produce one message per key and per recipient', () => {
  const lines = sampleCsv.trimEnd().split('\n');
  const dupe = [...lines, lines[1], lines[1]].join('\n') + '\n'; // A-1001 three times
  const t = setup({ csv: dupe });
  assert.equal(t.run('queue').status, 0);
  const keys = t.lastRun().results.map((r) => r.key);
  assert.equal(keys.length, new Set(keys).size, `duplicate keys: ${keys}`);
  assert.equal(keys.length, 4);
});

test('overlapping runs: a second run refuses while the first holds the lock', () => {
  const t = setup();
  t.run('dry-run'); // creates out dir
  writeFileSync(join(t.out, '.recover.lock'), JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
  const r = t.run('queue');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /another run is in progress/i);
  assert.ok(!existsSync(join(t.out, 'state.json')), 'refused run must not write state');
});

test('crash part-way through a live batch never re-sends on the next run', () => {
  const t = setup({ sendmail: true });
  const first = t.run('live', { FAKE_SENDMAIL_CRASH_AT: '2' }); // dies inside the 2nd sendmail call
  assert.equal(first.signal, 'SIGKILL', 'first run must die mid-batch');
  assert.deepEqual(t.calls(), ['maria.demo@example.com']);

  const second = t.run('live');
  const calls = t.calls();
  assert.equal(calls.length, new Set(calls).size, `a recipient was emailed twice: ${calls}`);
  const r = t.lastRun();
  assert.ok(r.held_items.some((h) => h.key === 'A-1002:2:email' && /unconfirmed/.test(h.reason)),
    'the in-flight message is held for review, not resent');
  assert.notEqual(second.status, 0, 'held items need a human, so the run exits non-zero');
  assert.ok(!existsSync(join(t.out, '.recover.lock')), 'lock released after the second run');
});

test('live sendmail is refused unless RECOVERY_ALLOW_LIVE=1', () => {
  const t = setup({ sendmail: true });
  const r = t.run('live', { RECOVERY_ALLOW_LIVE: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /RECOVERY_ALLOW_LIVE/);
  assert.deepEqual(t.calls(), []);
});
