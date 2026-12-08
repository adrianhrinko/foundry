# foundry — design

A standalone Claude Code plugin that turns Claude + Herdr into a semi-automatic software factory.
It has a backlog you prepare at your own pace, a standing crew of role agents in Herdr, a dispatcher
script that keeps the work moving, a lifecycle modelled on addyosmani/agent-skills
(spec → plan → build → test → review → ship), and you at the gates.
Status: **design v3** (2026-12-02). **Delivery is now local** (review in Herdr, local merge, no GitHub); the PR
sections below describe the removed GitHub delivery, kept for team mode: see `plans/future.md` and tag `github-delivery-v1`.
 v0 (quick lane, single builder, LLM lead loop) is built; see `plans/v0.md`.

## Principles

1. **You steer, the crew flows.** You answer spec questions, approve plans, and review PRs. Everything
   in between runs on its own.
2. **Prepare anytime, dispatch when you choose.** Specs and plans are prepared in any Claude session and
   sit in a backlog. You start a Ready feature when you want to, then go and prepare the next one.
   Several features can be in flight at once.
3. **Thinking in agents, plumbing in scripts.** LLM agents do triage, specs, plans, code, review and QA.
   A plain script routes reports, runs checks and sends the next job. No LLM tokens go on routing.
4. **Roles in Herdr, grunt work in subagents.** Herdr shows a small, stable crew. Fan-out work runs as
   Claude's built-in subagents, which never appear in Herdr's agents tab.
5. **No agent grades its own work.** The builder writes. Scripts check. The reviewer and QA judge.
   You approve.
6. **Token-lean.** Jobs and reports are file paths and one-liners. Agents clear context when their
   feature ends.
7. **Standalone and quiet.** No dependency on other skills or plugins. No global hooks, no telemetry.
   Network only through `git`/`gh`. Skills run only in a foundry lead session (repo with `.foundry.toml`), when you ask in words or type them;
   `merge`, `undo`, `up`, `down` and `setup` only when typed (`disable-model-invocation`). The only
   long-running process is the dispatcher, in a visible pane.

## Roles

| Role | What it is | Does | Model |
|---|---|---|---|
| **lead** | Not a standing agent: any Claude session in the main checkout (its role is a block in `CLAUDE.local.md`, written by `/fy:up`, so it survives `/clear`; it never changes code unless you say so explicitly) | triage, spec interview, starting work (`/fy:run`), turning your PR comments into jobs, the decisions escalated to you | your session (Opus) |
| **researcher-&lt;slug&gt;** | Per feature, in a `researcher · <slug>` tab of the project's space, before planning (standard/full lanes whose spec depends on something untried) | tech spike: tries the real external APIs, dependencies, platform and account constraints from a scratch folder, writes `research.md` (verdict go / caveats / blocked, findings, options, notes for the architect). Never edits the repo. Blockers go back to you as spec decisions before planning | Opus |
| **architect** | Standing crew agent | spec → task contracts + ADR. First stop for problems: disputes, exhausted fix rounds, merge conflicts it can resolve by re-planning | Opus |
| **dispatcher** | Node script in a crew pane, no LLM | receives every report, runs `check`, sends the next job, updates the board, watches for blocked/errored agents, notifies you | — |
| **builder-&lt;slug&gt;** | One per feature in progress, started in that **feature's own Herdr space** (its worktree) with the build job as its first message; ends when the PR is merged | implements tasks (parallel tasks as `isolation: worktree` subagents), commits, PR, fixes | Sonnet |
| **reviewer** | Standing, shared by all features | review at a per-job depth: basic (quick lane: spec + sanity, one pass) or deep (spec, then correctness · readability · architecture · security · performance; security/performance subagents by risk) | Opus |
| **verify** | Script (`scripts/verify`), run by the dispatcher, no LLM | every `[checks]` command in order (build included), evidence for the PR | — |

- Crew agents are **independent** hc terminals: no parent, so they survive any lead session closing.
  Any session can start work; no session has to stay open.
- **Herdr layout** in the project's space:
  - `crew` tab: dispatcher (top) · architect · reviewer
  - `app · <slug>` tab: only when **you** run `/fy:try`
- **One Herdr space per feature in progress**, in its worktree (`~/.herdr/worktrees/<repo>/foundry-<slug>`).
  Herdr nests it under the project's space in the sidebar and shows its branch, ahead/behind and uncommitted
  changes. It holds the `builder` tab and, when you run `/fy:try <slug>`, the `app` tab. It closes when the
  PR is merged. `builders = N` in `.foundry.toml` = features in progress at once (default 2).
- Shared agents reach every worktree through allow rules in their settings (no `--add-dir`: that asks for
  folder trust in every session).
- You can click into any pane and talk to that agent directly.

## How work flows

```
 PREPARE (any session, any time)                    EXECUTE (dispatcher + crew)
 /fy:new ─▶ /fy:spec ─▶ (research) ─▶ architect plan ─▶ [you approve] ─▶ Ready
                 (interview you)  (contracts+deps)                     │ /fy:run <slug>  or  Start on the board
                                                                       ▼
                     queued ─▶ builder-N builds ─▶ check (script) ─▶ reviewer ∥ qa ─▶ ship: PR ready ─▶ YOU review ─▶ you merge
                                    ▲                    │ fail           │ blockers / fail
                                    └──── fix round ◀────┴────────────────┘   (max 2 rounds)
                                                     │ dispute · rounds exhausted · conflict
                                                     ▼
                                              architect resolves ──or──▶ you (needs-you ⚠)
```

### Lanes
| Lane | When | Spec | Plan | Your approval |
|---|---|---|---|---|
| quick | ≤ ~100 lines, one area, no new data model, API or auth | none | lead writes one contract | one-line confirm |
| standard | one feature, a few tasks | short interview | architect | spec + plan |
| full | cross-cutting, new data model, security-sensitive | full interview + ADR | architect | spec + plan |

**Spec interview:** batches of up to 4 questions, each with a recommended answer. It runs until nothing is
open or you say "enough". Unanswered points go into *Assumptions*.

### Plans: independent tasks with dependencies
The architect writes task contracts: `depends_on`, `files` (scope), `acceptance` (commands the script runs),
`wiring` (new symbols that must be used elsewhere), `frozen` (tests the builder may not change), `size`
(≤ ~100 lines, otherwise split). The builder runs tasks in **waves**: every task whose dependencies are
done runs in parallel, unless two tasks share files.

### PR flow
The builder pushes and opens a **draft PR** after the first task, so progress shows on GitHub and the
board. The reviewer and QA work on the pushed branch. When there are zero blockers and QA passes, the
builder fills the PR body (tasks, checks, QA evidence, agent review, any architect decisions), marks it
**ready for review**, and posts the review summary as one comment. Then it's yours. `/fy:address <pr>`
turns your comments into a fix round. You merge.

### Escalation: architect first, then you
| Problem | Architect may | Goes to you when |
|---|---|---|
| `disputed` (builder says a check is wrong) | fix the contract if the check contradicts the spec, or uphold it | the fix would change the spec or what the acceptance criteria mean |
| fix rounds exhausted | add a hint, split the task, re-plan the remaining tasks | it needs a new task outside the approved plan's intent, or it fails a second time |
| merge conflict with `main` it can't resolve mechanically | re-plan the affected task | conflicting intent between two features |
| `blocked` permission prompt | — (never) | always: only you answer permission prompts |

Every architect decision is a board note and a line in the PR description under **Decisions made by
agents**, so you review them with the code.

## Several features at once

- **Limit:** features in progress ≤ `builders`. Extra ones wait in `queued`.
- **Overlap warning:** at `/fy:run`, the lead compares the new feature's contract `files` with those of
  features in progress. If they overlap, you choose: queue it behind the other, or run it anyway.
- **Shared queues:** reviewer and QA take jobs in order: fix-round re-checks first, then oldest feature.
- **Staying current:** when a feature's PR merges, the dispatcher sends a `sync` job to every other
  builder: `git merge origin/<base>` into its branch (merge, never rebase, so nothing is rewritten),
  then re-run checks. A conflict the builder can't resolve goes to the architect, then to you.
- **End of feature:** PR merged/closed → board `done`/`dropped`, worktree removed, builder `/clear`ed
  and free for the next queued feature.

## The dispatcher

A Node script (`scripts/dispatch`), started by `crew up` in the top pane of the `crew` tab. It is the
`reply-to` address of every job.

- **Input:** crew reports appended to `~/.foundry/<project>/inbox.jsonl` with `board report` (one line each:
  `done <slug> <T> <sha>`, `review <slug>: …`, `qa <slug>: …`, `pr <slug> #n ready`, `blocked …`, `disputed …`),
  read from a saved offset so restarts lose nothing; `hc events` for agent status; `gh` for merged/closed PRs.
  (Not `hc send`: hc won't deliver to a terminal showing `blocked`, and the dispatcher shows `blocked` when you're needed.)
- **Rules:** the v0 lead loop as code: done → check → review ∥ qa → both green → ship, plus fix rounds,
  escalation, queue, sync. Every action is logged to `~/.foundry/<project>/dispatch.log` and shown in its
  pane, one line per action.
- **State:** none of its own. It reads and writes `board.json`, so it can be restarted at any time and
  picks up where the board says.
- **Notifies you** by reporting its own Herdr status (OSC 7501 `state=blocked`) plus ⚠ on the board and in its pane,
  only for: `needs-you`, a crew agent blocked on a prompt, an agent crashed. PR ready is logged with ⚠.
- **Never:** merges, answers permission prompts, edits code, or makes judgement calls. Anything that
  needs judgement goes to the architect or you.
- `crew down` stops it with the crew. Without the dispatcher, `/fy:status` shows what's pending.

## Running the app (yours only) and the generic config

Agents never start the app, servers or emulators, and never click through a UI: too slow, too many
tokens, and it clashes with what you run. The app is for you:

- `/fy:try [slug|main]` (or **Try** on the board) opens one `app · <slug>` tab in the project's space,
  running `[app].run` interactively in that feature's worktree (or your main checkout). One app tab per
  project; switching features asks first.
- A **machine-wide lock** (`[lock].name`, `~/.foundry/locks/`) is held by the running app and by the checks
  listed in `[lock].checks`. Projects that use the same ports share the lock name, so an app run and an
  emulator-backed test run never collide, including across projects. Verify waits for the lock; `try` asks.
- Merging a feature stops its app tab if it is still running.

`.foundry.toml` is stack-agnostic. `/fy:setup` detects the commands, and nothing is hard-coded:
```toml
base_branch = "main"
builders = 2
max_fix_rounds = 2
worktree_setup = ["cp $ROOT/.env.local .", "<install>"]
[checks]            # in order; all must pass; build always included when the project has one
typecheck = "…"
lint = "…"
test = "…"
build = "…"
[app]
run = "…"
ready = "…"         # optional
[lock]              # only when checks/app use fixed ports, emulators, a local DB…
name = "firebase-emulators"
checks = ["test"]
```

## Permissions: auto-approve, but ask for the dangerous stuff

Crew agents start with `claude --agent foundry:<role> --permission-mode auto --settings <rendered crew.json>`.
Verified in v0: explicit **ask** rules override auto mode and show the agent as `blocked` in Herdr.

- Always ask: anything outside the repo (sudo, global installs, dotfiles, `~/.claude`, `~/.config`, ssh),
  irreversible git (force push, push to base, reset --hard, clean, branch delete, rebase, tag), `gh pr
  merge/close`, releases, deploys, `gh api`, `curl`/`wget`, kill, reading or editing `.env*`/credentials,
  editing CI workflows and security rules.
- Allowed without asking: routine git on `foundry/*` branches, `gh pr create/edit/ready/comment/view`,
  foundry scripts, `hc send`.
- Settings are passed only to crew agents. Nothing is installed globally.

## Backlog, storage, board

- **Feature states:** `idea → specced → ready → queued → building → review → done`
  (side states `blocked`, `needs-you`, `dropped`). Task states: `queued → building → checking → reviewing
  → done` (side states `fixing`, `disputed`, `blocked`, `needs-you`).
- **Store:** `~/.foundry/<project>/` (outside git): `board.json`, `crew.json`, `dispatch.log`,
  `features/<slug>/{spec.md, plan.md, jobs/, runs/}`. Only `scripts/board` writes `board.json`, with a lock.
  When a feature starts, `spec.md` and `plan.md` are committed to `docs/foundry/<slug>/` on its branch,
  so they appear in the PR.
- **Board UI: a native Herdr mod** (`foundry-board`, GPUI; mods can't show HTML), linked by `/fy:setup`:
  - Columns: Ideas · Specced · Ready · Queued · Building · In review · Done.
  - A card shows the title, lane, task progress, builder, PR number, and ⚠ when something needs you.
  - Detail view: spec, plan, tasks, last report lines, agent decisions. Buttons: **Start**,
    **Focus agent** (`agent.focus`), **Open PR**, **Open spec**.
  - It watches `~/.foundry/<project>/` and updates live. Start calls the same script as `/fy:run`.
- **Browser board (v2):** a read-only localhost view of the same `board.json`.

## Quality mechanisms

- **Checks by script** (`scripts/check`): acceptance commands, stub scan, wiring grep, frozen-path
  ratchet, scope warning, clean tree.
- **Dispute, don't weaken:** builders never edit frozen tests or acceptance commands; they report `disputed`.
- **Rationalisation tables** in every role prompt.
- **Review labels:** critical / required / optional / nit / fyi, verdict approve | request-changes. Only critical and
  required loop back (reported as blockers). Depth: `[review] depth = "auto"|"basic"|"deep"` (auto: quick → basic).
- **Learnings (v2):** `docs/foundry/learnings.md`; the architect reads it before planning.

## Token budget rules

- Role prompts and skills under ~80 lines; details in reference files read on demand.
- Jobs are generated by `scripts/job` (no LLM tokens); reports are one line plus a path.
- Routing is done by the dispatcher (no LLM tokens). The lead only sees what needs judgement.
- Reviewer and QA start from `git diff --stat` and targeted reads.
- Builders keep context for their own feature (fix rounds, PR comments) and are `/clear`ed when it ends.
  The shared reviewer and QA are `/clear`ed between jobs for different features.
- Cheapest model that does the job; subagents default to Sonnet or Haiku.

## Commands

| Command | What it does |
|---|---|
| `/fy:new [--quick] <idea>` | add to the backlog (quick items are Ready at once after a contract confirm) |
| `/fy:spec <slug>` | interview → `spec.md` → you approve |
| `/fy:research <slug>` | researcher spike → `research.md` → you decide on blockers (also run by `/fy:plan` when needed) |
| `/fy:plan <slug>` | architect writes contracts → you approve → Ready |
| `/fy:run <slug>` | queue a Ready feature (overlap check) |
| `/fy:go <change>` | shortcut: new + spec/plan as the lane needs + run |
| `/fy:board` | open the board tab |
| `/fy:status` | board + crew + dispatcher in ≤ 15 lines; cleans up merged features |
| `/fy:address <pr>` | your PR comments → fix round |
| `/fy:decide <slug>` | answer a `needs-you` item |
| `/fy:up [--builders N]` · `:down` | start / stop crew and dispatcher |
| `/fy:setup` | `.foundry.toml`, board mod, smoke test |

## Plugin layout

```
foundry/
  .claude-plugin/{plugin.json, marketplace.json}
  skills/{setup, up, down, status, new, spec, plan, run, go, address, decide, board}/SKILL.md
  agents/{architect, builder, reviewer, qa}.md
  settings/crew.json
  scripts/{board, crew, dispatch, job, check, worktree, pr-body}  + lib/, test/
  mods/foundry-board/{mod.json, main.js}
  docs/{design.md, spikes.md, plans/}
```

## Phases

- **v0 (built):** quick lane, one builder, LLM lead loop (`skills/go/lead-loop.md`), checks, reviewer, QA,
  PR, `address`. Remaining: end-to-end run on a real project.
- **v1:** dispatcher, several builders, architect + standard/full lanes (spec, plan), backlog commands,
  escalation, sync, Herdr board mod. Plan: `plans/v1.md`.
- **v2:** browser board, `auto_pull`, learnings, GitHub-issue intake, QA screenshots, per-feature
  token/time on the board.

## Borrowed from

addyosmani/agent-skills (lifecycle, rationalisation tables, sizing, review labels, personas) · superpowers
(TDD, evidence over claims, two-pass review) · squid ("no agent writes and judges", PR as the human gate) ·
loom (script-run checks, wiring and stub checks, dispute-not-weaken, daemon-owned completion) · BMAD (triage,
lanes). Ideas only; no code copied.
