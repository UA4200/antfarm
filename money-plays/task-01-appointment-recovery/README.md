# TASK-01: Missed-appointment recovery (email + WhatsApp)

Finds no-shows, missed appointments, and cancellations, then runs a 3-step recovery sequence over email and WhatsApp. **SMS is refused by config validation until a client pays.** It runs on Node 22 with zero dependencies.

## $0 by design

| Channel | Default transport | What happens | Cost |
|---|---|---|---|
| Email | `outbox` | Writes `.eml` files to `outbox/email/` for review | $0 |
| Email | `sendmail` (opt-in, `--mode live` only) | Pipes to the machine's local `sendmail -t` | $0 if a local MTA or relay is already configured |
| WhatsApp | `click_to_chat` | Builds `wa.me` links in `queue.html`. Staff tap to send from the business phone | $0 |
| WhatsApp Cloud API | **not implemented** | Business-initiated template messages can incur Meta per-message charges and need a token. Needs Nathan's approval | — |
| SMS | **refused** | Validation error until a client pays | — |

There are no credentials in this folder. `config.example.json` uses `example.com` and the `555-01xx` fictional number range.

## Run

```bash
cd money-plays/task-01-appointment-recovery
npm test                     # 7 unit tests
npm run demo                 # sample data, fixed clock -> ./logs/task-01-build/
# On the mini, into the agreed logs folder:
node recover.mjs --config client.json --input appointments.csv \
  --out ~/.openclaw/workspace/money-plays/logs/task-01-build --mode queue
```

Modes: `dry-run` (default) records nothing. `queue` records sent keys in `state.json`, so re-runs never duplicate. `live` is `queue` plus real email through sendmail, and only if `channels.email.transport` is `"sendmail"`.

## Input CSV

`appointment_id, first_name, last_name, email, whatsapp, email_opt_in, whatsapp_opt_in, service, scheduled_at (ISO 8601 with offset), status`

The tool recovers `no_show`, `missed`, and `cancelled` (configurable). The person is skipped if they already have a later `booked` / `confirmed` / `rebooked` / `completed` appointment, matched on email or phone.

## Rules it enforces
- Sends only to contacts with explicit opt-in for that channel. Honors an `optouts.txt` in the out dir (one email or phone per line).
- Respects quiet hours (default 20:00–08:30 in the business timezone). Nothing sends during them, and due times shift past them.
- Sends only the latest due step, so a late run doesn't burst all three messages at once. The sequence stops after step 3.
- Every message carries a STOP line, and email carries a `List-Unsubscribe` header.

## Output (per run, in `--out`)
- `queue.html`: the front-desk review page with WhatsApp buttons
- `outbox/email/*.eml`
- `run-<as_of>.json`: full results, skips with reasons, `cost_usd: 0`
- `run.log`: one line appended per run
- `state.json`: written only in `queue` / `live` mode

## Not done yet
- Calendar connectors (Google Calendar / Calendly / clinic PMS). Input is CSV for now.
- Inbound STOP processing is manual: add the address or number to `optouts.txt`.
- Not yet run on the mini. Specs from `openclaw-tasks.md` haven't been checked against this build.

Demo video script: [DEMO_SCRIPT_60s.md](DEMO_SCRIPT_60s.md)
