---
name: up
description: Start (or check) the foundry crew for this project: dispatcher, architect, reviewer, builders of features in progress, the board tab, and this tab named "lead". Idempotent. Use only when the user types /fy:up.
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/crew up` from the repo root and show its output as is. Running it again when
everything is up changes nothing. If an agent reports `blocked`, tell the user to answer that pane's dialog
(usually folder trust) in its tab.
