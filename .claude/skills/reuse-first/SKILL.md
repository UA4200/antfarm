---
name: reuse-first
description: Before writing new code, check the resource index and the repo for an existing implementation, template, or packet. Reuse, extend, or fix it instead of rebuilding. Use when starting any build, template, or research task.
---

# Reuse first

Before writing new code, check what already exists. Reuse, extend, or fix it instead of rebuilding.

## Checklist

1. Read `~/.openclaw/workspace/RESOURCE-INDEX.md` (the resource index). If it lists a path for the thing you were asked to build, reuse it and say so.
2. `grep` / `git log` this repo for the thing (template, function, packet, test). If it exists on a branch or in main, reuse or extend it.
3. If it exists: reuse/extend/fix it. Report the path reused in your Done report.
4. If it does not exist: state the two places checked (index + repo grep), then build.
5. For "how do I do X with tool Y": search the IG library before web search —
   - `jq` over `~/workspace/instagram/library-full-2026-10-10.json` filtering on `theme` / `tools` / `creator` (17,494 items).
   - Ranked reading: `~/workspace/instagram/ai-liked-saved-collated.md` (540 AI reels).
   - Deep dives: `~/workspace/instagram/saves-organization/*-understanding.json` and `saved_reels_research_dossier.md`.
6. Never re-research a PLAY file: `~/workspace/goals/openclaw-0-cost-and-performance-optimization/files/money-plays-dec-3/` already has pricing, timelines, and killed-list reasoning (INDEX.md + 10 PLAY files + KILLED.md).
7. Job packets: the 42 role packets live in `~/.openclaw/workspace/job-packets-dec5/` (resume.pdf + cover-note + brief + verification each). Apply-style work reuses packets instead of re-deriving resumes. The form-answers sheet is in the same folder.

## Caveats

- Income figures in source reels are unverified poster claims. The PLAY files already re-price from honest market rates. Never repeat reel income claims as fact.
- Dot's PR reviews (all 8 NEEDS WORK) are the fix list for the existing templates — fix, do not rebuild.
- If you think something does not exist, say where you looked before building.
