---
name: run
description: Queue Ready foundry features for the crew (dependency and overlap checks first); the dispatcher takes it from there. Use in a foundry lead session (repo with .foundry.toml) when the user asks to start a ready feature in plain words, or answers y when the lead offers it next; also when typed as /fy:run.
argument-hint: "<slug> [slug…] [--auto-merge | --review]"
---
You are the **lead**. Read `${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` § Overlap check. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`.

For each slug in "$ARGUMENTS" (none given: list the `ready` features from `$F/board show` and ask which):
1. The feature must be `ready` with ≥ 1 task. Otherwise say what's missing (`/fy:spec`, `/fy:plan`).
2. `$F/start <slug>`. It checks the order and overlaps, and queues it:
   - fails with `can't start yet: it comes after X (state)`: don't work around it. Say X has to come first and offer
     the next step for X (`board next` shows it): `X first: <its step> now? (y/n)`. Only if the user insists on
     dropping the order: `$F/board feature set <slug> after=<the rest>`, then try again.
   - exit 3 (it builds on a feature still in review, or overlaps one in progress): show its line and ask; on yes
     `$F/start <slug> --force` (a feature in review: the new one branches from it and is merged after it).
3. With `--auto-merge`: `$F/board feature set <slug> auto_merge=yes`; with `--review`: `auto_merge=no` (overrides the
   project's `[merge] auto` for this feature).
4. `$F/crew ls`: if the dispatcher is down, run `$F/crew up` and show its output.
5. One line per slug: `<slug> queued (position <n>)`. Don't wait for reports: the dispatcher runs it, and
   the user sees progress in the crew tab, `/fy:status`, and the board.
