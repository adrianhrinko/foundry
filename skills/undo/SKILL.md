---
name: undo
description: Undo a merged foundry feature (git revert of its merge commit) and put it back in the backlog. Use only when the user types /fy:undo.
argument-hint: "<slug>"
disable-model-invocation: true
---
Run `${CLAUDE_PLUGIN_ROOT}/scripts/undo <slug>` from the repo root and print its line. The user typed this, so don't
ask again. If it refuses (main checkout on another branch, or later commits depend on the change), say why in one
line; never reset, stash or force anything for them.
