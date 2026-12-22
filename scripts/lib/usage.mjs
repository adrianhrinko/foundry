// Effort per feature: time from the dispatcher's job windows, tokens from Claude Code's own session
// transcripts (~/.claude/projects/<cwd as dashes>/<session>.jsonl, plus <session>/subagents/*.jsonl).
// Crew sessions are recognised by their first line ({"agentSetting":"fy:<role>"} (older: "foundry:<role>")). Local files only.
// Codex crew agents ([vendors]): ~/.foundry/<project>/codex-home/sessions/**/rollout-*.jsonl, by session_meta.cwd and
// the role line of their instructions ("You are the **reviewer** in a foundry crew").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { foundryHome } from './common.mjs';

const projectsDir = () => process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
export const transcriptDir = (cwd) => path.join(projectsDir(), cwd.replace(/[^A-Za-z0-9]/g, '-'));

function sessions(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => {
    const file = path.join(dir, f);
    let role = null;
    try { role = JSON.parse(fs.readFileSync(file, 'utf8').split('\n', 1)[0]).agentSetting?.replace(/^(fy|foundry):/, '') || null; } catch {}
    const subDir = path.join(dir, f.replace(/\.jsonl$/, ''), 'subagents');
    const subs = fs.existsSync(subDir) ? fs.readdirSync(subDir).filter((x) => x.endsWith('.jsonl')).map((x) => path.join(subDir, x)) : [];
    return { file, role, files: [file, ...subs] };
  }).filter((s) => s.role);
}

// Assistant messages (deduplicated by id) with their time and usage.
function messages(files) {
  const seen = new Map();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('"usage"')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const u = e.message?.usage, id = e.message?.id;
      if (!u || !id || !e.timestamp) continue;
      seen.set(id, { at: e.timestamp, model: e.message.model, u });
    }
  }
  return [...seen.values()];
}

// Codex sessions of a project: { cwd, role, msgs: [{ at, u }] }, usage in Claude's shape (Codex counts cached input
// inside input_tokens; Claude doesn't).
function codexSessions(project) {
  const dir = path.join(foundryHome(), project, 'codex-home', 'sessions');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).filter((f) => /rollout-.*\.jsonl$/.test(f)).map((f) => {
    let cwd = null, role = null; const msgs = [];
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!role) role = line.match(/You are (?:a|an|the) \*\*(builder|reviewer|architect|researcher)\*\* in a foundry crew/)?.[1] || null;
      if (!line.includes('"session_meta"') && !line.includes('"token_usage_record"')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'session_meta') cwd = e.payload?.cwd || null;
      const u = e.type === 'token_usage_record' && e.payload?.usage;
      if (u && e.timestamp) msgs.push({ at: e.timestamp, u: { input_tokens: (u.input_tokens || 0) - (u.cached_input_tokens || 0), output_tokens: u.output_tokens || 0, cache_creation_input_tokens: u.cache_write_input_tokens || 0, cache_read_input_tokens: u.cached_input_tokens || 0 } });
    }
    return { cwd, role, msgs };
  }).filter((x) => x.role && x.cwd);
}

// Crew sessions run in cwd, either CLI: [{ role, msgs }].
const crewSessions = (project, cwd) => [
  ...sessions(transcriptDir(cwd)).map((s) => ({ role: s.role, msgs: messages(s.files) })),
  ...codexSessions(project).filter((s) => s.cwd === cwd),
];

const add = (t, u) => {
  t.input += u.input_tokens || 0; t.output += u.output_tokens || 0;
  t.cache_write += u.cache_creation_input_tokens || 0; t.cache_read += u.cache_read_input_tokens || 0;
};
const zero = () => ({ input: 0, output: 0, cache_write: 0, cache_read: 0 });

// f: board feature. repo: main checkout. Sessions in the feature's worktree (its builder, reviewer and architect)
// count whole. Sessions in the main checkout (architects planning or learning; older shared agents) count only
// inside this feature's job windows.
export function effort(repo, f) {
  const tokens = {};
  const windows = (f.jobs || []).filter((j) => j.sent);
  const roleOf = (agent) => agent.replace(/-.*$/, '');
  const inWindow = (role, at) => windows.some((j) => roleOf(j.agent) === role && at >= j.sent && at <= (j.done || '9999'));
  const project = path.basename(repo);
  if (f.worktree) {
    for (const s of crewSessions(project, f.worktree)) {
      for (const m of s.msgs) add(tokens[s.role] ||= zero(), m.u);
    }
  }
  for (const s of crewSessions(project, repo).filter((x) => ['architect', 'reviewer'].includes(x.role))) {
    for (const m of s.msgs) if (inWindow(s.role, m.at)) add(tokens[s.role] ||= zero(), m.u);
  }
  const agent_ms = {};
  for (const j of windows) {
    const role = roleOf(j.agent);
    agent_ms[role] = (agent_ms[role] || 0) + (Date.parse(j.done || new Date().toISOString()) - Date.parse(j.sent));
  }
  const start = f.queued_at || f.created;
  const end = f.ready_at || new Date().toISOString();
  return { wall_ms: start ? Date.parse(end) - Date.parse(start) : null, agent_ms, tokens };
}

export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
export const fmtMs = (ms) => (ms == null ? '-' : ms >= 3600e3 ? `${(ms / 3600e3).toFixed(1)} h` : ms >= 60e3 ? `${Math.round(ms / 60e3)} min` : `${Math.round(ms / 1e3)} s`);

export function effortLines(e) {
  const roles = Object.keys(e.tokens);
  const total = roles.reduce((t, r) => { for (const k of Object.keys(t)) t[k] += e.tokens[r][k]; return t; }, zero());
  const lines = [`time: ${fmtMs(e.wall_ms)} start → ready · agents working: ${Object.entries(e.agent_ms).map(([r, ms]) => `${r} ${fmtMs(ms)}`).join(', ') || '-'}`];
  if (roles.length) {
    lines.push(`tokens: ${fmtTokens(total.output)} out · ${fmtTokens(total.input + total.cache_write)} in · ${fmtTokens(total.cache_read)} cache reads`
      + ` (${roles.map((r) => `${r} ${fmtTokens(e.tokens[r].output)} out`).join(', ')})`);
  }
  return lines;
}
