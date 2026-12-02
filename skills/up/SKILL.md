---
name: up
description: Start the foundry crew (dispatcher, architect, reviewer, builders) for this project in Herdr. Use only when the user types /foundry:up.
argument-hint: "[--builders N]"
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/crew up $ARGUMENTS` from the repo root and show its output as is.
If an agent reports `blocked`, tell the user to answer that pane's dialog (usually folder trust) in the crew tab.
