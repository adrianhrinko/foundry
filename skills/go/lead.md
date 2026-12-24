# Lead reference (read when a skill points here)

`$F` = `${CLAUDE_PLUGIN_ROOT}/scripts`. Run from the repo's main checkout. Messages to the user: ≤ 3 lines,
plus a code block where these rules show one.

## Triage
- **quick**: ≤ ~100 changed lines, one area, no new data model, API, auth or dependency.
- **standard**: one feature, a few tasks, inside existing architecture.
- **full**: cross-cutting, new data model or API, security-sensitive, or a new dependency.
An external API, service or platform capability not yet used in this codebase is never quick: /fy:plan runs a
research spike on it first.
Locate code with an Explore subagent that returns paths and symbols only. Say the lane in one line; the user may override.

## Continue
A step ends by offering the next one as a y/n question, e.g. `Spec it now? (y/n)`. On `y` (yes, ok, sure…) run
that next step right here: invoke the skill `fy:<next>` with the slug as its argument. On `n`, or any other
reply, stop and treat the reply as a new request. Inside `/fy:go`, don't ask: just continue.

## Slug and title
Slug: 2-4 lowercase words, dashes (`recipe-url-import`). Title: imperative, ≤ 60 chars.

## Quick contract (one task, T1). Show exactly this and wait:
```
quick · <slug> · <title>
criteria:   <what must be true when done, 1-4 testable lines>
files:      <paths the builder may change>
acceptance: <cheap, specific commands, e.g. one test file run>
wiring:     <new exported symbols that must be used elsewhere, or ->
frozen:     <existing tests that must not change, or ->
OK? (y / edit)
```
If no test exists, the builder writes one, and acceptance runs that test file.
On y: `$F/board feature add <slug> --title "<title>" --lane quick --state ready` (skip if it exists), then
`$F/board task add <slug> T1 --title "<title>" --contract '{"criteria":[..],"files":[..],"acceptance":[..],"wiring":[..],"frozen":[..]}'`.

## Spec interview
- If the feature is an `idea`, first `$F/board feature set <slug> state=specifying` (the board shows it as being specified).
  If the interview stops without an approved spec, set it back: `state=idea`.
- Scope first: if the idea holds several capabilities that could ship and be tested separately, propose a split
  before anything else: a numbered list (slug, one line each, build order) and ask. On yes, add the others as ideas
  (`$F/board feature add` + `$F/board note`, as /fy:new does) and continue with the first.
- Before asking, read what the code and `docs/foundry/project.md` (if it exists) already answer. Keep the spec inside
  the project's scope, non-goals and stack; if the idea conflicts with them, say so in one line and ask which wins
  (a change to the project itself → update `project.md` once the user agrees).
- Use AskUserQuestion: ≤ 4 questions per round, each with 2-4 options, the recommended one first and marked
  "(Recommended)". Ask about behaviour, edge cases, non-goals and constraints, not implementation.
- Keep going round by round until nothing material is open, or the user says "enough". Never more than needed.
- Write `<feature dir>/spec.md`, ≤ ~60 lines:
  `# <title>` · Problem · Goals · Non-goals · Behaviour (numbered acceptance criteria, testable) ·
  Constraints · Assumptions (whatever the user skipped, with your default).
- Show the acceptance criteria and ask `Approve spec? (y / edit / show)`. On y: `$F/board feature set <slug> state=specced`.

## Order (when adding or speccing a feature)
Look at the open features (`$F/board show`). If this one needs another to be merged first (it uses what that one
builds), or belongs with others under one name (an epic, e.g. `households`), propose it in one line and set it on yes:
`$F/board feature set <slug> after=<a,b> epic=<name>`. Don't invent links: only what the feature really needs first.
Starting checks the order (`$F/start`); spec and plan may run ahead of it.

## Overlap check (before queueing)
Union of the feature's contract `files` vs. those of features in `queued`/`building`/`review`
(`$F/board feature get`). On overlap, show the shared paths and ask: queue anyway, or hold it in ready.
