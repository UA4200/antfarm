// Pure planning logic: decide which recovery messages are due right now.
// No I/O here, so it is fully unit-testable.
import { render, OPT_OUT_LINE } from './templates.mjs';

const ALLOWED_CHANNELS = new Set(['email', 'whatsapp']);
const ACTIVE_STATUSES = new Set(['booked', 'confirmed', 'rebooked', 'completed', 'checked_in']);
const yes = (v) => /^(y|yes|true|1)$/i.test(String(v ?? '').trim());

export function normalizePhone(p) {
  const s = String(p ?? '').trim();
  if (!s) return '';
  const digits = s.replace(/[^\d]/g, '');
  return digits.length >= 8 ? `+${digits}` : '';
}
export const normalizeEmail = (e) => {
  const s = String(e ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : '';
};

function localHHMM(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour').value);
  const m = Number(parts.find((p) => p.type === 'minute').value);
  return h * 60 + m;
}
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

export function inQuietHours(date, timeZone, quiet) {
  if (!quiet) return false;
  const t = localHHMM(date, timeZone), s = toMin(quiet.start), e = toMin(quiet.end);
  return s <= e ? t >= s && t < e : t >= s || t < e; // window may wrap midnight
}

/** Push a time forward (15-minute resolution) until it is outside quiet hours. */
export function shiftOutOfQuietHours(date, timeZone, quiet) {
  let d = new Date(date);
  for (let i = 0; i < 24 * 4 + 1 && inQuietHours(d, timeZone, quiet); i++) d = new Date(d.getTime() + 15 * 60e3);
  return d;
}

export function validateConfig(config) {
  const errors = [];
  if (!config?.business?.name) errors.push('business.name is required');
  if (!config?.business?.rebook_url) errors.push('business.rebook_url is required');
  if (!config?.timezone) errors.push('timezone is required');
  if (!Array.isArray(config?.sequence) || config.sequence.length === 0) errors.push('sequence must be a non-empty array');
  for (const s of config?.sequence ?? []) {
    for (const c of s.channels ?? []) {
      if (c === 'sms') errors.push(`sequence step ${s.step}: SMS is disabled until a client pays (policy). Remove "sms".`);
      else if (!ALLOWED_CHANNELS.has(c)) errors.push(`sequence step ${s.step}: unknown channel "${c}"`);
    }
  }
  if (config?.channels?.sms) errors.push('channels.sms is not allowed: SMS is disabled until a client pays (policy).');
  return errors;
}

/**
 * @param {object[]} appointments rows from CSV
 * @param {object} config
 * @param {Date} now
 * @param {object} state durable per-message state (see normalizeState). Legacy {sent:{}} is accepted.
 * @param {Set<string>} optOuts normalized emails / phones
 * @returns {{actions: object[], skips: object[], deferred: object[], held: object[]}}
 */
export function planRecovery(appointments, config, now, state = emptyState(), optOuts = new Set()) {
  const messages = normalizeState(state).messages;
  // A key that is pending, queued or sent is never planned again. Only an explicit failure is retried.
  const handled = (key) => Boolean(messages[key]) && messages[key].status !== 'failed';
  const handledPrefix = (prefix) => Object.keys(messages).some((k) => k.startsWith(prefix) && handled(k));
  const errors = validateConfig(config);
  if (errors.length) throw new Error(`Invalid config:\n- ${errors.join('\n- ')}`);

  const recover = new Set(config.statuses_to_recover ?? ['no_show', 'missed', 'cancelled']);
  const tz = config.timezone, quiet = config.quiet_hours;
  const steps = [...config.sequence].sort((a, b) => a.after_hours - b.after_hours);
  const actions = [], skips = [], deferred = [], held = [];
  const batchKeys = new Set(), batchRecipients = new Set();
  const nowQuiet = inQuietHours(now, tz, quiet);

  const people = appointments.map((a) => ({
    ...a,
    _email: normalizeEmail(a.email),
    _wa: normalizePhone(a.whatsapp),
    _at: new Date(a.scheduled_at),
    _status: String(a.status ?? '').trim().toLowerCase(),
  }));

  for (const a of people) {
    const id = a.appointment_id;
    if (!recover.has(a._status)) continue;
    if (Number.isNaN(a._at.getTime())) { skips.push({ appointment_id: id, reason: 'invalid scheduled_at' }); continue; }

    // Stop if the same person already has a newer active booking.
    const rebooked = people.some((o) => o !== a && ACTIVE_STATUSES.has(o._status) && o._at > a._at &&
      ((a._email && o._email === a._email) || (a._wa && o._wa === a._wa)));
    if (rebooked) { skips.push({ appointment_id: id, reason: 'customer already rebooked' }); continue; }

    // Latest step that is due. Earlier unsent steps are skipped to avoid a burst of catch-up messages.
    const due = steps
      .map((s) => ({ s, dueAt: shiftOutOfQuietHours(new Date(a._at.getTime() + s.after_hours * 3600e3), tz, quiet) }))
      .filter((x) => x.dueAt <= now);
    if (due.length === 0) continue;
    const { s: step, dueAt } = due[due.length - 1];
    // A later step already went out: this one is stale.
    if (steps.some((s) => s.after_hours > step.after_hours && handledPrefix(`${id}:${s.step}:`))) continue;

    const vars = {
      first_name: a.first_name || 'there',
      business: config.business.name,
      service: (a.service || 'appointment').toLowerCase(),
      rebook_url: config.business.rebook_url,
      phone: config.business.phone_display ?? '',
    };
    const msg = render(step.template, vars);

    for (const channel of step.channels) {
      const key = `${id}:${step.step}:${channel}`;
      const to = channel === 'email' ? a._email : a._wa;
      const consent = channel === 'email' ? yes(a.email_opt_in) : yes(a.whatsapp_opt_in);
      const base = { key, appointment_id: id, step: step.step, channel };
      const prior = messages[key];
      if (prior?.status === 'pending') {
        held.push({ ...base, reason: 'previous attempt unconfirmed (run was interrupted mid-delivery). ' +
          'Check the outbox / mail log, then set its status in state.json to "sent" or "failed".' });
        continue;
      }
      if (handled(key)) continue; // already queued or sent: never again
      if (batchKeys.has(key)) { skips.push({ ...base, reason: 'duplicate row in this batch' }); continue; }
      if (!to) { skips.push({ ...base, reason: `no valid ${channel} contact` }); continue; }
      if (!consent) { skips.push({ ...base, reason: `no ${channel} opt-in` }); continue; }
      if (optOuts.has(to)) { skips.push({ ...base, reason: 'opted out' }); continue; }
      const rcpt = `${channel}:${to}:${step.step}`;
      if (batchRecipients.has(rcpt)) { skips.push({ ...base, reason: 'duplicate recipient in this batch' }); continue; }
      if (nowQuiet) { deferred.push({ ...base, reason: 'quiet hours now; will send after quiet window' }); continue; }
      batchKeys.add(key); batchRecipients.add(rcpt);
      actions.push({
        ...base, to, due_at: dueAt.toISOString(), template: step.template,
        subject: msg.subject, body: `${msg.body}\n\n${OPT_OUT_LINE[channel]}`,
        first_name: a.first_name, last_name: a.last_name,
      });
    }
  }
  return { actions, skips, deferred, held };
}

export const emptyState = () => ({ version: 2, messages: {} });

/** Accepts v2 state or the v1 {sent:{key: iso}} shape (v1 recorded queued messages as "sent"). */
export function normalizeState(state) {
  if (state?.version === 2 && state.messages) return state;
  const out = emptyState();
  for (const [key, at] of Object.entries(state?.sent ?? {})) {
    out.messages[key] = { status: 'sent', updated_at: at, migrated_from: 'v1' };
  }
  return out;
}
