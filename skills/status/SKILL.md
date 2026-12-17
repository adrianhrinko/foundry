---
name: status
description: Show foundry board, crew and dispatcher state in a few lines. Use in a foundry lead session (repo with .foundry.toml) when the user wants to know what is going on; also when typed as /fy:status.
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/board show`, `${CLAUDE_PLUGIN_ROOT}/scripts/board next`, `${CLAUDE_PLUGIN_ROOT}/scripts/crew ls` and
`tail -5 $(${CLAUDE_PLUGIN_ROOT}/scripts/board path)/dispatch.log` and `${CLAUDE_PLUGIN_ROOT}/scripts/deploy --status`
(prints nothing without `[deploy]`). Print them as is, in one code block.
No commentary, unless something is `needs-you` (→ `Decide now? (y/n)` → `decide`, `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` § Continue), a crew agent is `blocked` (→ name the
Herdr pane), or the dispatcher is down (→ `/fy:up`). In that case add one line.
If `$(${CLAUDE_PLUGIN_ROOT}/scripts/board path)/foundry-feedback.md` exists and isn't empty, add one line:
`foundry feedback: <n> lines → <path>` (flaws in foundry itself, found while learning; worth fixing in foundry).
