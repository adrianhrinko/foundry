---
name: try
description: Run the project's app for the user in a visible "app · <slug>" Herdr tab, from a feature's worktree or the main checkout. Use in a foundry lead session (repo with .foundry.toml) when the user asks to try or run the app in plain words, or answers y when the lead offers it next; also when typed as /fy:try.
argument-hint: "[slug|main] [target] | stop"
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Agents never run the app; this is for the user. Be terse.

- `stop` → `$F/try --stop`, and print its line.
- Otherwise pick the target: `$F/try --targets` lists the ways to run the app (`[{name, label}]`; `[]` = just one).
  Take it from the user's words when they fit a name or label ("on my phone" → a device target). With several and
  none named: ask with AskUserQuestion, one option per target, the first marked "(Recommended)".
  Then `$F/try <slug|main> [target]` (no slug = `main`). Print its one line.
  - Exit 3 (another feature's app of this project is running): ask `replace app · <x>? (y/n)`. On y, rerun with `--replace`.
  - Exit 4 (the lock is held elsewhere): show who holds it. If it's another project's app, ask whether to stop it
    (rerun with `--take`). If it's a verify run, say it releases when done.
