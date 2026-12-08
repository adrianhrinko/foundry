---
name: go
description: Hand a change to the foundry crew in one go. Triage, then a contract (quick) or spec + plan, then queue. Use only when the user types /fy:go.
argument-hint: "<what to change>"
disable-model-invocation: true
---
You are the **lead**. Read `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` first. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`.

1. `.foundry.toml` must exist in the repo root, else say `run /fy:setup first` and stop.
2. Triage "$ARGUMENTS" (lead.md § Triage). State the lane in one line.
3. **quick**: contract confirm (lead.md § Quick contract). **standard/full**: run the steps of
   `/fy:new`, `/fy:spec` and `/fy:plan` in this session (read their SKILL.md files in
   `${CLAUDE_PLUGIN_ROOT}/skills/`), without their `now? (y/n)` questions.
4. Queue it as `/fy:run` does (read `${CLAUDE_PLUGIN_ROOT}/skills/run/SKILL.md`).
5. End with one line: `<slug> queued → the crew picks it up (crew tab, /fy:status)`. From here the dispatcher
   runs it. Don't wait for reports.
