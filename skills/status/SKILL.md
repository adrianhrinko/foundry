---
name: status
description: Show foundry board, crew and dispatcher state in a few lines. Use only when the user types /foundry:status.
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/board show`, `${CLAUDE_PLUGIN_ROOT}/scripts/crew ls` and
`tail -5 $(${CLAUDE_PLUGIN_ROOT}/scripts/board path)/dispatch.log`. Print them as is, in one code block.
No commentary, unless something is `needs-you` (→ `/foundry:decide`), a crew agent is `blocked` (→ name the
Herdr pane), or the dispatcher is down (→ `/foundry:up`). In that case add one line.
