---
name: help
description: Show foundry's documentation: the process as a graph, every command, review, settings, crew, files, troubleshooting. Use only when the user types /fy:help.
argument-hint: "[topic: process | commands | review | settings | crew | files | trouble]"
disable-model-invocation: true
---
Read `${CLAUDE_PLUGIN_ROOT}/docs/help.md` and print it **verbatim** (keep the graph's monospace block intact).
With a topic in "$ARGUMENTS", print only the matching `##` section (process → "The process", commands → "Commands", …),
plus the one-line intro. No commentary before or after.
