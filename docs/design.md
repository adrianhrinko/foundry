# foundry — design

How foundry works inside, and why. For using it (commands, settings, the board) see [help.md](help.md); that page
is the reference for every option and this one doesn't repeat them.

foundry is a standalone Claude Code plugin (`fy`) that turns Claude + Herdr into a local software factory: a
backlog you prepare at your own pace, a crew of role agents started per feature, a no-LLM dispatcher that keeps the
work moving, and you at two gates: **what to build** and **what gets merged**. Everything runs on your machine;
nothing needs GitHub.

## Principles

1. **You steer, the crew flows.** You approve specs and plans, answer the questions only you can, review and merge.
   Everything in between runs by itself.
2. **Prepare anytime, run when ready.** Specs and plans are written in any session and wait on the board. Ready
   features start by themselves in dependency order (`[run] auto_start`), or when you say.
3. **Thinking in agents, plumbing in scripts.** Agents spec, plan, build and review. Scripts route reports, run
   checks, write summaries and merge. No tokens go on routing, and routing is unit-tested.
4. **No agent grades its own work.** The builder writes; `check` and `verify` (scripts) test; the reviewer judges;
   you approve.
5. **Contracts, not vibes.** Every task has the spec criteria it delivers, the files it may change, acceptance
   commands a script runs, symbols that must be wired, tests it may not weaken. Contracts are validated when saved.
6. **Agents never run the app.** No servers, emulators or UI clicking by agents: slow, costly, and it clashes with what
   you run. The app is yours (`/fy:try`); end-to-end suites run as `[checks]` scripts.
7. **Generic.** Nothing is tuned to a stack. Everything project-specific lives in `.foundry.toml`, detected by
   `/fy:setup`, and in the project brief `docs/foundry/project.md` that every crew job reads.
8. **Opt-in for new flow behaviour.** Anything that changes how features move (autopilot, auto-merge, plan critic, merge verify,
   notifications, port slots) is off until you turn it on.
9. **Quiet.** No global hooks, no telemetry, no settings outside the crew's own. Agents never push.

## Roles

| Role | What it is | Model |
|---|---|---|
| **lead** | Your own Claude session in the main checkout. Its role is a marked block in `CLAUDE.local.md` (written by `/fy:up`, excluded from git), so it survives `/clear`. Triage, specs, plans, queueing, status, answering escalations. Never changes code unless you say so for that change; hands work to the crew. Understands plain words; the fy skills are model-invocable for it, except `merge`, `undo`, `up`, `down`, `setup`, which you type. | yours |
| **dispatcher** | `scripts/dispatch`, a Node script in the `dispatcher` tab. No LLM. | — |
| **researcher-&lt;slug&gt;** | Tech spike before planning: tries the real APIs, dependencies, platform and account limits from a scratch folder; writes `research.md` (go / caveats / blocked). Never touches the repo. | Opus |
| **architect-&lt;slug&gt;** | Plans (spec → task contracts + ADR), resolves stuck work (disputes, exhausted fix rounds), and after a merge sorts the lessons. Asks you directly for decisions that are yours. | Opus |
| **builder-&lt;slug&gt;** | Builds one feature in its own worktree and Herdr space, test first, one commit per task; fix and sync rounds. | Sonnet |
| **reviewer-&lt;slug&gt;** | Reviews the branch (basic for quick, deep for standard/full) and, with `[plan] critic`, the plan before you see it. Keeps its findings for re-reviews. | Opus |

- **Per feature, on demand.** A job sent to an agent that isn't running starts it (`scripts/space`), with the job as its
  first message. Features plan, build and review in parallel; nothing sits idle. Agents stop when their part ends;
  builder and reviewer stay until the merge.
- **Launch:** `claude --agent fy:<role> --permission-mode auto --settings <rendered settings/crew.json>` in an hc
  terminal, with crew env (slot ports, foundry paths). `[models]` can override a role's model.
- **Herdr layout:** the project's space has the `lead`, `dispatcher` and `board` tabs, plus `researcher · <slug>` /
  `architect · <slug>` tabs while they run. Each feature in progress gets its own space in its worktree
  (`~/.herdr/worktrees/<repo>/foundry-<slug>`), nested under the project, holding its builder, reviewer, review and
  app tabs. It closes on merge.
- **Agents ask you themselves** (AskUserQuestion, recommended option first) when a decision is yours; Herdr shows them
  *blocked*. Every answer is recorded with `board decision` and appears in the review summary.

## How work flows

```
 idea ─▶ specced ─▶ (researching) ─▶ planning ─▶ planned ─▶ ready ─▶ queued ─▶ building ─▶ review ─▶ done
   /fy:new   /fy:spec    /fy:research    architect   (critic)   you approve       dispatcher         you merge
                                                                                     │      ▲
                                    side states: needs-you · dropped · on hold       ▼      │ fix / feedback / sync
```

**Autopilot** (`[autopilot] on`): your last step is the approved spec. The dispatcher picks up `specced` features
(oldest first, as many as `builders`) and runs the prep the lead otherwise drives: architect plan → plan critic →
`board plan` → Ready → start. The architect may answer `needs-research` (once); the researcher's `go`/`caveats` send
it back to planning on the findings, `blocked` goes to you. Critic findings get one revision and a second critic;
still open → you. The prep state lives in `f.prep` (plan · research · critic · revise · approve), so a crashed prep
agent is restarted like any other. In every job, agents take their recommended option instead of asking and record it
with `board decision`. It then merges any approved, green feature except `review_paths` (the same rule as a feature
with auto-merge on; only the blanket `[merge] auto` policy keeps the extra guardrails).
`[autopilot] from = "ready"` skips the prep: specced features stay yours to plan and approve, and autopilot only
starts Ready features and merges them.

**Lanes** (chosen at triage): *quick* (≤ ~100 lines, one area, no new data model/API/auth): no spec, the lead writes one
contract, one "y". *standard*: short interview, architect plan. *full*: full interview, ADR, research when needed.

**Order.** A feature can come `after` others and belong to an `epic` (a name). It starts only once every predecessor
is merged, except on top of a single predecessor in review, by your explicit choice (`stacked_on`: it branches from
that one, picks up its fixes and merges after it). `board next` lists what can move.

**Inside `building`** (phases): `build` → per task: builder reports `done` → `check` (script) → pass, or a fix round
(max `max_fix_rounds`) → architect → you. All tasks done → `verify` phase: the reviewer and `verify` (every `[checks]`
command, build included) run at once. Both green → summary written → merge policy: auto-merge, or **review** (you).
Blockers or red checks → fix round → re-review since the pre-fix head → again. A fix sent to a feature already in
review (yours via the annotator, or the lead's) brings it back through review and verify.

**Plans** are vertical slices: each task delivers one behaviour end to end, ≤ ~100 lines, with `criteria` (the spec's
numbered acceptance criteria it covers), `files`, `acceptance`, `wiring`, `frozen`, `depends_on`. The builder runs
tasks in waves; tasks sharing files never run in parallel. With `[build] parallel`, a wave's file-disjoint tasks are
written at once by implementer subagents in the feature's worktree; the builder still checks and commits them one by one. With `[plan] critic`, the reviewer checks the plan against
the spec, ADR and learnings; required findings go back to the architect once before you see the plan.

**Escalation: architect first, then you.** The architect may correct a check that contradicts the spec, give the
builder a concrete approach, split a task, or rule a finding not-a-blocker. It asks you first when the fix would change
what the spec promises, needs new scope, or touches security or data-model decisions; a second failure goes to you.
Permission prompts are always yours.

**Several features at once.** `builders = N` features in progress. A Ready feature that shares files with work in
progress waits (or starts anyway, your call). When a feature merges, every other one in progress syncs: its builder
merges the base in (never rebases) and it goes through verify again.

**Review and merge (yours).** The board's **Review** opens herdr-annotator on the branch; **Send review** goes to the
builder, which saves it, fixes and answers each comment. **Merge** (`scripts/merge`) does a local `--no-ff` merge in
your main checkout; with `[merge] verify` it first makes the merge in a throwaway worktree, runs all checks there, and
moves the base branch only if they pass. It runs in its own "merge · <slug>" tab (`merge --tab`; closed on success, left open on failure), one at a time per
feature (lock), and writes its current step to `~/.foundry/<project>/merge-<slug>.json`, which the card and page show
(the dispatcher drops the file if the merge was killed). If the check fails, nothing is merged; the page lists what
failed and offers **Send to builder** (`mergefix` report: a fix round with the evidence, the builder merges the base in
first, then review + verify again), **Retry** and **Details**. On merge: worktree, branch and space removed, port slot freed, learn job
queued if the feature needed fixes or decisions. `/fy:undo` reverts with a new commit.

## The dispatcher

- **Inputs:** reports appended to `~/.foundry/<project>/inbox.jsonl` by `board report` (read from a saved offset, so a
  restart loses nothing); agent status from `hc events`; a 30 s tick. Not `hc send`: hc won't deliver to a terminal
  showing *blocked*, and the dispatcher shows *blocked* when you're needed.
- **Reports are a small grammar** (`done <slug> <task> <sha>`, `review <slug>: <n> blockers`, `blocked|disputed|resolved|
  escalated <slug> [task]: why`, `feedback`, `merged`, …). `board report` parses each line against the board and exits 2
  with the accepted formats when it doesn't fit, so the agent resends instead of the feature sitting forever.
- **Rules** (`lib/rules.mjs`, pure and unit-tested): `applyEvent` handles one report; `reconcile` is level-triggered and
  starts whatever the board says is due: queue, start, verify, review, fix rounds, escalations, syncs, learn jobs.
- **Recovery:** an agent that exits mid-job, or sits in Herdr's *error* state for 5 min with a job in flight, is
  restarted with the same job once (twice → you). A builder that stops with tasks unfinished gets them again once. A
  building feature with no report for `[dispatch] stall_minutes` while no agent works is flagged, then again with
  doubling gaps; from the second flag on it needs you.
- **State:** none of its own beyond the inbox offset; it reads and writes `board.json`, so it can restart any time. It
  restarts itself after a foundry update (exit 75, wrapped by `crew up`) once nothing is in flight.
- **Tells you** via its own Herdr status (OSC 7501 *blocked*), ⚠ on the board and its Needs-you strip, and with
  `[notify]` a desktop notification or your own command. Only for: needs you, an agent blocked or crashed, ready for review.
- **Never** answers permission prompts, edits code or makes judgement calls.

## Running the app, ports and locks

`/fy:try [slug|main] [target]` runs `[app].run` (or an `[app.targets.*]` variant) in a visible tab from a feature's
worktree or your main checkout; `prepare` runs first. Two ways to keep parallel work from fighting over fixed ports:

- **`[ports]` slots** (preferred): each feature in progress gets a slot; everything run for it gets `FOUNDRY_SLOT` and
  each port shifted by `slot × stride`. The main checkout is slot 0.
- **`[lock]`**: a machine-wide lock (`~/.foundry/locks/`) held by the running app and by the checks and acceptance
  commands listed; they wait instead of clashing, across projects too. A builder that needs a stateful stack (a local
  DB) holds it while it uses it with `scripts/stack take <task>` and `stack release`: the hold belongs to the feature,
  its own checks pass through it, and that task's check also ends it (as do the builder's terminal closing and
  `[lock] idle_minutes`).
  `[lock] reset` runs when the stack passes to another feature, so nobody builds on another branch's schema or data.

`/fy:deploy` (only with `[deploy]`) deploys a base-branch commit you pick, in a visible tab. Crew agents never deploy.

## Quality mechanisms

- **`scripts/check`** per task, on the task's own commits (`<slug> <task>: …`, up to the sha it reported): acceptance
  commands (with `[check] clean`, in a throwaway checkout of that commit), no stubs (TODO/FIXME/not implemented),
  frozen paths untouched, wiring symbols used outside their file, scope and later-work warnings.
- **`scripts/verify`** keeps every run: the previous evidence and logs move to `runs/history/` (merge checks too). With
  `[verify] triage`, a failure that passes on a rerun is flaky and one that also fails on the base branch is *base red*;
  neither sends the builder on a fix round.
- **Contract validation** (`board task add`, `board plan`): wiring entries are tokens, acceptance lines are
  unattended commands, `frozen` never covers a path a sibling task changes; warnings for lint-only acceptance and
  plans over 10 tasks.
- **Dispute, don't weaken:** builders never edit frozen tests or acceptance commands; they report `disputed`.
- **Review labels:** critical / required (block, loop back) · optional / nit / fyi. Deep review adds security and
  performance subagents by risk, not size.
- **Learnings:** after a merge that needed fixes or decisions, the architect sorts each lesson: a foundry flaw →
  `foundry-feedback.md`; an open bug or something a script could check → a backlog idea; real guidance →
  `learnings.md`, tagged with the paths it applies to (capped by `[learn] max_kb`). Build and review jobs get only the
  entries for their files.
- **Evidence:** check logs, review files, `evidence.md` (+ `[verify] artifacts` such as e2e screenshots) and a
  summary with effort (agent time, tokens) per feature.
- **Rationalisation tables** ("red flags") in every role prompt. What every role shares (jobs and reports, asking
  you, autopilot, freeport, permissions) is one file, `references/crew-rules.md`, appended to each agent's system
  prompt at launch (`--append-system-prompt-file`).
- **Size budget** (`[plan] max_tasks`, `max_lines`) per project, in the architect's, critic's and reviewer's jobs.
- **Trust boundaries:** contracts that touch auth, access rules, endpoints, stored or rendered input or external data
  name who is denied and test it; the plan critic requires it.

## Permissions

Crew agents run in auto mode with `settings/crew.json` rendered per project: allow foundry scripts, routine git, reads
of the repo and edits in worktrees and `~/.foundry`; **ask** for anything outside the repo, irreversible git (push,
reset --hard, rebase, branch delete, …), `gh api`/releases, remote shells/copies (ssh, scp, rsync), deploys, kill,
`rm -r` of the home folder, keychain secrets, `.env*`/credentials, CI workflows and security rules. Ask rules override
auto mode and show the agent as *blocked*. WebSearch and WebFetch are allowed (the researcher reads docs and changelogs,
builders look up APIs). Everyday commands (curl to local emulators and probe servers, `rm -rf` of
scratch dirs, `chmod +x`, reading provisioning profiles) are left to the auto-mode classifier, not asked: they were
~80% of crew prompts and none was an irreversible or outside-the-repo action. `kill`/`pkill`/`killall` still ask:
 agents free ports with `scripts/freeport`, which stops only processes running in their own feature's worktree,
 its scratch folder or research folder, and refuses your app's and other features'. The settings go only to
crew agents; nothing is installed globally. Allow rules (not `--add-dir`) give shared agents the worktrees, since
`--add-dir` asks for folder trust each session.

## Storage

- `.foundry.toml` in the repo: settings (reference in help.md).
- `~/.foundry/<project>/` (outside git): `board.json` (only `scripts/board` writes it, under a lock), `inbox.jsonl`,
  `dispatch.log`, `learnings.md`, `foundry-feedback.md`, `deploys.jsonl`, `features/<slug>/` (spec, research, plan,
  ADR, `tasks/T<n>.md`, jobs, runs).
- When a feature starts, its spec, plan and tasks are committed to `docs/foundry/<slug>/` on its branch, so they merge
  with the code.
- The board UI is a native Herdr mod (`mods/foundry-board`, GPUI; mods can't show HTML), installed by `scripts/ui`:
  Board and Graph views, a page per feature (Brief, Tasks, Overview, Activity) and its buttons.

## Decisions along the way

- **GitHub delivery removed** (2026-12-02): PRs, CI gate, PR comments → fix rounds, a GitHub App identity. Built and run
  for real, then removed so the solo flow stays simple; kept at tag `github-delivery-v1` for team mode
  ([plans/future.md](plans/future.md)).
- **QA agent removed:** replaced by `scripts/verify`, since agents don't run the app.
- **Standing shared crew → per-feature crew** started on demand: no idle agents, no cross-feature context in a
  reviewer, parallel planning and review.
- **foundry's own review UI removed** in favour of herdr-annotator.
- **Lead as a session, not an agent:** its role lives in `CLAUDE.local.md`; plain words are enough to drive it.

## Borrowed from

addyosmani/agent-skills (lifecycle, rationalisation tables, sizing, review labels) · superpowers (TDD, evidence over
claims, two-pass review) · squid ("no agent writes and judges") · loom (script-run checks, wiring and stub checks,
dispute-not-weaken, daemon-owned completion) · spec-kit and BMAD (triage, lanes) · Matt Pocock's skills. Ideas only;
no code copied.
