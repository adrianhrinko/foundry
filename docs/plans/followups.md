# foundry: follow-ups

Written 2026-12-02, after the first real run on a project: PR #1 built, fixed from a review comment, merged and
cleaned up on its own. Real-run testing (standard lane, escalation, sync) is tracked separately; the user runs it.

## Robustness (do first)

### 1. CI status before "ready for review" ✅ done 2026-12-02
The dispatcher ignores GitHub Actions, so a PR can be marked ready while CI is red.
- After `ship`, poll the PR's check runs (the app has `checks:read`, `actions:read`).
- CI red → fix round with the failing job's log (`gh run view --log-failed`) as input. Counts against `max_fix_rounds`.
- Mark ready (`gh pr ready`) only once CI is green, or when the repo has no CI.
- Check: rules tests for pending/green/red CI; the e2e test with a fake CI state.

### 2. Conflicts from merges outside foundry ✅ done 2026-12-02
Sync only runs when a foundry feature merges. A hand-merged PR can leave open feature PRs conflicting.
- Poll `mergeable` / `mergeStateStatus` for open feature PRs. On CONFLICTING or BEHIND, set `needs_sync`
  (the existing sync job then merges base, re-runs acceptance, pushes).
- Check: rules test, plus a manual run against a test repo.

### 3. Agent crash recovery ✅ done 2026-12-02
If a builder, the architect or the reviewer exits mid-job, the dispatcher only shows ⚠.
- On `agent <x> exited` while that agent has a job in flight: restart it (builder: `space open`; shared: `crew up --only`)
  and resend the last job file. Once per job; a second failure → `needs-you`.
- Record the last job per agent (`inflight` already knows the kind; also store the job file path).
- Check: e2e test that kills a fake builder mid-job.

### 4. Cost and time per feature ✅ done 2026-12-02
- Per job: start/end time, plus tokens when available (Claude Code session usage). Sum per feature on the board.
- Show them on the board card/detail and in the PR body (`pr-body`).

## Quality loop

### 5. Learnings ✅ done 2026-12-02
- After a merge: distil that feature's fix rounds, review blockers, disputes and agent decisions into
  `~/.foundry/<project>/learnings.md` (What · Why · Prevention). Kept outside git so lessons don't need PRs.
- The architect reads it before planning (already in its prompt); the reviewer checks against it.
- `/fy:learn` to run it by hand.

### 6. Bot as committer ✅ done 2026-12-02
Commits are authored by Claude, but the committer is still the user's git identity. Optionally set the
committer to the app bot (`<id>+<slug>[bot]@users.noreply.github.com`) via `GIT_COMMITTER_*` in `crewEnv()`.

## Convenience

### 7. GitHub issues → backlog
An issue with the label `foundry` becomes a backlog idea (title, body, link). The issue closes with the PR (`Closes #n`).

### 8. Board
- A "Needs you" strip at the top (needs-you features, blocked agents).
- Filters, plus a project switcher when several repos use foundry.
- An optional read-only browser view of `board.json`.

### 9. A second project
`/fy:setup` in a second project that uses the same emulator ports, with the same `[lock] name` (e.g. `"firebase-emulators"`).

### 10. Housekeeping
- README and design doc: GitHub App, comment flow, feature spaces, verify, try.
- `docs/v1-retro.md` from the real runs.
- LICENSE (MIT, as `plugin.json` says).
- Delete the demo data (`~/.foundry/foundry-demo`, `~/.foundry/foundry`).
- Optional: a private GitHub remote for foundry itself.
