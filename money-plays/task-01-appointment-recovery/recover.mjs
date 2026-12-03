#!/usr/bin/env node
// TASK-01 missed-appointment recovery. Email + WhatsApp only. SMS is refused by policy.
// $0 by default: nothing leaves the machine unless --mode live AND email transport is "sendmail".
//
// Modes:
//   dry-run (default)  plan + write outbox/queue, record nothing
//   queue              same, and record keys in state.json so re-runs don't duplicate
//   live               queue + actually send email via local sendmail (if configured)
import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseCsv } from './src/csv.mjs';
import { planRecovery, normalizeEmail, normalizePhone } from './src/plan.mjs';
import { deliver, buildQueueHtml } from './src/channels.mjs';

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
const appointments = parseCsv(readFileSync(args.input, 'utf8'));
const statePath = join(outDir, 'state.json');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { sent: {} };

const optOuts = new Set();
for (const f of [args.optouts, join(outDir, 'optouts.txt')].filter(Boolean)) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const v = normalizeEmail(line) || normalizePhone(line);
    if (v) optOuts.add(v);
  }
}

let plan;
try { plan = planRecovery(appointments, config, now, state, optOuts); }
catch (e) { console.error(e.message); process.exit(1); }

const results = deliver(plan.actions, { config, outDir, mode: args.mode, now });
writeFileSync(join(outDir, 'queue.html'), buildQueueHtml(plan.actions, results, { business: config.business, now, mode: args.mode }));

if (args.mode !== 'dry-run') {
  for (const r of results) if (r.status !== 'failed') state.sent[r.key] = now.toISOString();
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

const stamp = now.toISOString().replace(/[:.]/g, '-');
const summary = {
  task: 'TASK-01 appointment recovery', ran_at: new Date().toISOString(), as_of: now.toISOString(), mode: args.mode,
  cost_usd: 0, input: resolve(args.input), appointments: appointments.length,
  queued: results.filter((r) => r.status === 'queued').length,
  sent: results.filter((r) => r.status === 'sent').length,
  failed: results.filter((r) => r.status === 'failed').length,
  deferred: plan.deferred.length, skipped: plan.skips.length,
  results, skips: plan.skips, deferred_items: plan.deferred,
};
writeFileSync(join(outDir, `run-${stamp}.json`), JSON.stringify(summary, null, 2));
appendFileSync(join(outDir, 'run.log'),
  `${summary.ran_at} as_of=${summary.as_of} mode=${args.mode} appts=${summary.appointments} queued=${summary.queued} ` +
  `sent=${summary.sent} failed=${summary.failed} deferred=${summary.deferred} skipped=${summary.skipped} cost_usd=0\n`);

console.log(`TASK-01 ${args.mode}: ${summary.queued} queued, ${summary.sent} sent, ${summary.failed} failed, ` +
  `${summary.deferred} deferred, ${summary.skipped} skipped -> ${outDir}`);
console.log(`Review: ${join(outDir, 'queue.html')}`);
process.exit(summary.failed ? 1 : 0);
