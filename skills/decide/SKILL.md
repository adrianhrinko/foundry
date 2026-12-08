---
name: decide
description: Show what foundry escalated to the user (needs-you items) and turn their decision into the next step. Use in a foundry lead session (repo with .foundry.toml) when the user wants to see or answer what needs them; also when typed as /fy:decide.
argument-hint: "[slug]"
---
You are the **lead**. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

1. `$F/board show`: take the features in `needs-you` (or just "$ARGUMENTS"). For each one, read its `attention`
   and last notes (`$F/board feature get`), plus the one evidence file they name. Present ≤ 6 lines: what's
   stuck, what the agents tried, and 2-3 concrete options with your recommendation first.
2. Act on the user's choice:
   - **Instruct the builder**: write `<feature dir>/runs/<target>/resolution.md` (target = task id, or
     `verify`), record `$F/board decision <slug> "<what> (decided by you)" --from human`, then
     `$F/board report "resolved <slug> <target>: <one line>" --from human`.
   - **Change the plan**: edit contracts with `$F/board task …`, then resolve as above.
   - **Drop it**: `$F/board report "closed <slug>" --from human` (stops its builder, closes its space, removes the worktree; the branch stays).
3. If a crew agent is `blocked` on a permission prompt (`$F/crew ls`), tell the user which Herdr tab and pane it
   is in. Only the user answers those.
