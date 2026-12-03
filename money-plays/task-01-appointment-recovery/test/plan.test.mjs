import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv } from '../src/csv.mjs';
import { planRecovery, validateConfig, inQuietHours } from '../src/plan.mjs';
import { buildEml, waLink } from '../src/channels.mjs';

const config = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url)));
const appts = parseCsv(readFileSync(new URL('../data/sample-appointments.csv', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-03T18:00:00Z'); // 1pm New York, outside quiet hours

test('csv parser handles quoted commas and apostrophes', () => {
  const tom = appts.find((a) => a.appointment_id === 'A-1004');
  assert.equal(tom.last_name, "O'Neil, Jr.");
  assert.equal(appts.length, 7);
});

test('SMS is refused by config validation', () => {
  const bad = structuredClone(config);
  bad.sequence[0].channels.push('sms');
  assert.match(validateConfig(bad).join(' '), /SMS is disabled/);
  assert.throws(() => planRecovery(appts, bad, NOW), /SMS is disabled/);
});

test('plans the right messages for the sample day', () => {
  const { actions, skips } = planRecovery(appts, config, NOW);
  const keys = actions.map((a) => a.key).sort();
  assert.deepEqual(keys, [
    'A-1001:1:email', 'A-1001:1:whatsapp', // no-show 4h ago -> step 1
    'A-1002:2:email',                      // missed ~26h ago -> step 2 (email only)
    'A-1003:3:whatsapp',                   // cancelled 3+ days ago -> step 3, no email on file
  ]);
  assert.ok(skips.some((s) => s.appointment_id === 'A-1005' && /rebooked/.test(s.reason)));
  assert.ok(skips.some((s) => s.key === 'A-1003:3:email' && /no valid email/.test(s.reason)));
  assert.ok(!actions.some((a) => a.appointment_id === 'A-1004'), 'completed appointments are ignored');
  assert.ok(!actions.some((a) => a.appointment_id === 'A-1007'), 'not due yet (30 min ago)');
});

test('respects opt-in and opt-out', () => {
  const noWa = planRecovery(appts, config, NOW, { sent: {} }, new Set(['+15550100001']));
  assert.ok(!noWa.actions.some((a) => a.key === 'A-1001:1:whatsapp'));
  assert.ok(noWa.skips.some((s) => s.key === 'A-1001:1:whatsapp' && s.reason === 'opted out'));
});

test('is idempotent once keys are recorded', () => {
  const first = planRecovery(appts, config, NOW);
  const sent = Object.fromEntries(first.actions.map((a) => [a.key, NOW.toISOString()]));
  const second = planRecovery(appts, config, NOW, { sent });
  assert.equal(second.actions.length, 0);
});

test('defers everything during quiet hours', () => {
  const night = new Date('2026-12-04T03:00:00Z'); // 10pm New York
  assert.equal(inQuietHours(night, 'America/New_York', config.quiet_hours), true);
  const { actions, deferred } = planRecovery(appts, config, night);
  assert.equal(actions.length, 0);
  assert.ok(deferred.length > 0);
});

test('email and whatsapp payloads are well formed', () => {
  const { actions } = planRecovery(appts, config, NOW);
  const email = actions.find((a) => a.channel === 'email');
  const eml = buildEml(email, config.business, NOW);
  assert.match(eml, /^From: .+\r\nTo: maria\.demo@example\.com\r\n/);
  assert.match(eml, /List-Unsubscribe: <mailto:/);
  assert.match(eml, /Reply STOP/);
  const wa = actions.find((a) => a.channel === 'whatsapp');
  assert.match(waLink(wa), /^https:\/\/wa\.me\/15550100001\?text=Hi%20Maria/);
});
