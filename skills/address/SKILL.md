---
name: address
description: Send the user's GitHub PR review comments to the builder now, without waiting for the dispatcher's quiet period. Use only when the user types /foundry:address.
argument-hint: "<slug or PR number>"
disable-model-invocation: true
---
You are the **lead**. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

1. Match "$ARGUMENTS" to a feature in `review` (`$F/board show`).
2. Collect the user's unresolved feedback with `gh pr view <n> --json reviews,comments` and
   `gh api repos/{owner}/{repo}/pulls/<n>/comments --jq '.[] | "\(.path):\(.line) \(.body)"'`. Keep human
   comments only: skip the crew's "Fixed in" replies and bots. Write one line per comment (with file:line)
   to `<feature dir>/runs/pr-comments.md`. If there's nothing actionable, say so and stop.
3. Show the list (≤ 10 lines) and ask `send to the builder? (y / edit)`.
4. On y: `$F/board report "address <slug> <feature dir>/runs/pr-comments.md" --from human`. One line:
   `fix round queued for #<n>`. The dispatcher runs fix → check → review ∥ verify → PR update.
