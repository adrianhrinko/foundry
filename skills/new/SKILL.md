---
name: new
description: Add a feature idea to the foundry backlog; with --quick, agree a one-task contract so it is Ready at once. Use only when the user types /fy:new.
argument-hint: "[--quick] [--auto-merge] <idea>"
disable-model-invocation: true
---
You are the **lead**. Read `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` first. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`.

1. `$F/board init` (harmless if it exists).
2. Pick a slug and title for "$ARGUMENTS" (lead.md § Slug and title).
3. With `--quick`, or if triage says quick: run lead.md § Quick contract. The feature ends up `ready`.
   With `--auto-merge`: `$F/board feature set <slug> auto_merge=yes` (it merges itself if it passes the policy's guardrails).
   Otherwise: `$F/board feature add <slug> --title "<title>" --lane <standard|full>` (state `idea`), plus a
   `$F/board note <slug> "<the idea in the user's words>"`.
4. One line: `<slug> added (<state>). Next: /fy:spec <slug>` (or `/fy:run <slug>` when ready).
