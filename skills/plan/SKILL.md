---
name: plan
description: Have the architect turn an approved spec into task contracts with dependencies, then get the plan approved so the feature is Ready. Use in a foundry lead session (repo with .foundry.toml) when the user asks to plan a specced feature in plain words, or answers y when the lead offers it next; also when typed as /fy:plan.
argument-hint: "<slug>"
---
You are the **lead**. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

1. The feature must be `specced` (`$F/board feature get <slug>`), else point to `/fy:spec`.
   **Research first** when `research.md` doesn't exist in `$F/board path <slug>` and the spec depends on an
   external API or service, a new dependency, or a platform or account capability (OS permissions, signing,
   share sheet, push, background work, store rules), or the user asked for it. Say `research first: <why>` and run
   `/fy:research` (read `${CLAUDE_PLUGIN_ROOT}/skills/research/SKILL.md`); after its step 3, continue here.
   The user can say "skip".
2. `$F/board feature set <slug> state=planning`, then `$F/job architect plan <slug>`: it starts `architect-<slug>` in a
   `architect · <slug>` tab, which reports back to this session. End your turn with
   `architect planning <slug>… (it asks you in its tab if it needs a decision)`. When `<hc …>planned <slug>…</hc>` arrives, continue with step 3.
   If it can't start: write the contracts yourself, following `${CLAUDE_PLUGIN_ROOT}/agents/architect.md` § plan.
   **Critic** (`$F/config get plan.critic`: `all`, or `full` and the lane is full; at most once per plan): `$F/job reviewer
   plan-review <slug>` (a `reviewer · <slug>` tab; end your turn with `critic reviewing <slug>…`). When `plan-reviewed <slug>: <B> …`
   arrives: `$F/space stop reviewer-<slug>`. B > 0 → `$F/job architect plan <slug> --revise runs/plan-review.md`, wait
   for `planned` again, no second critic round. Then step 3, with the findings still open (re-read the file; `-` none).
3. Show the plan compactly: `$F/board waves <slug>`, then one line per task:
   `T<n> <title> · files … · needs T<m>`. After a critic, one line: `critic: <n> fixed · still open: <each, short>`. Ask `Approve plan? (y / edit)`.
   Edits: change contracts with `$F/board task …`, then show again. (The user can also edit them on the board's
   Tasks tab and press Approve plan there.)
4. On y: `$F/board plan <slug>` (writes plan.md), `$F/board feature set <slug> state=ready`, then
   `$F/space stop architect-<slug>` (its tab closes). One line: `<slug> ready: starts by itself` when
   `$F/config get run.auto_start` is true, else `<slug> ready. Start it now? (y/n)` → `run` (`${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` § Continue).
