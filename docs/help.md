# foundry: help

A software factory with you in the loop, on your machine. You decide **what** to build and **what** gets merged;
a crew of Claude agents in Herdr builds, checks and reviews it in between.

## The process

```
 PREPARE (any session, any time; no crew needed)
 ┌──────────────┐    ┌──────────────────┐    ┌──────────────────────┐
 │ /fy:new │ ─▶ │ /fy:spec    │ ─▶ │ /fy:plan        │ ─▶  READY
 │  idea        │    │  interview → you │    │ (researcher spike →) │
 │              │    │                  │    │  architect → you     │     (quick: /fy:new --quick
 └──────────────┘    │  approve spec    │    │  approve tasks       │      = one contract, one "y")
                     └──────────────────┘    └──────────────────────┘
                                                     │  starts by itself ([run] auto_start; held while it shares
                                                     │  files with work in progress) · or /fy:run · /fy:go = all
                                                     ▼
 EXECUTE (the crew, by itself)                     QUEUED ── waits for a free slot (builders = N)
 ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 │ feature space in Herdr (its worktree): builder builds task by task, test first, commits  │
 │      ▼                                                                                   │
 │ check (script, per task) ─fail─▶ fix round (max 2) ─▶ architect ─▶ you (needs-you)       │
 │      ▼ pass                                                                              │
 │ reviewer (basic for quick, deep for standard/full)  ∥  verify (all [checks], build)      │
 │      ▼ approve + green                     ─blockers/red─▶ fix round ─▶ back to review   │
 │ summary written ─▶ merge policy allows it? ──yes──▶ AUTO-MERGE ─────────────┐            │
 └──────────────────────────────────────────────────│no───────────────────────┼────────────┘
                                                    ▼                          │
 REVIEW (you)                                   IN REVIEW                      │
   board → feature → Review (annotator: comment lines, ranges, files)          │
     ├── Send review ─▶ builder ─▶ fix round ─▶ checks ─▶ re-review ─▶ IN REVIEW
     ├── Try (the app from that branch)  ·  Editor                             │
     └── Merge ─────────────────────────────────────────────────────────────────┤
                                                                                ▼
 DONE: merged into the base branch · space, worktree and branch removed · other features sync ·
       next queued feature starts · lessons sorted: learnings.md, backlog ideas, foundry feedback (if it needed fixes) · /fy:undo to revert
```

**Order.** A feature can come after others (`after`) and belong to an epic (`epic`, just a name); the lead proposes
both when you add or spec it (`board feature set <slug> after=a,b epic=<name>`). Spec and plan may run ahead, but a
feature only **starts** once every predecessor is merged. One exception: if the only open predecessor is in review,
you can start on top of it (Start anyway / `/fy:run` asks); its branch grows from that one, picks up its fixes, and
merges after it. `board next` (also in `/fy:status`) lists what can move now, first things first, and what waits.
On the board, columns before work starts are in that order too (Queued: the order the crew takes them); a card that
can't start yet says `⛓ after …`, and each epic has its own colour (stripe and name). **Group: epic** in the header
shows one swimlane per epic. **Graph** (next to Board) draws the dependencies: one column per step, arrows from
what comes first (dashed once merged), click a feature to open it; done ones on request, features without links listed
below it.

Two human gates, both yours: **what to build** (contract or spec + plan) and **what was built** (review + merge).
The second one can be automated per project or feature with the merge policy (see Settings).

## Commands

You don't have to type them: tell your `lead` session what you want in plain words ("build X", "spec it", "what
needs me?") and it runs the matching step. Each step ends by offering the next (`Plan it now? (y/n)`): `y` runs it
for the same feature, anything else is a new request. Only `merge`, `undo`, `up`, `down` and `setup` must be typed;
ask for one in words and the lead gives you the command.

| Command | What it does |
|---|---|
| **Setup and crew** | |
| `/fy:setup` | Once per folder, new idea or project in progress: you describe it, it reviews it critically (and for a new idea proposes stacks + architectures to pick from, then scaffolds it), writes `docs/foundry/project.md`, a minimal `.foundry.toml` with one *careful / balanced / hands-off* choice, runs the checks once, proposes the first backlog, offers herdr-annotator, starts the crew. Run it again to redo any part. |
| `/fy:up` | Starts what's missing: the dispatcher, and the agents features in progress need; opens the board; names your tab `lead`. Running it again changes nothing. |
| `/fy:down` | Stops the crew (asks first if features are in progress). Worktrees and the board stay. |
| `/fy:status` | Board, what can move next (in dependency order), crew and the last dispatcher lines, in a few lines. |
| `/fy:config [key [value]]` | Shows or changes a setting in `.foundry.toml` (e.g. `merge.auto quick`). |
| **Prepare** | |
| `/fy:new [--quick] [--auto-merge] <idea>` | Adds an idea to the backlog. `--quick`: agree a one-task contract now, ready at once. |
| `/fy:spec <slug>` | Offers to split a big idea into several features, then interviews you (questions with recommended answers, until done or "enough"), writes the spec, asks you to approve. |
| `/fy:research <slug>` | The researcher runs a tech spike before planning: tries the real external APIs, dependencies and platform limits, and reports go / caveats / blocked. You decide on blockers (spec change, plan anyway, drop). `/fy:plan` runs it by itself when the spec depends on something untried. |
| `/fy:plan <slug>` | The architect asks about open decisions, splits the spec into vertical slices (each with its spec criteria and checks); with `[plan] critic`, the reviewer checks the plan first; you approve or edit; the feature is ready. |
| **Run** | |
| `/fy:run <slug>… [--auto-merge \| --review]` | Queues ready features (refuses while a predecessor isn't merged; asks to build on one in review; warns about file overlaps). Needed only with `auto_start = false`, or to start a held feature anyway. |
| `/fy:go <change>` | Shortcut: triage → new (+ spec + plan if needed) → run. |
| **Review and merge** | |
| `/fy:review <slug> [--editor]` | Summary in chat + the annotator review tab in the feature's space (or the worktree in your editor). |
| `/fy:try [slug\|main] [target] \| stop` | Runs the app in a visible tab: from a feature's branch or your main checkout, the way you pick (`[app.targets.*]`: simulator, phone, …; asks when there are several). On the board: **Try** on a feature, **Try main** in the header. |
| `/fy:deploy [target] [commit] \| status` | Only with `[deploy]`: deploys a commit of the base branch (you pick it from the ones not deployed yet) with your own deploy command, in a visible tab. On the board: **Deploy** in the header lists them; click one (twice when the target asks to confirm). The lead runs it from "deploy"/"ship it", always asking which commit first. |
| `/fy:merge <slug>` | Merges into the base branch in your main checkout (refuses safely on conflicts or your own changes in the way). |
| `/fy:undo <slug>` | Reverts a merged feature with a new commit and puts it back in Ideas. |
| **When something needs you** | |
| `/fy:decide [slug]` | Shows what was escalated to you, with options; turns your choice into the next step. |
| `/fy:learn [slug]` | Shows `learnings.md`, or queues the architect to learn from a feature. It sorts each lesson: a flaw in foundry → `foundry-feedback.md` (`/fy:status` mentions it); an open bug, or something a script could check → a backlog idea; real guidance → `learnings.md`, tagged `[paths: …]` with the files it applies to. Each build and review job gets only the entries for its files (untagged ones always); plan and research get all. |
| `/fy:help [topic]` | This page (topics: process, commands, review, settings, crew, files, trouble). |

## Review

- **Board** (`board` tab): newest tickets on top. Click one for its page: **Brief** (the spec or idea), **Tasks** (a menu of
  the tasks on the left; the chosen one in detail: state, fix rounds, commit, acceptance criteria, checks, files), **Overview** (summary: changes, checks, agent review, decisions, effort) and **Activity**.
  A **Needs you** strip above the columns lists every feature waiting on you and every agent blocked or crashed, one line
  each; click one to open its feature. To hear about them away from Herdr, turn on `[notify]` (see Settings).
  Buttons by state: **Spec in lead** (idea) · **Plan in lead** (specced) · **Approve plan** (the tasks on the Tasks tab,
  the architect's or your own from Edit) · **Start** (only when it doesn't start by itself, or is held: "Start anyway") ·
  **Edit** · **Review** · **Merge** (click twice) · **Try** (asks how, when the app has several targets) · **Editor** · **Builder** · **Auto-merge**.
- **Hold** (before it's built, or while it needs you): pick why (blocker, needs a spike, waits on other tickets, needs a
  decision). It stays in its column, dashed and faded at the bottom, with "⏸ On hold · why"; it never starts or builds
  until **Resume**. From chat: `board feature set <slug> on_hold="why"` (empty resumes).
- **Spec in lead** / **Plan in lead** type `/fy:spec <slug>` / `/fy:plan <slug>` into your `lead` session (when it's idle)
  and switch to it: interviews and the architect's questions happen in chat, not on the board.
- **Edit** turns the Brief and Tasks into two editors, Spec (`spec.md`) and Tasks (`tasks.md`); **Save** applies the tasks to the
  board (a mistake shows its line and keeps your text). From a terminal: `scripts/edit <slug> --here` uses `$EDITOR`. Before a feature starts you can add and remove tasks; after, only change them,
  and the crew picks the change up with its next job or check.
  Contracts are checked as they're saved: `wiring` entries are single tokens (no spaces), `acceptance` lines are commands
  that run unattended (human checks go in `criteria` as "(you, in review)"). Writing the plan refuses a `frozen` path that
  a task of the same feature changes, and warns on lint-only acceptance and on more than 10 tasks (split into features).
- **Review** opens herdr-annotator in the feature's space, on its branch against the base. Comment on lines, ranges or
  whole files, then **Send review**: the builder saves it, the dispatcher runs a fix round (fix → check → re-review →
  verify) and the feature comes back to you with the builder's answers.
- **Agent review** comes first, always: basic (quick lane) or deep (spec + correctness, readability, architecture,
  security, performance; specialists only where the diff is risky). Labels: critical · required · optional · nit · fyi.

## Settings (`.foundry.toml`, change with `/fy:config`)

| Key | Meaning |
|---|---|
| `base_branch` | The branch features start from and merge into. |
| `builders` | Features in progress at once (each gets its own builder and Herdr space). |
| `max_fix_rounds` | Automatic fix rounds before the architect (then you) is asked. |
| `worktree_setup` | Commands run in each new worktree (copy env files from `$ROOT`, install deps). |
| `[checks]` | Commands verify runs, in order, for every feature (build included). |
| `[verify] artifacts` | Paths or globs in the worktree (e.g. `["e2e/screenshots/**", "playwright-report/**"]`) that verify copies to the feature's `runs/verify/artifacts/` after the checks, listed in the evidence and the review summary. Each run replaces the last one's. |
| `[verify] triage` | `false` (default). `true`: a failed check runs once more in the worktree (passes → *flaky*, noted), then on the base branch in a throwaway worktree (`worktree_setup` first; fails there too → *base red*: not this feature's, you're told, and it never auto-merges). Verify passes when every failure is one of those, so the builder isn't sent to fix tests the branch didn't break. The triage is at the end of `runs/evidence.md`. |
| `[build] parallel` | `false` (default): the builder writes tasks one at a time. `true`: the build job splits each wave into batches of tasks that share no `files` (shown as `[T1 ∥ T3] → T2`); a batch's tasks are written at once by implementer subagents in the feature's worktree (they don't commit or use the shared stack), then the builder runs each task's acceptance, commits and reports it in turn. Faster on plans with wide waves; more tokens. |
| `[check] clean` | `false` (default). `true`: a task's acceptance commands run in a throwaway checkout of the commit the builder reported (`worktree_setup` first), not the live worktree, so the builder's next task can't change the result. Slower; off, a check on a worktree with later work warns *later work in the worktree*. |
| `[app] run`, `ready`, `ports`, `prepare` | Your dev command for `/fy:try`; agents never run the app. `prepare`: runs first in the app tab (e.g. a native dev build); the app starts only if it passes. Both get `$ROOT` (main checkout) and `$HOST_IP` (this machine's LAN address). `ports`: whatever listens on them is stopped before it starts (leftovers, apps started by hand); the tab warns if one goes down. |
| `[app.targets.<name>]` | Ways to run the app (`label`, plus any `[app]` key to override, and `env = ["KEY=value"]` with `$ROOT`/`$HOST_IP`). The first is the default; **Try** on the board asks which one. E.g. `sim` and `device` with `env = ["EXPO_PUBLIC_EMULATOR_HOST=$HOST_IP"]` so a phone reaches the emulators on this machine. |
| `[deploy] run`, `prepare`, `env`, `checks`, `confirm` | Optional; without it there is no deploy anywhere. Your deploy command (gets `$ROOT`, `$SHA`, `$TARGET`, `$BRANCH`, `$HOST_IP`); `checks` = names from `[checks]` run first; `confirm` (default `true`) = a second click. Runs in your main checkout when it's clean at that commit, else in a throwaway worktree (`worktree_setup` first). History: `~/.foundry/<project>/deploys.jsonl`, outside git. Crew agents never deploy. |
| `[deploy.targets.<name>]` | Where to deploy (`label` plus any `[deploy]` key): e.g. `staging` with `confirm = false` and `prod`. The first is the default. |
| `[lock] name`, `checks`, `acceptance` | Machine-wide lock for fixed ports/emulators, shared by `try`, the listed checks and task acceptance commands containing one of the `acceptance` fragments (the task check then holds it for all its acceptance commands). Builders run those commands through `scripts/locked`, so their own test runs wait too. Not needed for ports you move with `[ports]`. |
| `[lock] reset`, `idle_minutes` | For a stack with state (a local DB). Builders hold the stack while they use it in a task with `scripts/stack take <task>` and `stack release` when that batch is done (others wait; the task's check also releases it, as do the builder's terminal closing and `idle_minutes`, default 15, untouched). `reset` (e.g. `pnpm db:reset`) runs in the new holder's checkout when the stack passes to another feature or comes back from your app. While a builder holds it, **Try** says so; try again after its check. |
| `[ports] stride`, `NAME = port` | Optional: each feature in progress gets its own ports, so parallel features (and your running app) don't fight over them. A feature takes the lowest free slot (1, 2, …) when it starts and frees it on merge or drop; your main checkout is slot 0. `worktree_setup`, task acceptance, verify, the feature's crew and `/fy:try` get `FOUNDRY_SLOT` and each `NAME` = port + slot × `stride` (default 100). Your commands use those variables: e.g. `FIRESTORE_PORT = 8080` and a `worktree_setup` step that writes the ports from env into the emulator config, or a test script that reads `$FIRESTORE_PORT`. `[app] ports` equal to a `[ports]` port move with the slot. Features started before `[ports]` keep the fixed ports. |
| `[models] <role>` | Overrides a crew role's model, e.g. `builder = "opus"` (defaults: builder Sonnet, others Opus). |
| `[models] builder_fix` | Unset (default). E.g. `"opus"`: from the 2nd fix round of a task (or of review/verify) the builder hands the fix to a subagent on that model, then checks and commits it itself. Claude builders only. |
| `[vendors] <role>` | `"claude"` (default) or `"codex"`: the agent CLI that runs a crew role, e.g. `builder = "codex"` with `reviewer = "claude"`, so a different model reviews the work. `[models] <role>` goes to that CLI (`-m` for Codex; Codex's own default without it). The lead is always your Claude session. A Codex agent runs with its own `CODEX_HOME` (`~/.foundry/<project>/codex-home`, your login linked in, `~/.codex` untouched): a sandbox that writes only the worktrees, foundry's folder, tmp and `~/.cache`; the main checkout read-only; `.env`/credentials unreadable; `git push`, deploys and the other guarded commands ask you (Herdr shows it blocked). It can't ask questions interactively: it reports `blocked` with a question file, and you answer with `/fy:decide`. Unlike Claude's crew, it isn't asked before editing workflows or rules files (Codex can only block reading them too): list those in `[merge] review_paths`. Needs `codex login`. |
| `[vendors] failover` | `false` (default). `true`: when a role's vendor runs out of credits (Claude's 5-hour/weekly limit, Codex's usage limit), the dispatcher restarts the agent on the other vendor with the same job (the worktree and its commits are the handover; the conversation isn't). Who is out is shared by all your projects (`~/.foundry/vendors.json`). At the reset time (or after a one-word test call every 15 min when none was given) the crew goes back to the configured vendors, between jobs, never mid-job. Both out → nothing new starts and the board says so until one is back. On the fallback a role uses `[models] claude` / `[models] codex` (else that CLI's default). Needs both CLIs installed and `codex login`. `hands-off` turns it on. |
| `[vendors] handoff_kb` | `100` (default, about 25k tokens). With failover, the agent that takes over first reads a handoff the dispatcher writes from the stuck agent's own session log (no LLM: the stuck one is out of credits): the job, its messages, commands with exit status and output, files read and edited, its todo list, where it stopped, and the worktree's `git status` + last commits. Newest steps are kept in full, older ones lose their output, then drop out to stay under the cap. File: `~/.foundry/<project>/features/<slug>/runs/handoff-<agent>.md`. The conversation itself can't move between vendors. `0` = no handoff (git state and the job only). |
| `[codex] writable` | More folders a Codex crew agent may write, e.g. `["~/.gradle", "~/Library/Developer/Xcode/DerivedData"]` (absolute or `~/` paths), when its tools keep caches outside `~/.cache`. |
| `[skills] <role>` | The project's own skills a role loads before each job, e.g. `builder = ["supabase", "expo"]`, `reviewer = ["security-review"]` (roles: builder, reviewer, architect, researcher). |
| `[review] depth`, `editor` | `auto` (by lane) · `basic` · `deep`; editor for "Editor". |
| `[plan] critic` | `off` (default) · `full` · `all`: after the architect plans, the reviewer checks the plan (every spec criterion covered, ADR invariants and learnings kept, acceptance that tests behaviour, size) before you see it. Critical/required findings go back to the architect once; what's still open is shown with the plan. The critic also requires every contract at a trust boundary (auth, access rules, endpoints, stored or rendered input, external data) to name who is denied and test it. |
| `[plan] max_tasks`, `max_lines` | A feature's size budget: `max_tasks` (default 10) makes `board plan` warn above it; `max_lines` (default 0 = none) is the changed code + test lines a feature may have. Both go into the architect's, the plan critic's and the reviewer's jobs: the architect splits a bigger feature into features (`after=`), the critic and the reviewer flag one over it. |
| `[merge] auto` | `never` (default) · `quick` · `always`: which features may merge without your review. |
| `[merge] max_lines`, `review_paths`, `push` | Guardrails for auto-merge (size, sensitive paths); push the base branch after merges. |
| `[merge] verify` | `false` (default). `true`: every merge (yours or auto) is made first in a throwaway worktree at the base branch (`worktree_setup` runs there), all `[checks]` run on that merged result, and the base branch moves only if they pass. A failure changes nothing: the feature stays in review with ⚠ and the evidence in `runs/merge-verify/` (`/fy:merge` offers to send it back: its builder merges the base in and fixes it). Catches two features that pass alone but break together. |
| `[learn] max_kb` | Size cap for `learnings.md` (default 12): the learn job merges and drops old entries to stay under it. |
| `[run] auto_start` | `true` (default): Ready features start by themselves, in order; one that shares files with work in progress waits. `false`: you start them. |
| `[autopilot] on` | Off by default (board header: **Autopilot**). On: an approved spec goes on by itself. The architect plans it (asking for a research spike first when the spec depends on something untried), the plan critic stands in for your approval (one revision on required findings; still open → needs you), then it starts and builds. Agents take their recommended option instead of asking you and record it as a decision for the summary. It merges when review and checks pass; only `[merge] review_paths` still wait for you (a feature's own auto-merge `no` also keeps it for you). You're still needed for a blocked research verdict, an open plan finding, an escalation, a failed merge check and permission prompts. |
| `[dispatch] stall_minutes` | `45` (default): a building feature with no report for this long, while none of its agents is working, is flagged (board note + notification), then again after 2×, 4×, … that long; from the second flag on it shows ⚠ on its card and in the Needs-you strip. `0` turns it off. An agent stuck in Herdr's *error* state for 5 min with a job in flight is restarted with that job (once; again → needs you). |
| `[notify] desktop`, `command` | Off by default. When the dispatcher flags you (needs you, an agent blocked or crashed, ready for your review): `desktop = true` shows a desktop notification (macOS; `notify-send` on Linux); `command` runs with the text in `$FOUNDRY_MESSAGE` (and `$FOUNDRY_PROJECT`), e.g. a push to your phone. The same text isn't repeated within 10 min. |

Auto-merge happens only when: the agent review approves, all checks pass, no agent decisions or disputes, ≤ 1 fix round,
≤ `max_lines`, nothing in `review_paths` touched. Otherwise the feature waits for you, with the reason.

**End-to-end checks.** An e2e suite (Playwright, Maestro, Detox, Cypress, …) is just another `[checks]` entry: verify runs
it as a script, so agents still never start the app or click through it. If it needs fixed ports, an emulator or a
local DB, list it in `[lock] checks` so it waits for your running app instead of clashing. Point `[verify] artifacts`
at its screenshots or report to have them next to the review summary.

## The crew

| Who | What | Where |
|---|---|---|
| **lead** | your Claude session; talk to it in plain words or use the commands: status, issues, specs, plans; hands all code work to the crew and changes code only when you say so explicitly. `/fy:up` keeps this role in `CLAUDE.local.md` (main checkout, kept out of git) | your tab, named `lead` |
| **dispatcher** | no-LLM script, always on: routes reports (`board report` rejects a malformed line or an unknown feature/task with exit 2, so the agent resends it), runs checks/verify, starts agents when there's a job, merges by policy, flags you (shows *blocked*); restarts itself with the new code after a foundry update, once no check is running | `dispatcher` tab |
| **builder-&lt;slug&gt;** | builds one feature, commits locally, never pushes or merges; from start to merge | the feature's own space |
| **reviewer-&lt;slug&gt;** | reviews the feature before you see it; from its first review to merge (keeps its findings for re-reviews) | the feature's own space |
| **researcher-&lt;slug&gt;** | tech spike before planning: tests external APIs, dependencies and platform/account constraints from a scratch folder, writes `research.md` for you and the architect; never touches the repo; stops after it | `researcher · <slug>` tab |
| **architect-&lt;slug&gt;** | plans the feature (until you approve), unblocks it when stuck, writes its learnings after merge; stops after each | `architect · <slug>` tab while planning or learning, else the feature's space |

The crew is per feature and started on demand, so features plan, build and review in parallel; nothing sits idle.

Agents ask you before anything outside the repo, irreversible, or security-related, and ask you themselves, in their
own tab, when a decision is yours: the researcher when a test needs a key, account or paid call, the architect about architecture and open trade-offs while planning or unblocking,
a builder about product behaviour the spec doesn't settle. Herdr shows them *blocked*; the board says who is asking.
Agents free busy ports with `scripts/freeport`, which stops only what runs in their own feature's worktree or
research folder and refuses your app's and other features' processes (`kill` still asks you).
Your answers are recorded as decisions and show up in the review summary.

## Files

- `.foundry.toml` (in your repo): settings.
- `docs/foundry/project.md` (in your repo, from `/fy:setup`): the project brief (users, first version, non-goals, stack,
  architecture); every crew job and spec interview reads it. `docs/foundry/adr/0001-stack.md`: why this stack.
- `~/.foundry/<project>/`: `board.json` (backlog and state), `crew.json`, `dispatch.log`, `learnings.md`, `foundry-feedback.md`,
  `features/<slug>/` (spec, plan (waves and a task index), tasks/T<n>.md (one contract each), jobs, runs: check logs, review, evidence, summary, your reviews and the answers).
- `~/.herdr/worktrees/<repo>/foundry-<slug>`: each feature's worktree (removed after merge).
- `docs/foundry/<slug>/` on the feature branch: its spec, plan and task files, merged with it.

## Trouble

| Symptom | Do |
|---|---|
| Dispatcher shows *blocked* / board says "needs you" | `/fy:decide`, or answer the agent's prompt in its tab. |
| Merge refused | Commit or stash your own changes in the main checkout, or switch it to the base branch; conflicts go back to the builder. |
| An agent tab is gone | `/fy:up` (reopens builders, and any agent that died mid-job gets that job again). |
| Review button says annotator missing | `/fy:setup` (installs it; needs Rust: `brew install rust`). |
| Something odd | `/fy:status`, then `~/.foundry/<project>/dispatch.log`. |
