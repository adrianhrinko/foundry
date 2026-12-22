# Vendor failover: keep the crew going when one vendor runs out of credits

Spec, 2026-12-22. Status: approved and built (spike: docs/spikes.md, "Vendor failover spike"). Builds on `[vendors]` (2360b7d).

## Problem
A crew role runs on one vendor (`[vendors] <role>`, default Claude). When that vendor's quota runs out (Claude's
5-hour or weekly limit, Codex's usage limit, or an API key's credit balance), the agent stops mid-job. Today that
ends in Herdr's `error` state (restart once, then needs-you) or an idle agent that only the stall watchdog notices,
after 45 minutes. Either way the work waits until the user shows up.

## Goal
With failover turned on, a role whose vendor runs out moves to the other vendor and carries on with the same job.
When the original vendor has credits again, the crew goes back to the configured vendors at the next job boundary.
The user doesn't have to do anything and can see what happened on the board.

## Decisions (defaults taken, change before approval if needed)
1. **Opt-in, off by default.** `[vendors] failover = true` turns it on. It doesn't change how the crew normally works.
2. **Works in both directions.** There are two vendors, so the fallback is always the other one: Claude out → Codex,
   Codex out → Claude.
3. **Exhaustion state is machine-wide** (`~/.foundry/vendors.json`). One subscription covers every project, so when
   one project's dispatcher sees the limit, the others stop starting new agents on that vendor.
4. **Switch back at job boundaries, never mid-job.** An agent that is working on the fallback finishes its job there.
5. **Fallback model.** On the fallback, an agent uses `[models] claude` / `[models] codex` if set, otherwise that
   CLI's default model. Role models (`[models] builder = "opus"`) belong to the configured vendor and aren't sent.
6. **Both vendors out.** Pause: no new agents start, autopilot holds, and one needs-you line says
   "Claude and Codex both out of credits; Claude back at 15:00". Work resumes by itself when either vendor comes back.
7. **The lead is not covered.** It's the user's own Claude session.

## Behaviour

### Detection
Only exhausted quota triggers failover. A transient 429, overload (529) or network error does not: those keep
today's error-state restart.

The signals come from spike S1 (below). Preferred sources, in order:
1. The agent's session log: the Claude transcript JSONL, or the Codex rollout JSONL (`usage.mjs` already reads these).
2. The agent's screen text through `hc`, used only if the logs don't show the limit.

A detection result has the shape `{vendor, kind: 'subscription'|'credits', until?: ISO}`. `until` is filled when
the message includes a reset time.

When the dispatcher should check:
- on `agent <x> error`, and
- when an agent with a job in flight goes `idle`/`done` without a report, checked quickly (≤ 1 min), not after
  `stall_minutes`.

### Marking a vendor exhausted
The dispatcher writes `~/.foundry/vendors.json` atomically:
`{"claude": {"out_since": "...", "until": "15:00" | null, "kind": "subscription", "seen_by": "<project>/<agent>"}}`.
It also logs a line and sends a notification if `[notify]` is set.

### Failover
- `vendorOf(cfg, role)` returns the other vendor when failover is on and the configured vendor is marked out. This
  is the only routing change: every new agent (builder start, restart, `crew up`) goes through it.
- The stuck agent is stopped and restarted fresh on the fallback with its last job file, through the existing
  `restart` action. The job gets one prepended line: "Continuing after <vendor> ran out of credits: check `git
  status` / `git log` in the worktree and the contract progress before you continue."
- This restart doesn't use up the crash-restart guard (separate key). If the fallback also fails on the same job,
  that's needs-you as today.
- Other agents on the out vendor that are still mid-turn get the same treatment when their own limit shows (they
  hit the same quota).
- Prerequisites are checked at `crew up` when failover is on: Codex login exists (`codexHome` check), `claude`
  is on PATH. If one is missing, crew up shows a warning and failover is unavailable. Nothing fails silently later.

### Switching back
- A vendor counts as available again at `until` + 1 min. Without `until`, the dispatcher runs a minimal test call
  every 15 min (`claude -p` with the smallest model / `codex exec`, one-word reply). Only one project probes: the
  one that holds a lock on `vendors.json`.
- When it's available again: the entry is removed from `vendors.json` and a log line is written. Then:
  - new agents start on the configured vendor;
  - an agent on the fallback with **no job in flight** (idle standing architect/reviewer, or a builder waiting in
    review) is restarted on the configured vendor;
  - an agent on the fallback **with a job in flight** keeps going and is switched once it reports.

### Visibility
- Board header strip: "Claude out until 15:00 · 3 agents on Codex". It's gone when the vendor is back.
- Each card shows its agent's current vendor when it differs from the configured one.
- Activity log: failover, restore and the per-agent switch lines.
- Per-job usage records which vendor ran it (`usage.mjs` already reads both logs).

## Config
```toml
[vendors]
builder  = "claude"      # configured vendors, as today
reviewer = "codex"
failover = true          # new, default false

[models]
builder = "opus"         # used on the configured vendor
codex   = "gpt-5.5"      # new, optional: model for any role running on Codex as the fallback
claude  = "sonnet"       # new, optional: model for any role running on Claude as the fallback
```
`config preset hands-off` turns `failover` on. careful/balanced leave it off.

## Spike S1 (first, before building)
Capture what each CLI does when the limit hits, for both a subscription limit and API-key credits where possible:
- the Herdr/hc state the agent ends in (`error`, `idle`, `done`, `blocked`);
- the exact screen text, and the session-log entry (type, fields, message);
- whether a reset time is given, and in which format/time zone;
- what a test call returns while the limit is active and after reset;
- what a 429/overload looks like, so it isn't mistaken for a quota limit.
The results go in `docs/spikes.md`. If neither the logs nor the screen show the limit reliably, stop and rethink.

## Checks
- `rules` tests: exhausted → restart on the fallback with the same job; transient error → today's restart, no
  failover; both out → pause + needs-you; restore → idle agents switched, busy agents switched after their report;
  failover restart doesn't use up the crash guard.
- `vendors` tests: `vendorOf` with/without failover and state; the fallback model choice; `vendors.json` read/write
  shared by two projects.
- Detection tests: fixtures of real log lines / screen text from S1 (limit, 429, overload, normal error).
- e2e (`FOUNDRY_CREW_CMD` fake agents): a builder emits the limit mid-job → finishes on the other vendor → restore →
  the next job runs on the configured vendor.
- Manual: one real run where the Claude builder fails over to Codex (limit simulated by marking `vendors.json`, since a
  real limit can't be hit on demand) and comes back.

## Handoff (added 2026-12-22, after approval)
The restarted agent first reads `runs/handoff-<agent>.md`, written by the dispatcher from the stuck agent's own
session log (`lib/handoff.mjs`, no LLM): the current job only, the agent's messages, commands with exit status and
output (newest 10 in full), files read/edited, its last todo list, where it stopped, and the worktree's `git status` +
last commits (builders often write files through the shell, which tool tracking misses). Capped by
`[vendors] handoff_kb` (default 100 ≈ 25k tokens; 0 = off). No handoff when the agent stopped before doing anything.
Rejected: a real conversation transfer. Each CLI resumes only its own sessions, and reasoning is encrypted. Codex's
app server has an internal Claude Code session importer (the one Codex Desktop uses), but it has no CLI and only goes
from Claude to Codex.

## Out of scope
- Carrying the conversation across vendors (impossible; the job, worktree and commits are the handover).
- More than two vendors, cost- or speed-based routing, and buying or topping up credits.
- The lead session.
