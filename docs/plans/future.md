# foundry: future direction (solo → team)

Decided 2026-12-02. Build the **solo, fully local** flow first; add a **team mode on GitHub** later without
touching the core. Agents always run locally.

## Shape: one core, two swappable edges
```
TRACKER (backlog)  →  CORE (always local)                                   →  DELIVERY (review + merge)
local:  ~/.foundry     crew · dispatcher · contracts · check/verify · spaces      local:  review in Herdr, merge locally
github: Issues+Project try · learnings · effort · Herdr board                     github: PR, CI, comments, bot identity
```
Presets chosen at `/fy:setup`:

| | Solo (default) | Team |
|---|---|---|
| Backlog | local | GitHub Issues + Project board (shared) |
| Start work | `/fy:run`, board Start | move issue to Queued, or `/fy:run` |
| Review | in Herdr (diff, notes → builder) | GitHub PR, you and teammates; comments → builder |
| Merge | local merge (or **Open PR** for one feature) | humans merge on GitHub (branch protection, CODEOWNERS) |
| CI | `verify` locally | `verify` locally + GitHub CI green before ready |
| Identity | none needed | GitHub App bot for PRs/comments; Claude as commit author |

## Team mode: what it needs beyond today
1. **Tracker adapter** (local | github). Issue = feature; the issue body is the spec (fixed sections); sub-issues are
   tasks with the machine contract in a fenced block. Project Status = board columns; card moves are approvals
   (Specced→Ready) and start (Ready→Queued). Two-way sync: human moves come from GitHub, crew progress goes to
   GitHub. The spec and plan are frozen into the branch at start.
2. **Claims**: several people's runners on one repo. A runner claims an issue (assign the bot + label
   `foundry:<who>`); claims lapse when the runner disappears.
3. **Teammates as reviewers**: any write-access review counts; approve + green CI = humans may merge. Only humans merge.
4. **Identity in orgs**: one GitHub App on the org, a token per runner; decide how the key is shared (or one app
   per person). Note: GitHub Apps likely can't access Projects owned by a *personal* account; there the user's own
   `gh` login (scope `project`) moves cards, or use an org.
5. Escalations posted as issue comments; answers come back the same way. Polling only (no webhooks locally).

## Already built once, removed for now: git tag `github-delivery-v1`
The GitHub delivery was built and ran for real on a real project (a PR built, fixed from a review comment, merged,
cleaned up), then removed so the solo flow stays simple. Restore from the tag when building team mode:
GitHub App setup + tokens (`scripts/github-app`, `scripts/lib/ghapp.mjs`, `bin/gh`, `scripts/git-credential`),
PR flow in the dispatcher (draft PR, CI gate with failed-job logs, PR comments → fix round after a quiet period,
conflict sync on CONFLICTING), bot as committer, PR body (`scripts/pr-body`), `/fy:address`.
A GitHub App created with `scripts/github-app setup` keeps its key in `~/.foundry/github-app/`.

## How others do it (research, 2026-12-02)
- GitHub-native (Copilot coding agent, Codex cloud, Devin, Cursor background agents, Claude GitHub Actions, squid):
  the PR is the review surface; needs GitHub.
- Local orchestrators (Vibe Kanban, Conductor, Crystal, claude-squad) and SDLC plugins (superpowers, agent-skills,
  spec-kit, loom, BMAD): **local markdown backlog**, review inside the tool, then **merge locally or open a PR,
  chosen per task**. None uses GitHub Issues as the source of truth. foundry's solo mode follows this; team mode
  is the addition.

## Order
1. Solo: review in Herdr + local merge + "Open PR" per feature. ← now
2. Split tracker/delivery into adapters (PR code becomes the github delivery adapter).
3. GitHub Issues + Project tracker with sync.
4. Team: claims, teammate reviews, org app, issue comments.
