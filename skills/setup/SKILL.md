---
name: setup
description: Set foundry up in this folder (new idea, project in progress, or re-setup) - brief, critical review, stack, scaffold, config, first backlog, crew. Use only when the user types /fy:setup.
argument-hint: "[describe your idea or project]"
disable-model-invocation: true
---
`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse: ≤ 3 lines per message plus what a step shows. foundry is
stack-agnostic: detect, never assume. The user typed this command, so in this skill you may write files and run
commands in the repo yourself (scaffold, config, first commit) - only after the user OKs each step.

## 0. Which case
- **new**: no git repo, or a repo with no source code yet (only README/LICENSE/docs/dotfiles).
- **existing**: source code, no `.foundry.toml`.
- **re-setup**: `.foundry.toml` exists → go to § Re-setup.
Name the case in the § 1 question (don't send it as a separate message).

## 1. Brief
- If "$ARGUMENTS" already describes the project, that is the brief: skip the question below.
- Otherwise ask for it **before anything else** (no Explore, no detection output first). The question is the whole
  message, then end your turn and wait for the reply:
  ```
  foundry setup · <case>
  Describe the project in your own words:
  - what it does and who it's for
  - must-haves for a first version
  - constraints (platforms, budget, hosting, privacy, team, deadline)
  - the stack you'd like, if you have one
  ```
  For **existing** add the line `- what's built, what's next, and anything you want changed`.
  Free text, not AskUserQuestion. A one-line reply is fine: § 2 asks about the gaps.
- **existing**: after the reply, map the repo with one Explore subagent (paths and facts only): what it does, stack
  and versions, structure, data and auth, external services, tests, CI, deploy, what looks unfinished. Keep it, don't
  show it.

## 2. Critical review
Think like a sceptical senior engineer, not a cheerleader. Show, in ≤ 15 lines:
- **Understood**: the project in 2-3 lines (for **existing**: what the code says vs. what the user said).
- **Concerns**: gaps, contradictions, risky assumptions, a first version that is too big, missing must-haves
  (auth, data ownership, offline, payments, compliance…), things the stack can't do or does badly. Only real ones.
- Then interview with AskUserQuestion (≤ 4 questions per round, 2-4 options, the recommended one first and marked
  "(Recommended)") until nothing material is open, or the user says "enough". Unanswered → your default, noted.

**new**: propose 2-3 stacks + high-level architectures that fit, as a table: stack · architecture (components, where
data lives, hosting) · why it fits · costs/limits · ops burden. Include the user's stack if they named one, and say
plainly when it's a poor fit. Recommend one, then ask with AskUserQuestion (recommended first).
**existing**: say what fits and what doesn't (stack vs. requirements, architecture, tests/CI gaps). List proposed
changes as numbered one-liners; they become backlog ideas in § 7, never edits now.
If a choice hinges on something untried (an API's limits, pricing, a platform capability), say so and offer to
check it first: on yes, test it yourself in a scratch folder outside the repo (curl, a tiny script), never in the
repo, and report in ≤ 5 lines.

## 3. Project brief
Write `docs/foundry/project.md` (≤ ~60 lines; every crew job reads it), show it, `OK? (y / edit)`:
```md
# <name>
<one-paragraph pitch>
## Users and problem
## First version (must-haves)        - numbered, testable-ish
## Non-goals                         - what we deliberately don't build (now)
## Constraints                       - platforms, budget, hosting, privacy, performance
## Stack                             - languages, frameworks, data, hosting, key services (versions where they matter)
## Architecture                      - components and how they talk, where data lives, auth; a mermaid block if it helps
## Decisions                         - one line each, with the ADR link: docs/foundry/adr/0001-stack.md
## Open questions                    - what the user skipped, with the default we took
```
For **new** (and when an **existing** project changes direction), also write `docs/foundry/adr/0001-stack.md`:
Context · Options considered (from § 2, one line each) · Decision · Consequences.
For **new** without a git repo, `git init -b main` first.

## 4. Scaffold (new only)
1. Propose the stack's official generator for this folder (create-next-app, create vite, create expo-app, uv init,
   cargo new/init, go mod init, rails new, dotnet new, …) with its flags, plus what you'll add so every check has
   something to run: a lint and format config, a typecheck if the language has one, one real test (a smoke test of
   the first screen/endpoint/function), a build, a `.gitignore`, a `.env.example` if it needs secrets, and a README
   with how to run it. Show it as a short list, `OK? (y / edit)`.
2. On y: run it. The repo already exists (§ 3): pass the generator's flag that skips its own git init and first
   commit when it has one (`--skip-git`, `--no-git`, `--vcs none`, `--disable-git`). A generator that refuses a
   non-empty folder runs in a temp subfolder; delete any `.git` it made there, then move its files up (keep `docs/`). Use the stack's current stable versions; never invent commands, read `--help` when unsure.
3. Run the install, lint, typecheck, test and build yourself; fix until they pass (≤ 3 tries, then show what fails).
4. Show `git status --short | head -30`, `First commit? (y/n)`; on y commit everything
   (`Scaffold <stack> with foundry project brief`). The crew needs that commit: worktrees start from it.

**existing**: don't change the code. If it has no tests, lint or build at all, say so in one line and make it a
backlog idea in § 7 (`add-checks`); the checks then start with what exists.

## 5. Config
1. Detect: the default branch (`git symbolic-ref refs/remotes/origin/HEAD`, else the current one); the project's own
   commands from package.json scripts + lockfile (npm/pnpm/yarn/bun), Makefile/justfile, pyproject/uv/poetry,
   Cargo.toml, go.mod, Gradle/Maven, mix.exs, Gemfile, .NET, Taskfile, CI workflow steps (prefer what CI runs).
   For **new**, use what § 4 set up.
2. Write a **minimal** `.foundry.toml`: only keys that differ from the defaults (§ Config reference). Usually:
   `base_branch`, `worktree_setup`, `[checks]`, `[app]`, and `[deploy]` / `[lock]` / `[ports]` only when they apply.
   It must load: `$F/config get` (fix and retry on an error).
3. Ask with AskUserQuestion: "How hands-off should the crew be?"
   - **Careful (Recommended)** for an existing project / **Balanced (Recommended)** for a new one - recommend by case.
   - Careful: you approve every plan, review and merge every feature.
   - Balanced: small quick changes merge themselves (guardrails: approved review, green checks, ≤ 150 lines, no
     sensitive paths); full-lane plans get a critic first.
   - Hands-off: an approved spec plans, builds and gets reviewed by itself; you review and merge.
   Then `$F/config preset <careful|balanced|hands-off>`.
4. Show a summary (≤ 10 lines, not the file), e.g.:
   ```
   base main · 2 builders · preset balanced
   checks   lint → typecheck → test → build
   app      pnpm dev (port 3000) · /fy:try
   worktree cp $ROOT/.env.local . && pnpm install
   deploy   - (none found)
   ```
   `OK? (y / edit / show file)`. Edits go through `$F/config set <key> <value>`.
5. `$F/verify --main`: every check once in this checkout. A failing check: show its log tail
   (`~/.foundry/<project>/setup/verify/<check>.log`). If the command is wrong, fix the config and rerun; if the
   code is red (an **existing** project with failing tests), say so, offer to drop that check for now or keep it
   (the crew can't get a feature green while it's red), and add a backlog idea `fix-red-<check>` in § 7.
6. Tell the user to commit `.foundry.toml` when it suits them (for **new**, offer to amend it into the first commit).

## 6. Board and tools
`$F/board init`, `$F/ui install`. Then `$F/annotator status`; if herdr-annotator isn't installed, one line:
"foundry reviews in herdr-annotator (jakub-tucek, MIT): line comments in Herdr that go to the builder. Needs Rust
(cargo); it checks GitHub for its updates once a day. Install? (y/n)". On y: `$F/annotator install` (cargo missing →
tell the user `brew install rust` first). On n: reviews still work through Editor and the summary.

## 7. First backlog
Propose the first features as a numbered list (slug · title · after · epic), ≤ 8, in build order:
- **new**: the first version's must-haves cut into features that each ship and test alone, smallest useful slice
  first; `after=` only where one really needs another.
- **existing**: what the user said is next, plus the § 2 changes and § 4/5 ideas (`add-checks`, `fix-red-*`) they want.
`Add these? (y / edit / n)`. On y, for each: `$F/board feature add <slug> --title "<title>" --lane <standard|full>`,
`$F/board note <slug> "<one line: the must-have or change it comes from>"`, then
`$F/board feature set <slug> after=<a,b> epic=<name>` where it applies.

## 8. Crew
`$F/crew up` and show its result (it names this tab "lead", opens the board, starts the dispatcher; agents start per
feature when needed). Then, in ≤ 3 lines:
- `crew ready · brief: docs/foundry/project.md · settings: /fy:config · how it works: /fy:help`
- the next step as a question: `Spec <first feature> now? (y/n)` (hands-off: `once you approve a spec, the crew
  plans and builds it`). On y: invoke the skill `fy:spec` with that slug.

## Re-setup
`.foundry.toml` exists. Ask with AskUserQuestion what to redo (multiSelect): project brief (§ 1-3, starting from the
current `project.md`), config (§ 5: propose changes as a diff of keys, apply with `$F/config set`, rerun
`$F/verify --main`), hands-off preset (§ 5.3), backlog ideas (§ 7), tools (§ 6). Then `$F/crew up` (idempotent).
Never rewrite the file wholesale: the user's edits stay.

## Config reference
Defaults hold when a key is left out. Meaning of every key: `${CLAUDE_PLUGIN_ROOT}/docs/help.md` § Settings.
```toml
base_branch = "main"
builders = 2                       # features in parallel (default 2)
worktree_setup = ["<copy each gitignored env/secret file the app needs from $ROOT>", "<install deps>"]

[checks]                           # run in this order by verify, for every feature; all must pass
lint = "<cmd>"                     # cheap → slow; only checks that exist; always the build when there is one
typecheck = "<cmd>"
test = "<cmd>"
build = "<cmd>"

[app]                              # only the user starts it, with /fy:try, in its own tab
run = "<dev command>"
ready = "<text it prints when up>" # optional
ports = [<port>]                   # optional: freed before it starts, watched while it runs
prepare = "<cmd>"                  # optional: runs first (e.g. a native dev build when missing)
# [app.targets.<name>]             # only when there are several ways to run it (simulator, device, browser…)
# label = "<shown on Try>"         # any [app] key overrides; env = ["API_HOST=$HOST_IP"] ($ROOT, $HOST_IP)

# [deploy]                         # only when the repo clearly deploys (deploy script, firebase.json, vercel.json,
# run = "<its deploy command>"     # netlify.toml, fly.toml, app.yaml, a CI deploy job…); never invent one
# checks = ["build"]
# [deploy.targets.<name>]          # staging, prod…: label + any [deploy] key; confirm = false skips the 2nd click

# [lock]                           # only when tests or the app start emulators/servers/a local DB on fixed ports
# name = "<shared name, e.g. firebase-emulators>"   # same name in every project using those ports
# checks = ["<checks that need it>"]
# acceptance = ["<command fragments that need it, e.g. emulators:exec>"]
# reset = "<cmd>"                  # a stack with state (local DB): runs when another feature takes it over
```
- `worktree_setup` copies (with `$ROOT` = the main checkout) the gitignored files the app or tests need, found with
  `git ls-files -o -i --exclude-standard` (env, secrets, local config; not build output or dependency folders),
  keeping their subpaths. Then the install command.
- `[lock]`: ask the user only when tests or the app clearly start emulators/servers on fixed ports.
- `[deploy]`: name the command found and what it is; nothing found → leave it out (no Deploy button anywhere).
