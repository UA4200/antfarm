// Delivery adapters. Defaults are $0 and send nothing automatically:
//   email    -> "outbox": writes RFC 5322 .eml files you can review or import
//               "sendmail": live send through the machine's local sendmail (mode=live only)
//   whatsapp -> "click_to_chat": builds wa.me links the front desk taps to send from the
//               business phone (free, human-in-the-loop)
// WhatsApp Cloud API is intentionally NOT implemented: business-initiated template messages
// can incur Meta per-message charges and need an access token. Needs Nathan's approval first.
import { writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const safe = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

export function buildEml(action, business, now) {
  const headers = [
    `From: ${encodeHeader(business.name)} <${business.from_email}>`,
    `To: ${action.to}`,
    business.reply_to ? `Reply-To: ${business.reply_to}` : null,
    `Subject: ${encodeHeader(action.subject)}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${safe(action.key)}.${now.getTime()}@appointment-recovery.local>`,
    `List-Unsubscribe: <mailto:${business.reply_to || business.from_email}?subject=STOP>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
  ].filter(Boolean);
  return crlf(`${headers.join('\n')}\n\n${action.body}\n`);
}

export function waLink(action) {
  return `https://wa.me/${action.to.replace(/^\+/, '')}?text=${encodeURIComponent(action.body)}`;
}

/**
 * Deliver one action. Returns { key, channel, status: 'queued'|'sent'|'failed', ... }.
 * 'queued' means a human still has to act (review the .eml, tap the WhatsApp link). Only a
 * transport that accepted the message returns 'sent'.
 */
export function deliverOne(a, { config, outDir, mode, now }) {
  if (a.channel === 'email') {
    const emailDir = join(outDir, 'outbox', 'email');
    mkdirSync(emailDir, { recursive: true });
    const eml = buildEml(a, config.business, now);
    const file = join(emailDir, `${safe(a.key)}.eml`);
    writeFileSync(file, eml);
    const transport = config.channels?.email?.transport ?? 'outbox';
    if (mode === 'live' && transport === 'sendmail') {
      const bin = config.channels.email.sendmail_path ?? '/usr/sbin/sendmail';
      const r = spawnSync(bin, ['-t', '-i'], { input: eml, timeout: 30e3 });
      return { key: a.key, channel: 'email', file, status: r.status === 0 ? 'sent' : 'failed',
        error: r.status === 0 ? undefined : String(r.stderr || r.error || 'sendmail failed').trim() };
    }
    return { key: a.key, channel: 'email', file, status: 'queued' };
  }
  if (a.channel === 'whatsapp') {
    const transport = config.channels?.whatsapp?.transport ?? 'click_to_chat';
    if (transport !== 'click_to_chat') throw new Error(`WhatsApp transport "${transport}" is not enabled ($0 policy). Use click_to_chat.`);
    return { key: a.key, channel: 'whatsapp', link: waLink(a), status: 'queued' };
  }
  throw new Error(`Unknown channel ${a.channel}`);
}

export function deliver(actions, ctx) {
  return actions.map((a) => deliverOne(a, ctx));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function buildQueueHtml(actions, results, { business, now, mode }) {
  const byKey = new Map(results.map((r) => [r.key, r]));
  const rows = actions.map((a) => {
    const r = byKey.get(a.key) ?? {};
    const actionCell = a.channel === 'whatsapp'
      ? `<a class="btn" href="${esc(r.link)}" target="_blank" rel="noopener">Open in WhatsApp</a>`
      : `<span class="tag">${esc(r.status)}</span> <code>${esc(r.file?.split('/').slice(-1)[0] ?? '')}</code>`;
    return `<tr><td>${esc(a.first_name)} ${esc(a.last_name)}</td><td>${esc(a.channel)}</td><td>step ${a.step}</td>` +
      `<td><b>${esc(a.subject)}</b><br><small>${esc(a.body).replace(/\n/g, '<br>')}</small></td><td>${actionCell}</td></tr>`;
  }).join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recovery queue - ${esc(business.name)}</title>
<style>body{font:15px/1.45 system-ui,sans-serif;margin:24px;color:#1a1a1a}table{border-collapse:collapse;width:100%}
td,th{border-bottom:1px solid #e3e3e3;padding:10px;text-align:left;vertical-align:top}th{background:#f6f6f6}
.btn{background:#1f8f4e;color:#fff;padding:6px 12px;border-radius:6px;text-decoration:none;white-space:nowrap}
.tag{background:#eef;padding:2px 6px;border-radius:4px}small{color:#555}</style></head><body>
<h1>Missed-appointment recovery queue</h1>
<p>${esc(business.name)} · generated ${esc(now.toISOString())} · mode <b>${esc(mode)}</b> · ${actions.length} message(s)</p>
<table><thead><tr><th>Customer</th><th>Channel</th><th>Step</th><th>Message</th><th>Action</th></tr></thead>
<tbody>${rows || '<tr><td colspan="5">Nothing due right now.</td></tr>'}</tbody></table></body></html>\n`;
}
