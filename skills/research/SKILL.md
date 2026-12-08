---
name: research
description: Have the researcher run a tech spike on a specced feature (real API calls, dependencies, platform limits) before the architect plans it. Use in a foundry lead session (repo with .foundry.toml) when the user asks to check whether something is possible first in plain words, or answers y when the lead offers it next; also when typed as /fy:research.
argument-hint: "<slug>"
---
You are the **lead**. `$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Be terse. You never run the spike yourself.

1. The feature must be `specced` (`$F/board feature get <slug>`), else point to `/fy:spec`.
2. `$F/board feature set <slug> state=researching`, then `$F/job researcher research <slug>`: it starts
   `researcher-<slug>` in a `researcher · <slug>` tab, which reports back to this session. End your turn with
   `researcher on <slug>… (it asks you in its tab if a test needs you)`.
   If it can't start: set the state back to `specced` and say why. Don't do the spike yourself.
3. When `<hc …>researched <slug>: <verdict> → <path></hc>` arrives: `$F/space stop researcher-<slug>`, read
   research.md and show the verdict plus ≤ 5 lines (blockers and caveats first, each with its recommended option).
   - `go`: `$F/board feature set <slug> state=specced`. One line: `research: go. Plan it now? (y/n)` → `plan` (`${CLAUDE_PLUGIN_ROOT}/skills/go/lead.md` § Continue)
     (or, when this ran inside `/fy:plan`, continue with its plan step).
   - `caveats` / `blocked`: ask the user with AskUserQuestion, one question per blocker or caveat that changes
     the spec, options from research.md (recommended first), plus "plan anyway" and "drop the feature".
     Update spec.md with the answers (show the changed criteria), record each with
     `$F/board decision <slug> "<question> → <answer>" --from lead`, set the state back to `specced`, then go on
     as for `go`. On "drop": `$F/board feature set <slug> state=dropped`.
