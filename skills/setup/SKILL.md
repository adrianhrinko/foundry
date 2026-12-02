---
name: setup
description: Configure foundry for this repo (.foundry.toml for any stack), install the board, and start the crew. Use only when the user types /foundry:setup.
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

[app]                              # only you start it, with /foundry:try, in its own tab
run = "<dev command>"
ready = "<text it prints when up>" # optional

[lock]                             # only if checks or the app use fixed ports/emulators/a local DB
name = "<shared name, e.g. firebase-emulators>"  # same name in every project that uses those ports
checks = ["<checks that need it, e.g. test>"]
```
   - Include only checks that exist. Never invent commands. Keep the order cheap → slow.
   - `worktree_setup` copies (with `$ROOT` = the main checkout) the gitignored files the app or tests need, found with
     `git ls-files -o -i --exclude-standard` (env, secrets, local config; not build output or dependency folders),
     keeping their subpaths. Then the install command.
   - `[lock]`: ask the user only when tests or the app clearly start emulators/servers on fixed ports.
3. Write `.foundry.toml`, then run `$F/board init` and `$F/ui install`. Tell the user to commit `.foundry.toml` when it
   suits them (don't commit it yourself).
4. GitHub identity: if `$F/github-app status` says there's no app, offer it once: "The crew can post PRs and
   comments as its own GitHub App instead of you. Set it up? (y/n)". On y: run `$F/github-app setup`. It opens
   the browser: the user clicks Continue, then Create, then picks the repos. Then confirm with `$F/github-app status`.
   If an app exists but isn't installed on this repo, run `$F/github-app install`.
5. `$F/crew up` and show the result: every agent should reply `ready`, and the dispatcher should be running.
   Then say: `crew ready. /foundry:go <small change>, or prepare work with /foundry:new · try the app: /foundry:try`.
