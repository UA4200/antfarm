#!/usr/bin/env node
// TASK-01 missed-appointment recovery. Email + WhatsApp only. SMS is refused by policy.
// $0 by default: nothing leaves the machine unless --mode live AND email transport is "sendmail".
//
// Modes:
//   dry-run (default)  plan + write outbox/queue, record nothing
//   queue              same, and record each message in state.json as "queued" so re-runs never duplicate
//   live               queue + actually send email via local sendmail (if configured AND RECOVERY_ALLOW_LIVE=1)
//
// Never-twice guarantees (Dot review DOT-20261205-PR-ANT-02):
//   - one run per out dir at a time (.recover.lock)
//   - duplicate rows / recipients in one batch are collapsed
//   - each message is written to state.json as "pending" BEFORE delivery and updated right after,
//     so a crash mid-batch leaves a record; a pending message is held for review, never resent
import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { loadState, saveState, setMessage, acquireLock } from './src/state.mjs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseCsv } from './src/csv.mjs';
import { planRecovery, normalizeEmail, normalizePhone } from './src/plan.mjs';
import { deliverOne, buildQueueHtml } from './src/channels.mjs';

const { values: args } = parseArgs({
  options: {
    config: { type: 'string', default: 'config.example.json' },
    input: { type: 'string', default: 'data/sample-appointments.csv' },
    out: { type: 'string', default: './logs/task-01-build' },
    now: { type: 'string' },
    mode: { type: 'string', default: 'dry-run' },
    optouts: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (args.help) {
  console.log('Usage: node recover.mjs --config cfg.json --input appts.csv --out DIR [--now ISO] [--mode dry-run|queue|live] [--optouts file]');
  process.exit(0);
}
if (!['dry-run', 'queue', 'live'].includes(args.mode)) { console.error(`Unknown --mode ${args.mode}`); process.exit(2); }

const outDir = resolve(args.out);
mkdirSync(outDir, { recursive: true });
const now = args.now ? new Date(args.now) : new Date();
if (Number.isNaN(now.getTime())) { console.error('Invalid --now'); process.exit(2); }

const config = JSON.parse(readFileSync(args.config, 'utf8'));
if (args.mode === 'live' && config.channels?.email?.transport === 'sendmail' && process.env.RECOVERY_ALLOW_LIVE !== '1') {
  console.error('Live sendmail is disabled in the draft lane. Set RECOVERY_ALLOW_LIVE=1 only with Nathan\'s approval.');
  process.exit(2);
}
const appointments = parseCsv(readFileSync(args.input, 'utf8'));
const statePath = join(outDir, 'state.json');

let releaseLock;
try { releaseLock = acquireLock(outDir); }
catch (e) { console.error(e.message); process.exit(3); }

const optOuts = new Set();
for (const f of [args.optouts, join(outDir, 'optouts.txt')].filter(Boolean)) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const v = normalizeEmail(line) || normalizePhone(line);
    if (v) optOuts.add(v);
  }
}

const recording = args.mode !== 'dry-run';
const state = loadState(statePath);
let plan;
const results = [];
try {
  plan = planRecovery(appointments, config, now, state, optOuts);
  for (const a of plan.actions) {
    if (recording) {
      setMessage(state, a.key, { status: 'pending', channel: a.channel, to: a.to, mode: args.mode,
        attempts: (state.messages[a.key]?.attempts ?? 0) + 1 }, now);
      saveState(statePath, state); // write-ahead: recorded before anything leaves the machine
    }
    const r = deliverOne(a, { config, outDir, mode: args.mode, now });
    results.push(r);
    if (recording) {
      setMessage(state, a.key, { status: r.status, error: r.error }, now);
      saveState(statePath, state);
    }
  }
} catch (e) {
  console.error(e.message);
  releaseLock();
  process.exit(1);
}
releaseLock();
// Per-run file names use the wall-clock run time, so a re-run with the same --now never overwrites earlier evidence.
const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
const queueHtml = buildQueueHtml(plan.actions, results, { business: config.business, now, mode: args.mode });
writeFileSync(join(outDir, `queue-${stamp}.html`), queueHtml);
if (plan.actions.length || !existsSync(join(outDir, 'queue.html'))) writeFileSync(join(outDir, 'queue.html'), queueHtml); // latest non-empty queue

const summary = {
  task: 'TASK-01 appointment recovery', ran_at: new Date().toISOString(), as_of: now.toISOString(), mode: args.mode,
  cost_usd: 0, input: resolve(args.input), appointments: appointments.length,
  queued: results.filter((r) => r.status === 'queued').length,
  sent: results.filter((r) => r.status === 'sent').length,
  failed: results.filter((r) => r.status === 'failed').length,
  deferred: plan.deferred.length, skipped: plan.skips.length, held: plan.held.length,
  results, skips: plan.skips, deferred_items: plan.deferred, held_items: plan.held,
};
writeFileSync(join(outDir, `run-${stamp}.json`), JSON.stringify(summary, null, 2));
appendFileSync(join(outDir, 'run.log'),
  `${summary.ran_at} as_of=${summary.as_of} mode=${args.mode} appts=${summary.appointments} queued=${summary.queued} ` +
  `sent=${summary.sent} failed=${summary.failed} deferred=${summary.deferred} skipped=${summary.skipped} held=${summary.held} cost_usd=0\n`);

console.log(`TASK-01 ${args.mode}: ${summary.queued} queued, ${summary.sent} sent, ${summary.failed} failed, ` +
  `${summary.deferred} deferred, ${summary.skipped} skipped, ${summary.held} held for review -> ${outDir}`);
for (const h of plan.held) console.error(`HELD ${h.key}: ${h.reason}`);
console.log(`Review: ${join(outDir, 'queue.html')}`);
process.exit(summary.failed || summary.held ? 1 : 0);
