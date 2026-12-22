// Vendor failover handoff ([vendors] handoff_kb): what an agent did on its current job, from its own session log, as
// a markdown file the agent on the other vendor reads first. No LLM: the stuck agent is out of credits.
// The conversation itself can't move (each CLI resumes only its own sessions; reasoning is encrypted), so this keeps
// what can: the job, the agent's own messages, commands with exit status and output, files read and edited, its
// todo list, and where it stopped. Newest steps are kept in full; older ones lose their output, then drop out.
//   Claude: transcript JSONL (assistant text / tool_use, user tool_result)
//   Codex:  rollout JSONL event_msg item_completed (UserMessage, AgentMessage, CommandExecution, FileChange, McpToolCall)
import fs from 'node:fs';
import path from 'node:path';
import { foundryHome, git } from './common.mjs';
import { transcriptDir } from './usage.mjs';

const JOB = /\bjob (\/\S+\.md)/;
const cut = (s, n) => { s = String(s ?? '').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const output = (s, n = 600) => { // first and last lines of a tool's output
  s = String(s ?? '').trim();
  if (s.length <= n) return s;
  return `${s.slice(0, n / 2)}\n…\n${s.slice(-n / 2)}`;
};
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// The agent's own session: the newest log in its folder that mentions its name (its boot or job message).
function sessionFile(vendor, { cwd, project, agent }) {
  const pick = (files) => files.map((f) => ({ f, m: fs.statSync(f).mtimeMs })).sort((a, b) => b.m - a.m)
    .find(({ f }) => fs.readFileSync(f, 'utf8').includes(agent))?.f || null;
  try {
    if (vendor === 'claude') {
      const dir = transcriptDir(cwd);
      return pick(fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n)));
    }
    const dir = path.join(foundryHome(), project, 'codex-home', 'sessions');
    return pick(fs.readdirSync(dir, { recursive: true }).filter((n) => /rollout-.*\.jsonl$/.test(n)).map((n) => path.join(dir, n))
      .filter((f) => lines(f).find((e) => e.type === 'session_meta')?.payload?.cwd === cwd));
  } catch { return null; }
}

// Steps: {who: 'job'|'agent'|'tool', text, out?, file?, edit?}; todos: the last todo list.
function claudeSteps(entries) {
  const steps = [], byId = new Map();
  let todos = null;
  for (const e of entries) {
    if (e.isSidechain || e.isMeta || !['user', 'assistant'].includes(e.type)) continue;
    const content = typeof e.message?.content === 'string' ? [{ type: 'text', text: e.message.content }] : e.message?.content || [];
    for (const c of content) {
      if (e.type === 'user' && c.type === 'text') steps.push({ who: 'job', text: c.text });
      else if (e.type === 'assistant' && c.type === 'text' && c.text.trim()) steps.push({ who: e.isApiErrorMessage ? 'stop' : 'agent', text: c.text });
      else if (c.type === 'tool_use') {
        const i = c.input || {};
        if (c.name === 'TodoWrite') { todos = (i.todos || []).map((t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`).join('\n'); continue; }
        const file = i.file_path || i.notebook_path || null;
        const text = c.name === 'Bash' ? `$ ${i.command}` : file ? `${c.name} ${file}` : `${c.name} ${cut(JSON.stringify(i), 200)}`;
        const s = { who: 'tool', text, file, edit: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(c.name) };
        byId.set(c.id, s); steps.push(s);
      } else if (c.type === 'tool_result' && byId.has(c.tool_use_id)) {
        const s = byId.get(c.tool_use_id);
        const out = Array.isArray(c.content) ? c.content.map((x) => x.text || '').join('\n') : c.content;
        if (!['Read'].includes(s.text.split(' ')[0])) s.out = `${c.is_error ? '[error] ' : ''}${out}`;
      }
    }
  }
  return { steps, todos };
}

function codexSteps(entries) {
  const steps = [];
  for (const e of entries) {
    const it = e.type === 'event_msg' && e.payload?.type === 'item_completed' && e.payload.item;
    if (!it) continue;
    const text = (it.content || []).map((c) => c.text || '').join('\n');
    if (it.type === 'UserMessage') steps.push({ who: 'job', text });
    else if (it.type === 'AgentMessage' && text.trim()) steps.push({ who: 'agent', text });
    else if (it.type === 'CommandExecution') {
      const cmd = it.parsed_cmd?.map((p) => p.cmd).join(' && ') || (it.command || []).at(-1);
      steps.push({ who: 'tool', text: `$ ${cmd}`, out: `${it.exit_code ? `[exit ${it.exit_code}] ` : ''}${it.aggregated_output || ''}` });
    } else if (it.type === 'FileChange') {
      const files = Array.isArray(it.changes) ? it.changes.map((c) => c.path) : Object.keys(it.changes || {});
      for (const file of files) steps.push({ who: 'tool', text: `edit ${file}`, file, edit: true });
    } else if (it.type === 'McpToolCall') steps.push({ who: 'tool', text: `${it.server}.${it.tool} ${cut(JSON.stringify(it.arguments), 200)}` });
  }
  return { steps, todos: null };
}

// The worktree as it is now: edits made any way (an agent may write files through the shell) and its commits.
function worktree(cwd) {
  try {
    const status = git(['status', '--short'], cwd).split('\n').filter(Boolean);
    const log = git(['log', '--oneline', '-10'], cwd);
    return `\n## The worktree now\nUncommitted (${status.length}):\n${status.slice(0, 40).map((l) => `    ${l}`).join('\n') || '    (none)'}${status.length > 40 ? '\n    …' : ''}\nLast commits:\n${log.split('\n').map((l) => `    ${l}`).join('\n')}`;
  } catch { return null; }
}

// The handoff for this agent's current job, at most maxKb (0 = off). Returns markdown or null (no session found).
export function handoff(vendor, { cwd, project, agent, maxKb = 100 }) {
  if (!maxKb) return null;
  const f = sessionFile(vendor, { cwd, project, agent });
  if (!f) return null;
  const all = vendor === 'claude' ? claudeSteps(lines(f)) : codexSteps(lines(f));
  // only the current job: from the last message that handed it one
  const start = all.steps.findLastIndex((s) => s.who === 'job' && JOB.test(s.text));
  const steps = start >= 0 ? all.steps.slice(start) : all.steps;
  if (!steps.some((s) => s.who === 'tool' || s.who === 'agent')) return null; // stopped before doing anything: nothing to hand over
  const edited = [...new Set(steps.filter((s) => s.edit).map((s) => s.file))];
  const read = [...new Set(steps.filter((s) => s.file && !s.edit).map((s) => s.file))].filter((x) => !edited.includes(x));
  const lastSay = steps.findLast((s) => s.who === 'agent');
  const stop = steps.findLast((s) => s.who === 'stop');
  const head = [
    `# Handoff: ${agent} (${vendor === 'claude' ? 'Claude' : 'Codex'} ran out of credits mid-job)`,
    '',
    `What ${agent} did on this job before it stopped, from its session log (${path.basename(f)}). The code is in the worktree:`,
    'check `git status` / `git log` and the task progress, then carry on from where it stopped. Don\'t redo finished work.',
    '',
    `## Job\n${cut(steps[0].who === 'job' ? steps[0].text : '(not in the log)', 1500)}`,
    edited.length ? `\n## Files it edited\n${edited.map((x) => `- ${x}`).join('\n')}` : null,
    read.length ? `\n## Files it read\n${read.slice(-40).map((x) => `- ${x}`).join('\n')}` : null,
    all.todos ? `\n## Its todo list (last)\n${all.todos}` : null,
    lastSay ? `\n## Its last message\n${cut(lastSay.text, 3000)}` : null,
    stop ? `\n## Where it stopped\n${cut(stop.text, 300)}` : null,
    worktree(cwd),
    '\n## Steps (oldest first)',
  ].filter((x) => x !== null).join('\n');
  // newest first: the last 10 steps with their output, older ones without; stop at the budget
  const budget = maxKb * 1024 - Buffer.byteLength(head);
  const rendered = [];
  let used = 0, n = 0;
  for (let i = steps.length - 1; i > (steps[0].who === 'job' ? 0 : -1); i--) {
    const s = steps[i];
    if (s.who === 'stop') continue;
    const full = n < 10;
    const text = s.who === 'tool'
      ? `- ${cut(s.text, 400)}${full && s.out ? `\n\n  \`\`\`\n${output(s.out).replace(/```/g, "'''").split('\n').map((l) => `  ${l}`).join('\n')}\n  \`\`\`` : ''}`
      : `- **${s.who === 'job' ? 'message to it' : 'it said'}:** ${cut(s.text, full ? 2000 : 500)}`;
    const size = Buffer.byteLength(text) + 1;
    if (used + size > budget) { rendered.push(`- … ${i} earlier step(s) left out (handoff_kb = ${maxKb})`); break; }
    rendered.push(text); used += size; n++;
  }
  return `${head}\n${rendered.reverse().join('\n')}\n`;
}
