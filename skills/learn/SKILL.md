---
name: learn
description: Show the project's foundry learnings, or have the architect distil lessons from a feature into them. Use only when the user types /fy:learn.
argument-hint: "[slug]"
disable-model-invocation: true
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

- No argument: print `$($F/board path)/learnings.md`, or say there are none yet.
- With a slug: `$F/board feature set <slug> learn=pending`. The dispatcher starts an architect for it (one learn at a time).
  Say one line: `queued: the architect will add what <slug> teaches to learnings.md`.
- This already happens by itself after every merged feature that needed fix rounds, your review notes, disputes or
  agent decisions.
