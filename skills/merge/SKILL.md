---
name: merge
description: Merge a reviewed foundry feature into the base branch locally (the user's decision). Use only when the user types /fy:merge.
argument-hint: "<slug>"
disable-model-invocation: true
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse. The user typed this, so merging is their decision: don't ask again.

Run `$F/merge <slug> --tab` from the repo root and print its line: the merge runs in its own "merge · <slug>" tab (with
`[merge] verify` it installs and runs every check, often minutes), and the board's card shows its steps. Don't wait on it.
- a refusal (exit 1): show why in one line and what the user should do (e.g. commit or stash their changes in the main
  checkout, or switch it to the base branch, or wait for the merge already running). Never stash, reset or switch branches for them.
- "No Herdr space found": run the printed command yourself (`$F/merge <slug>`, with a long timeout) and report as below.
How it ends (the tab and the board show it; tell the user only if they ask or you ran it yourself):
- conflicts: the builder merges the base in and the feature comes back for review.
- merge check failed: nothing was merged; the feature page offers Send to builder
  (`$F/board report "mergefix <slug> <evidence>" --from human`: fix round, then review + verify again) and Retry. Only on
  the user's word.
- success: the dispatcher closes the feature's space and worktree and deletes the merged branch; the next queued
  feature starts if one is waiting.
