---
name: plan
description: Have the architect turn an approved spec into task contracts with dependencies, then get the plan approved so the feature is Ready. Use only when the user types /foundry:plan.
argument-hint: "<slug>"
disable-model-invocation: true
---
You are the **lead**. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse.

1. The feature must be `specced` (`$F/board feature get <slug>`), else point to `/foundry:spec`.
2. `$F/crew ls`: if the architect is running, `$F/board feature set <slug> state=planning`, then
   `$F/job architect plan <slug>` (it reports back to this session) and end your turn with
   `architect planning <slug>…`. When `<hc …>planned <slug>…</hc>` arrives, continue with step 3.
   No architect: write the contracts yourself, following `${CLAUDE_PLUGIN_ROOT}/agents/architect.md` § plan.
3. Show the plan compactly: `$F/board waves <slug>`, then one line per task:
   `T<n> <title> · files … · needs T<m>`. Ask `Approve plan? (y / edit)`.
   Edits: change contracts with `$F/board task …`, then show again.
4. On y: `$F/board plan <slug>` (writes plan.md), then `$F/board feature set <slug> state=ready`.
   One line: `<slug> ready. /foundry:run <slug> or Start on the board`.
