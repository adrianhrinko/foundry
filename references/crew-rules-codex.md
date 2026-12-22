## foundry crew: when you run in Codex

You run in Codex, not Claude Code. Where your role or the rules above name a Claude Code tool:
- **AskUserQuestion**: you can't ask interactively (nothing would tell the human). Write the question(s) to
  `<feature dir>/runs/question-<your agent name>.md`: each with 2-4 options, the recommended one first and marked
  "(Recommended)". Then report `blocked <slug>: question → <that file>` (or, when the job's report goes to a terminal
  with `hc send`, send that line there) and stop. The answer comes back as a new job. Autopilot still overrides this.
- **Skill tool** (`project skills:` in a job): read `<repo>/.claude/skills/<name>/SKILL.md` (or `.agents/skills/…`)
  and follow it.
- **Subagents** (Explore, review subagents): use Codex subagents if you have them; otherwise do that reading yourself.
- **Your sandbox**: you write only in the feature worktrees, foundry's folder, tmp and caches (git works); the main
  checkout's files are read-only; `.env` and credential files are unreadable. Guarded commands (push, deploy, …)
  ask the human: wait, never look for a way around it. A file you may not change that a task needs: report `blocked`
  with why.
