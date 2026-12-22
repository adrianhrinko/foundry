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

## Multi-vendor spikes: Codex as a crew agent (2026-12-22, Codex CLI 0.179.0, hc via Herdr)

Run in a throwaway repo + worktree under `$HOME` (not `/tmp`: Codex's `workspace-write` makes `/tmp` and `$TMPDIR`
writable by default, which hides boundary failures), with a crew-only `CODEX_HOME` (its own `config.toml` and
`rules/`, the user's `auth.json` symlinked in).

| # | Question | Result | Consequence |
|---|---|---|---|
| a | Role prompt per launch | ✅ `-c developer_instructions="…"` adds to Codex's own prompt and survives `/clear`. `-c model_instructions_file=<f>` works too but **replaces** Codex's base prompt | Use `developer_instructions` (≈ `--append-system-prompt-file`): role file + `crew-rules.md` |
| b | Sandbox boundaries (`workspace-write` + `--add-dir <foundry home>`, tmp excluded) | ✅ writes in the worktree and foundry home; ❌ writes to the main checkout, other folders and `/tmp`; no network (`curl` can't resolve) | Worktree + foundry home as the writable roots; main checkout stays read-only, as with Claude |
| b' | …but `git commit` in a worktree | ❌ `index.lock: Operation not permitted`: it writes into the main repo's `.git/worktrees/<wt>`, and Codex keeps every `.git` read-only, even one added with `--add-dir` | Needs the execpolicy `allow` rule in c |
| c | Command rules (`<CODEX_HOME>/rules/default.rules`, Starlark `prefix_rule`) | ✅ `allow` on `git add`/`git commit` runs them past the sandbox (commit landed); `forbidden` on `git push` refused it before it ran, showing foundry's justification; `prompt` on `rm -rf` asked the human. Check offline: `codex execpolicy check -r <file> -- <cmd>` | crew.json's Bash `allow` and `ask` lists → `allow`, `prompt` and `forbidden` prefix rules, rendered per project like `crew-settings.json` |
| c' | …but under a permission profile (d) | ❌ `allow` doesn't take a command out of the sandbox (git still failed); `prompt` still asks (hc `blocked`). ✅ an explicit `"<repo>/.git" = "write"` in the profile makes worktree commits work | Profile + `<repo>/.git` writable; the rules file holds only `prompt` rules (found in the live run below) |
| c'' | Project-level `.codex/rules` in the worktree | ❌ not loaded (untrusted project; `-c projects."<path>"…` can't take a path containing a dot) | Rules and trust go in the crew `CODEX_HOME`, not in the repo |
| d | Read denial for secrets | ✅ `default_permissions = "crew"`, `[permissions.crew.filesystem]` with `"/" = "read"`, `":workspace_roots" = "write"`, `"<abs>/**/.env*" = "none"`: `.env` files are blocked, other files readable. Paths must be absolute, `~/…` or `:special`; without `"/" = "read"` Codex can't even start its own helper | crew.json's `Read(**/.env*)`-style rules → `none` globs under the repo and worktrees folder |
| d' | Edit guards on given files (`Edit(**/firestore.rules)`, `.github/workflows`) | ⚠️ not mapped: filesystem access is read/write/none per path, with no "ask before write" | Either `read` for those paths (the builder can't change them at all) or a PreToolUse hook (Codex has hooks; not tested) |
| e | Launch under hc | ✅ `hc run --bg … env CODEX_HOME=<crew> codex --no-daemon -a on-request "<boot>"` boots with no trust dialog (folder pre-trusted in the crew config) | Launch argv per vendor in `agentArgv()` |
| e' | Codex background daemon | ⚠️ without `--no-daemon`, a new `CODEX_HOME` installs and starts its own app-server daemon, and a feature flag that differs from the running daemon's makes the TUI stop on a "restart daemon?" prompt | Crew Codex always runs with `--no-daemon` |
| f | `hc send` + `hc events` | ✅ the job arrives as `<hc from=…>…</hc>`, as with Claude; status `idle → working → done` (Codex ends a turn on `done`, Claude on `idle`); a `prompt` rule gives `blocked` (`kind: permission`) | The dispatcher already treats `done` like `idle` (`rules.mjs`), so nothing changes |
| g | Clearing context | ✅ the same keys as Claude (`esc ctrl+u / c l e a r enter`) cleared it (a codeword was forgotten); the role prompt stayed | `crew clear` works for both vendors as is |
| h | Ask the human (≈ AskUserQuestion) | ❌ `--enable default_mode_request_user_input` (a dev feature) shows the question in the TUI, but the turn ends `done` without waiting: no `blocked`, so nothing alerts the user | Codex crew asks through the board instead (report `blocked` with the question → needs-you → `/fy:decide`), or only Claude gets roles that ask |
| i | Token usage | ✅ `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl`: `session_meta.payload.cwd`, then `token_count` events with `total_token_usage` (input, cached input, output, reasoning) | A second reader in `usage.mjs`; crew sessions are easy to find because the crew has its own `CODEX_HOME` |
| j | Codex as lead (phase 2) | ✅ seen, not tested: the user's Codex already has `fy@foundry` installed from the `.claude-plugin` marketplace, and its skills load | The lead could later run in Codex without a second plugin package; `${CLAUDE_PLUGIN_ROOT}` in skills not yet checked |
| k | Live run: real dispatcher, `[vendors] builder = "codex"`, `reviewer = "codex"`, one quick feature | ✅ builder committed (author Codex) and reported `done` via `board report`; check pass; verify pass; the reviewer reported `0 blockers`; ready for review in 32 s; the summary counted both agents' tokens. `hc send` works from inside the sandbox | Phase 1 shipped as `[vendors]` (help.md) |

Verdict: a Codex builder or reviewer can be held to about the same guardrails as Claude: no push, no deploy,
no main checkout, no secrets, and approval prompts that show as `blocked`. Two gaps remain: "ask before editing
file X" (d': Codex globs only take `none`, so it isn't mirrored; `[merge] review_paths` covers it) and asking the
human (h: a `blocked` report with a question file instead).

## Vendor failover spike: what a quota limit looks like (2026-12-22, Claude Code 2.1.330, Codex CLI 0.179.0)

No limit can be hit on demand, so this reads real limits from the user's own logs (Claude: 17 hits in crew and lead
sessions, 2026-12-05..21) and the Codex binary/rollouts (no real Codex hit yet).

| # | Question | Result | Consequence |
|---|---|---|---|
| a | Claude: session log on a limit | ✅ transcript entry `isApiErrorMessage: true`, `error: "rate_limit"`, `apiErrorStatus: 429`, model `<synthetic>`, text `You've hit your 5-hour limit · resets 12:20am (Europe/Warsaw) · out of usage credits` (also `weekly limit · resets 10pm (…)`) | Detection reads the agent's own transcript (`transcriptDir(cwd)`), only entries from the last minutes |
| b | Claude: the Herdr state | ✅ `error` within 0.3 s of the entry (mealflow dispatch.log 2026-12-21 14:33:23: `builder-supabase-offline-queue error`); hc's own notice repeats the text (`hit an error: You've hit your 5-hour limit …`) | The `error` event triggers detection, no screen scraping |
| c | Claude: today's behaviour | ❌ the error-state restart 13 min later hit the same limit again (second entry 14:46:38); the work waited until the user came back | What failover fixes |
| d | Claude: reset time | ✅ always given as a wall-clock time + IANA zone, no date for times within a day; parsed to the next such moment. The 2026-12-21 weekly limit "resets 10pm (Europe/Warsaw)" = 21:00Z; the session resumed at 21:01Z | `until` from the message; a test call only when it's missing |
| e | Claude: other errors | ✅ different text: `server_error` (sleep), `authentication_failed` ("Login expired"); no plain 429 seen. Only "hit your … limit" (or "credit balance is too low") counts | Transient errors keep the existing restart |
| f | Codex: session log | ⚠️ every `token_count` event carries `rate_limits` (`primary`/`secondary` `used_percent`, `window_minutes`, `resets_at` epoch s, `rate_limit_reached_type`, `credits`). Error codes in the binary: `usage_limit_reached`, `quota_exceeded`, `workspace_*_credits_depleted`; TUI text contains ". Try again at " | Detection: `rate_limit_reached_type` set or a window at 100 %, or an error event mentioning the limit; `until` from `resets_at`. Not seen live: unverified until a real Codex limit |
| g | Codex: the Herdr state on a limit | ❓ unknown (no hit) | If it ends `done` rather than `error`, detection doesn't run; the stall watchdog stays the backstop |
| h | Test call while out | ❓ not testable now | Probe counts as back only on exit 0 + "ok" + no limit text |

Verdict: go. Claude detection is solid (log + `error` state, reset time parseable). Codex detection is built on the
log fields, with (f) and (g) to confirm on the first real Codex limit.
