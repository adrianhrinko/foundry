---
name: learn
description: Show the project's foundry learnings, or have the architect distil lessons from a feature into them. Use in a foundry lead session (repo with .foundry.toml) when the user asks to see or record learnings in plain words, or answers y when the lead offers it next; also when typed as /fy:learn.
argument-hint: "[slug]"
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

- No argument: print `$($F/board path)/learnings.md`, or say there are none yet.
- With a slug: `$F/board feature set <slug> learn=pending`. The dispatcher starts an architect for it (one learn at a time).
  Say one line: `queued: the architect sorts what <slug> teaches into learnings.md, the backlog and foundry feedback`.
- This already happens by itself after every merged feature that needed fix rounds, your review notes, disputes or
  agent decisions.
