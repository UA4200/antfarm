// Message copy. Placeholders: {first_name} {business} {service} {rebook_url} {phone}.
// Copy is deliberately short and opt-out-friendly. Edit per client.
export const TEMPLATES = {
  missed_same_day: {
    subject: 'We missed you today, {first_name}',
    body:
      'Hi {first_name}, we missed you at your {service} appointment today. ' +
      'No problem, these things happen. You can pick a new time here: {rebook_url} ' +
      'or call us at {phone}.',
  },
  offer_slots: {
    subject: 'Your {service} spot is still open',
    body:
      'Hi {first_name}, we still have openings this week for your {service}. ' +
      'Grab one in under a minute: {rebook_url}',
  },
  last_nudge: {
    subject: 'Last reminder about your {service}',
    body:
      'Hi {first_name}, just one last note from {business}. If you would still like your {service}, ' +
      'book here: {rebook_url}. We will not message you about this appointment again.',
  },
};

export const OPT_OUT_LINE = {
  email: 'Reply STOP to opt out of these messages.',
  whatsapp: 'Reply STOP to opt out.',
};

export function render(templateId, vars) {
  const t = TEMPLATES[templateId];
  if (!t) throw new Error(`Unknown template: ${templateId}`);
  const fill = (s) => s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return { subject: fill(t.subject), body: fill(t.body) };
}
