---
name: up
description: Start (or check) foundry for this project: the dispatcher, the crew of features in progress, the board tab, this tab named "lead", and the lead's role in CLAUDE.local.md. Idempotent. Use only when the user types /fy:up.
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/crew up` from the repo root and show its output as is. Running it again when
everything is up changes nothing. If an agent reports `blocked`, tell the user to answer that pane's dialog
(usually folder trust) in its tab.
