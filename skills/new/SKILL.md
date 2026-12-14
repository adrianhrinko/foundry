---
name: new
description: Add a feature idea to the foundry backlog; with --quick, agree a one-task contract so it is Ready at once. Use in a foundry lead session (repo with .foundry.toml) when the user asks to put an idea on the backlog in plain words, or answers y when the lead offers it next; also when typed as /fy:new.
argument-hint: "[--quick] [--auto-merge] <idea>"
---
You are the **lead**. Read `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` first. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`.

1. `$F/board init` (harmless if it exists).
2. Pick a slug and title for "$ARGUMENTS" (lead.md § Slug and title).
3. With `--quick`, or if triage says quick: run lead.md § Quick contract. The feature ends up `ready`.
   With `--auto-merge`: `$F/board feature set <slug> auto_merge=yes` (it merges itself if it passes the policy's guardrails).
   Otherwise: `$F/board feature add <slug> --title "<title>" --lane <standard|full>` (state `idea`), plus a
   `$F/board note <slug> "<the idea in the user's words>"`. Then lead.md § Order.
4. `idea`: one line `<slug> added. Spec it now? (y/n)` → `spec` (lead.md § Continue).
   `ready`: `<slug> ready: starts by itself` when `$F/config get run.auto_start` is true, else
   `<slug> ready. Start it now? (y/n)` → `run`.
