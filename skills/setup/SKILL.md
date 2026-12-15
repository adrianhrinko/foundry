---
name: setup
description: Configure foundry for this repo (.foundry.toml for any stack), install the board, and start the crew. Use only when the user types /fy:setup.
disable-model-invocation: true
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse. foundry is stack-agnostic: detect, never assume.

1. Detect from the repo: the default branch (`git symbolic-ref refs/remotes/origin/HEAD`, else the current one).
   The project's own commands, from whatever exists: package.json scripts + lockfile (npm/pnpm/yarn/bun),
   Makefile/justfile, pyproject/uv/poetry, Cargo.toml, go.mod, Gradle/Maven, mix.exs, Gemfile, .NET, Taskfile,
   CI workflow steps. Prefer the commands CI runs.
2. Propose `.foundry.toml` and ask `OK? (y / edit)`:
```toml
base_branch = "main"
builders = 2                       # features in parallel
max_fix_rounds = 2
worktree_setup = ["<copy each gitignored env/secret file the app needs from $ROOT>", "<install deps>"]

[checks]                           # run in this order by verify, for every feature; all must pass
typecheck = "<cmd>"
lint = "<cmd>"
test = "<cmd>"
build = "<cmd>"                    # always include the build when the project has one

[app]                              # only you start it, with /fy:try, in its own tab
run = "<dev command>"
ready = "<text it prints when up>" # optional
ports = [<port>, …]                # optional: the ports it listens on; freed before it starts, watched while it runs
prepare = "<cmd>"                  # optional: runs first, in view (e.g. build/install a native dev build when missing)
# [app.targets.<name>]             # optional, one per way to run it (simulator, device, browser…); the first is the
# label = "<shown on Try>"         # default. Any [app] key overrides [app] for this target; env = ["KEY=value", …]
# env = ["API_HOST=$HOST_IP"]      # with $ROOT and $HOST_IP (this machine's LAN address, for phones/emulators)

# [deploy]                         # optional: only if the project clearly deploys (see below); else leave it out
# run = "<deploy command>"         # gets $SHA $TARGET $BRANCH $ROOT; deploys a base-branch commit you pick
# checks = ["build"]               # optional: names from [checks] to run first
# [deploy.targets.<name>]          # optional (staging, prod…): label + any [deploy] key; confirm = false skips
# label = "<shown on Deploy>"      # the second click (default true)

[review]                           # optional: "Open in editor" on the board uses this (else cursor/code/zed)
editor = "<cursor|code|zed|…>"
depth = "auto"                     # optional: auto (quick lane → basic, else deep) | basic | deep

[merge]                            # which ready features merge without your review (all guardrails must hold)
auto = "never"                     # "never" | "quick" (quick lane only) | "always"; per feature: /fy:run --auto-merge|--review
max_lines = 150                    # bigger diffs always wait for you
review_paths = ["**/auth/**", "**/*.rules", "**/.github/**", "**/migrations/**", "**/.env*"]   # touching these always waits
push = false                       # push the base branch after a merge

[run]
auto_start = true                  # Ready features start by themselves; false: you start them (/fy:run, board Start)

[lock]                             # only if checks or the app use fixed ports/emulators/a local DB
name = "<shared name, e.g. firebase-emulators>"  # same name in every project that uses those ports
checks = ["<checks that need it, e.g. test>"]
acceptance = ["<fragments of task acceptance commands that need it, e.g. emulators:exec, test:rules>"]
```
   - Include only checks that exist. Never invent commands. Keep the order cheap → slow.
   - `worktree_setup` copies (with `$ROOT` = the main checkout) the gitignored files the app or tests need, found with
     `git ls-files -o -i --exclude-standard` (env, secrets, local config; not build output or dependency folders),
     keeping their subpaths. Then the install command.
   - `[app.targets.*]`: only when the project clearly has several ways to run (e.g. iOS + Android, simulator +
     device scripts); otherwise leave them out.
   - `[lock]`: ask the user only when tests or the app clearly start emulators/servers on fixed ports.
   - `[deploy]`: only when the repo clearly deploys (a deploy script or Makefile target, firebase.json, vercel.json,
     netlify.toml, fly.toml, app.yaml, a CI deploy job…). Propose the command it already uses, uncommented, and say
     what it is; never invent one. Nothing found: leave the block out (no Deploy button anywhere).
3. Write `.foundry.toml`, then run `$F/board init` and `$F/ui install`. Tell the user to commit `.foundry.toml` when it
   suits them (don't commit it yourself).
4. Review UI: `$F/annotator status`. If herdr-annotator isn't installed, say in one line: "foundry reviews in
   herdr-annotator (jakub-tucek, MIT): line comments in Herdr that go to the builder. Needs Rust (cargo); it checks
   GitHub for its updates once a day. Install? (y/n)". On y: `$F/annotator install` (if cargo is missing, tell the user
   `brew install rust` first). On n: reviews still work through Editor and the summary, just without line comments.
5. `$F/crew up` and show the result (it also names this tab "lead" and opens the board): the dispatcher should be running. Agents start per feature, when needed.
   Then say: `crew ready. /fy:go <small change>, or prepare work with /fy:new · review: /fy:review · merge: /fy:merge · undo: /fy:undo`.
