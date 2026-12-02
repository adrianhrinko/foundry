---
name: down
description: Stop the foundry crew and dispatcher for this project. Use only when the user types /foundry:down.
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/board show`. If a feature is `building`, ask before stopping: worktrees and the
board are kept and `/foundry:up` resumes, but the agents' current turns are lost. Then run
`${CLAUDE_PLUGIN_ROOT}/scripts/crew down` (add `--force` only after the user said yes) and show its output.
