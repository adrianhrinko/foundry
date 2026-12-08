---
name: config
description: Show or change a foundry setting in .foundry.toml (e.g. auto-merge, builders, checks). Use in a foundry lead session (repo with .foundry.toml) when the user asks to change a foundry setting in plain words, or answers y when the lead offers it next; also when typed as /fy:config.
argument-hint: "[key [value]]"
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

- No arguments: `$F/config get`, then show the settings that matter in ≤ 12 lines (base_branch, builders, checks, app,
  merge.auto + its guardrails, review depth, lock).
- A key only: `$F/config get <key>`.
- Key and value, or a plain request ("let quick changes merge themselves" → `merge.auto quick`): run
  `$F/config set <key> <value>` and print its line. Then restart only the dispatcher so it applies:
  `$F/crew down --only dispatcher && $F/crew up --only dispatcher`.
