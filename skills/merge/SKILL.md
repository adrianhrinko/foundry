---
name: merge
description: Merge a reviewed foundry feature into the base branch locally (the user's decision). Use only when the user types /fy:merge.
argument-hint: "<slug>"
disable-model-invocation: true
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse. The user typed this, so merging is their decision: don't ask again.

Run `$F/merge <slug>` from the repo root and print its line. Then:
- exit 2 (conflicts): say the builder is merging the base in and the feature comes back for review.
- exit 4 (`[merge] verify`: the merged result fails its checks): nothing was merged; show the evidence path and offer to send
  it back (`$F/board report "conflict <slug>" --from lead`): its builder merges the base in, verify then runs on the
  combined code and the usual fix rounds follow, before it comes back for review.
- exit 3 or a refusal: show why in one line and what the user should do (e.g. commit or stash their changes in the main
  checkout, or switch it to the base branch). Never stash, reset or switch branches for them.
- success: the dispatcher closes the feature's space and worktree and deletes the merged branch; the next queued
  feature starts if one is waiting.
