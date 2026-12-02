# foundry

A software factory with a human in the loop for Claude Code + [Herdr](https://herdr.dev). You prepare a
backlog, a standing crew of role agents (architect, reviewer, builders) builds it in worktrees, a
no-LLM dispatcher keeps work moving and runs the checks, and you review and merge every PR.

Design: [docs/design.md](docs/design.md) · plans: [v0](docs/plans/v0.md), [v1](docs/plans/v1.md) ·
findings: [docs/spikes.md](docs/spikes.md). Status: v1 built; first real-project run pending.

## Install (local)
```
claude plugin marketplace add ~/Code/foundry
claude plugin install foundry@foundry-local
```
Requires `hc` + `herdr-app`, `git`, `gh` (logged in), Node ≥ 22.

## Use
```
/foundry:setup                 once per repo: .foundry.toml (any stack), board panel, crew
/foundry:up · /foundry:down    start / stop crew + dispatcher
/foundry:board                 kanban tab in Herdr

/foundry:new [--quick] <idea>  backlog; quick = one-task contract → Ready
/foundry:spec <slug>           interview → spec.md → you approve
/foundry:plan <slug>           architect → task contracts with dependencies → you approve → Ready
/foundry:run <slug>            queue it; the dispatcher hands it to a free builder
/foundry:go <change>           all of the above in one go

/foundry:status                board, crew, dispatcher
/foundry:decide                answer what was escalated to you
/foundry:address <pr>          your PR comments → fix round
/foundry:try [slug|main]       run the app yourself in an "app · <slug>" tab
```
Agents never run the app, servers or emulators. Checks (`[checks]` in `.foundry.toml`, build included) run as scripts.
No hooks, no telemetry, network only via git/gh. Crew agents run in `auto` permission mode plus explicit ask rules
(`settings/crew.json`) for anything outside the repo, irreversible, or security-sensitive.

## Develop
```
node --test scripts/test/*.test.mjs   # unit + script tests
scripts/test/dispatch-e2e.sh          # dispatcher with fake agents in real hc terminals
```
