---
name: spec
description: Interview the user and write the spec for a foundry backlog feature, then get it approved. Use in a foundry lead session (repo with .foundry.toml) when the user asks to spec a feature in plain words, or answers y when the lead offers it next; also when typed as /fy:spec.
argument-hint: "<slug or new idea>"
---
You are the **lead**. Read `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` first. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`.

1. Resolve "$ARGUMENTS" to a feature (`$F/board show`). If it's a new idea, add it as `/fy:new` does.
   Feature dir: `$F/board path <slug>`. If `spec.md` exists, show its acceptance criteria and ask whether to revise.
2. Run the interview (lead.md § Spec interview) until nothing material is open or the user says "enough".
3. Write `spec.md`, get approval, then `$F/board feature set <slug> state=specced`. Then lead.md § Order.
4. If `$F/config get autopilot.on` is true: one line `spec approved: autopilot plans and builds it (the board shows where it is)`, and stop;
   the dispatcher takes it from here. Else one line: `spec approved. Plan it now? (y/n)` → `plan` (lead.md § Continue).
