# money-plays: one-time builds

| Task | Folder | Status |
|---|---|---|
| TASK-01 appointment-recovery automation + 60s demo script | [task-01-appointment-recovery](task-01-appointment-recovery/) | Draft, tests pass, not run on the mini |
| TASK-09 SEO/GEO audit agent + scored PDF | [task-09-seo-geo-audit](task-09-seo-geo-audit/) | Draft, tests pass, not run on a live site |
| TASK-03 / 04 / 05 | — | Not started: need the mini (Coolify) and the task pack |

Both tools take `--out` so OpenClaw can write into `~/.openclaw/workspace/money-plays/logs/task-0N-build/` on the mini. Local runs write to `./logs/`, which is gitignored.
