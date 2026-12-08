---
name: help
description: Show foundry's documentation: the process as a graph, every command, review, settings, crew, files, troubleshooting. Use in a foundry lead session (repo with .foundry.toml) when the user wants to how foundry works; also when typed as /fy:help.
argument-hint: "[topic: process | commands | review | settings | crew | files | trouble]"
---
Read `${CLAUDE_PLUGIN_ROOT}/docs/help.md` and print it **verbatim** (keep the graph's monospace block intact).
With a topic in "$ARGUMENTS", print only the matching `##` section (process → "The process", commands → "Commands", …),
plus the one-line intro. No commentary before or after.
