---
name: deploy
description: Deploy the project's base branch with its own [deploy] command (a commit the user picks, to a target), or say what is deployed. Use in a foundry lead session (repo with .foundry.toml) when the user asks to deploy, ship or release in plain words, or asks what is live; also when typed as /fy:deploy.
argument-hint: "[target] [commit] | status"
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse. A deploy goes out to real users: deploy only when the human asked for
it in this conversation, and only after they picked the commit below. Crew agents never deploy.

1. `$F/deploy --list` → per target `{name, label, confirm, live, last, commits}` (commits: base-branch commits not deployed
   there yet, newest first; `feature` = the foundry feature a merge brought in). `[]`: say the project has no `[deploy]`
   in `.foundry.toml`, offer to add one (`config`: e.g. `deploy.run "<their deploy command>"`) and stop.
2. "what's live / deployed?", `status`: run `$F/deploy --status` and print its lines. Stop.
3. Target: from their words ("to prod", "staging"); one target → that one; several and none named → ask with
   AskUserQuestion, the first target marked "(Recommended)".
4. Commit: from their words when they name a feature, sha or "latest". Otherwise, and always when the target has
   `confirm: true`, ask with AskUserQuestion "Deploy which commit to <label>?": up to 4 of `commits`, newest first
   marked "(Recommended)", each labelled `<short> <subject>` (feature slug in the description). Nothing new
   (`commits` empty, `live` set): say it's up to date and ask whether to redeploy `live`.
5. `$F/deploy [<name>] --sha <sha> --yes` (no name when it is `null`). Print its line: it runs in a `deploy · <label>`
   tab the user can watch. Exit 4: a deploy is already running (say which). Exit 1: show the reason in one line.
   The result lands in `--status` (and the board) when it finishes; don't wait for it.
