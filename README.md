<p align="center">
  <img src="docs/assets/banner.svg" alt="foundry: a software factory on your machine" width="820">
</p>

<p align="center">
  <img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude_Code-plugin-d97757?style=for-the-badge">
  <img alt="Herdr" src="https://img.shields.io/badge/runs_in-Herdr-7c5cc4?style=for-the-badge">
  <img alt="Local first" src="https://img.shields.io/badge/100%25-local-2ea043?style=for-the-badge">
  <img alt="MIT" src="https://img.shields.io/badge/license-MIT-3b82f6?style=for-the-badge">
</p>

<p align="center"><b>You say what to build. A crew of Claude (or Codex) agents builds it, checks it, reviews it.<br>
You approve what gets built and what gets merged. Everything in between runs by itself.</b></p>

```
/fy:go "let users import a recipe from a URL"
```

<!-- 🎬 demo GIF goes here: record the board + crew tabs in Herdr (e.g. with Kap) and drop it in docs/assets/demo.gif -->

## 🔥 How it flows

```mermaid
flowchart LR
  A([💡 idea]):::you --> B[📝 spec + plan]:::you
  B --> C[🔨 builders<br/>parallel worktrees]:::crew
  C --> D{✅ checks<br/>by script}:::bot
  D -- fail --> C
  D --> E[🔍 agent review<br/>∥ full verify]:::crew
  E -- fixes --> C
  E --> F{👀 your review}:::you
  F -- comments --> C
  F --> G([🚀 merged]):::done
  classDef you fill:#ff6a3d,stroke:#ff3d7f,color:#fff
  classDef crew fill:#7c5cc4,stroke:#4a2d8f,color:#fff
  classDef bot fill:#2ea043,stroke:#1a7f37,color:#fff
  classDef done fill:#3b82f6,stroke:#1d4ed8,color:#fff
```

## ✨ Why it's different

| | |
|---|---|
| 🧪 **Nobody grades their own work** | Scripts run the checks, a separate agent reviews, your full suite runs. Then you. |
| 🤖 **No LLM in the routing** | A plain Node dispatcher moves the work. Deterministic, testable, zero tokens. |
| 📜 **Contracts, not vibes** | Each task has its files, its acceptance commands and tests it may not weaken. |
| 🧵 **Parallel, but tidy** | Every feature gets its own worktree, Herdr space and crew, started only when needed. |
| 🏠 **Local first** | No GitHub needed, no telemetry. Agents never push, never merge. |
| 🧠 **It learns** | Mistakes become rules the next plan and review use. |
| 📱 **Try it your way** | One click runs any feature's branch: simulator, real phone, browser, whatever ways your project defines. |
| 🎚️ **Your autonomy dial** | Review everything, or let small safe changes merge themselves. |
| 🔀 **Mix your models** | Any crew role can run on Codex instead of Claude, e.g. a Codex builder checked by a Claude reviewer (`[vendors]`). |

## 🚀 Get started

```sh
claude plugin marketplace add adrianhrinko/foundry
claude plugin install fy@foundry
```

Then, in Claude inside your project's Herdr space:

```
/fy:setup                 describe your idea or project: critique, stack, scaffold, config, crew
/fy:go "<small change>"   …and wait for "ready for your review"
```

Or skip the commands: tell the lead *"let's add recipe import from a URL"*, answer its questions, say **y** to each next step.

**Needs:** [Herdr](https://herdr.dev) + `hc` · Claude Code · Node ≥ 22 · git · macOS (Linux should work).
**Codex crew:** optional, [Codex CLI](https://github.com/openai/codex) logged in; then `[vendors] builder = "codex"` in `.foundry.toml` (see `/fy:help`).
**Review UI:** [herdr-annotator](https://github.com/jakub-tucek/herdr-annotator) (optional, offered by setup, needs Rust).

## 🧰 Commands

All optional in your lead session, except `merge`, `undo`, `up`, `down` and `setup`, which you type yourself.

`/fy:new` · `/fy:spec` · `/fy:plan` · `/fy:run` · `/fy:go` · `/fy:review` · `/fy:merge` · `/fy:undo` ·
`/fy:try` · `/fy:deploy` · `/fy:status` · `/fy:decide` · `/fy:config` · `/fy:up` · `/fy:down` · **`/fy:help`** (everything, with the full map)

---

<sub>Early and opinionated · MIT · ideas borrowed from superpowers, agent-skills, Matt Pocock's skills, squid, loom,
spec-kit and BMAD · design notes in <a href="docs/design.md">docs/</a></sub>
