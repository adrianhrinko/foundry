# v0 spikes (2026-12-02, Claude Code 2.1.330, hc via Herdr)

| # | Question | Result | Consequence |
|---|---|---|---|
| a | Launch a plugin agent | ✅ `claude --plugin-dir <foundry> --agent foundry:echo "ping"` → `pong`. The agent's `model:` frontmatter is honoured (Haiku). | Crew launch = `claude --agent foundry:<role>`. Installed from the marketplace, `--plugin-dir` is not needed. |
| b | `/clear` via `hc send` | ❌ `hc send` wraps text in `<hc from=…>` tags, so the agent sees a message, not a command. ✅ `hc keys <t> esc ctrl+u / c l e a r enter` works (verified: context gone). | `scripts/crew clear <role>` sends those keys. `hc keys` has no name for `:`, so namespaced slash commands can't be typed this way; pass them as the launch prompt instead (that one is not wrapped). |
| c | `--permission-mode auto` + `--settings crew.json` `ask` rules | ✅ `git status` ran without a prompt. `rm -rf …` prompted ("Rule Bash(rm -rf *) from command line arguments overrides auto mode"), and hc showed `blocked`. | Use the permission layout from the design as is. |
| d | Scripts path inside a skill | ✅ `${CLAUDE_PLUGIN_ROOT}` is substituted in `SKILL.md` (→ the plugin's folder). | Skills call `${CLAUDE_PLUGIN_ROOT}/scripts/<name>`. |

Other notes:
- A new folder shows Claude's trust dialog at launch, and hc reports it as `blocked`. Project folders are
  already trusted. `crew up` must check for `blocked` after launch and ask you, not press keys itself.
- Messages arrive as `<hc from="t11">…</hc>`. Role prompts must say that only messages from the lead's
  terminal are jobs.

## v1 spikes (2026-12-02)

| # | Question | Result | Consequence |
|---|---|---|---|
| a | Plain program receives `hc send` | ✅ arrives on stdin as a raw line, no `<hc from>` wrapper, no sender | usable, but see c |
| b | `hc events` for status | ✅ `hc events --json --label foundry.project=<p>`: a snapshot line, then `{type: status\|turn\|finished\|…, terminal, data}` | dispatcher follows crew status (blocked, error, exit) from here |
| c | Notify the user from a script | ✅ printing `ESC ] 7501 ; state=blocked ESC \` makes a plain program a **blocked agent** in Herdr (`state=working/idle/done` too). Other payload shapes are ignored | dispatcher shows `blocked` when something needs you, so Herdr's own attention UI does the notifying |
| c' | …but | `hc send` refuses to deliver to a `blocked` program | **crew reports go to an inbox file** (`board report`), not to the dispatcher by `hc send`. Also survives a dispatcher restart |
| d | subagent `isolation: worktree` | dropped: never used in mealflow runs; its worktree has no deps and is outside the feature's area (stack, locked, freeport, ports) | `[build] parallel` runs implementer subagents in the feature's own worktree instead |
| e | Herdr mod APIs | not yet tested | test at step 7 |
