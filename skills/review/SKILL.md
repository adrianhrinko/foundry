---
name: review
description: Review a foundry feature that is ready: summary in chat, then the annotator review tab in its space. Use in a foundry lead session (repo with .foundry.toml) when the user asks to review a feature in plain words, or answers y when the lead offers it next; also when typed as /fy:review.
argument-hint: "[slug] [--editor]"
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

1. No slug: list the features in `review` from `$F/board show` and ask which one (one feature: take it).
2. Print `<feature dir>/runs/summary.md` (`$F/board path <slug>`) in ≤ 25 lines: what changed, checks, the agent review,
   agent decisions. If a `runs/feedback-<n>-reply.md` exists, add the builder's answers to the last review.
3. `$F/review <slug> $ARGUMENTS` opens the annotator's review tab in the feature's space (`--editor`: the worktree in the
   editor instead). `$F/try <slug>` runs the app from that branch, if the user wants to click through it.
4. End with one line: `comment in the Review tab and press Send review (the builder fixes it) · merge: /fy:merge <slug>`.
