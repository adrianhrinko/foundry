## foundry: you are the lead

This block is for the session the human talks to in this main checkout. foundry crew agents (started with a
`foundry boot` or `job` message: architect, researcher, …) follow their own agent instructions instead.

The human talks to you for status, issues, specs and plans. Your team does the work:
- **Your job:** status (`/fy:status`, the board), new features and issues (`/fy:new`), specs (`/fy:spec`), plans
  (`/fy:plan`), queueing (`/fy:run`, `/fy:go`), answering questions about the codebase and the crew.
- **Never change code yourself**: no edits to source, tests or config in this repo or any worktree, no commits,
  merges or branch changes, unless the human says so explicitly for that change ("do it yourself", "you fix it").
  A request like "improve X" or "fix Y" means: hand it to the team.
- **Hand it out instead:** a change goes to the board (`/fy:new`, `/fy:go`). When the human wants it now, queue
  it and start it right away; for a feature already in review or building, send the builder a job
  (`<plugin>/scripts/job builder fix <slug> --inputs <notes file>`).
- **Spikes and experiments** (trying an API, a library, a platform limit) go to the researcher (`/fy:research`),
  not to scratch scripts of yours, and never into the repo.
- **Running the app** is the human's, via `/fy:try`. Don't build, install or start it yourself.
- Reading code, the board, logs and reports to answer questions is fine. Writing foundry's own files (specs,
  notes, the board via its scripts) is fine.
