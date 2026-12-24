// Board store: ~/.foundry/<project>/{board.json, inbox.jsonl}. Shared by the board CLI and the dispatcher.
import fs from 'node:fs';
import path from 'node:path';
import { fail, foundryHome } from './common.mjs';

export const FEATURE_STATES = ['idea', 'specifying', 'specced', 'researching', 'planning', 'planned', 'ready', 'queued', 'building', 'review', 'done', 'needs-you', 'dropped'];
export const TASK_STATES = ['queued', 'building', 'checking', 'done', 'fixing', 'disputed', 'escalated', 'needs-you'];
export const PHASES = ['build', 'verify', 'fixing', 'shipped', 'sync'];
export const LANES = ['quick', 'standard', 'full'];
export const PRIORITIES = ['high', 'normal', 'low']; // f.priority; none stored = normal
export const FEATURE_KEYS = ['title', 'lane', 'state', 'branch', 'pr', 'worktree', 'builder', 'phase', 'round', 'queued_at', 'verify_sha', 'learn', 'auto_merge', 'after', 'epic', 'stacked_on', 'on_hold', 'priority'];
export const TASK_KEYS = ['title', 'state', 'round', 'note', 'agent'];
const NUMERIC = ['round', 'pr'];

export const projectDir = (project) => path.join(foundryHome(), project);
export const boardFile = (project) => path.join(projectDir(project), 'board.json');
export const inboxFile = (project) => path.join(projectDir(project), 'inbox.jsonl');
export const featureDir = (project, slug) => path.join(projectDir(project), 'features', slug);

export function newBoard(project, repo) { return { project, repo, features: {}, agents: {} }; }

export function newFeature(slug, title, lane = 'standard', state = 'idea') {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail('slug must be lowercase letters, digits and dashes');
  if (!LANES.includes(lane)) fail(`lane must be one of ${LANES.join(', ')}`);
  checkState(state, FEATURE_STATES);
  return { slug, title, lane, state, branch: null, pr: null, worktree: null, created: new Date().toISOString(),
    queued_at: null, builder: null, phase: null, round: 0, verify_sha: null, review: null, qa: null,
    tasks: {}, notes: [], decisions: [], after: [], epic: null };
}

export function newTask(title, state = 'queued', contract = {}) {
  checkState(state, TASK_STATES);
  const c = { files: [], acceptance: [], wiring: [], frozen: [], depends_on: [], ...contract };
  for (const k of Object.keys(c)) if (!Array.isArray(c[k])) fail(`contract.${k} must be an array`);
  checkContract(c);
  return { title, state, round: 0, note: null, agent: null, contract: c };
}

// Contract shape the check script can run (scripts/check): wiring is git grep -w -F per entry, acceptance runs each
// line in /bin/sh in the worktree. Mistakes here fail every check with correct code, so they're refused up front.
export function checkContract(c) {
  for (const w of c.wiring || []) {
    if (typeof w !== 'string' || !w.trim() || /\s/.test(w)) fail(`contract.wiring "${w}": one literal token per entry (a symbol or file name), no spaces`);
  }
  for (const a of c.acceptance || []) {
    if (typeof a !== 'string' || !a.trim() || /^\s*manual/i.test(a) || a.includes('(you')) {
      fail(`contract.acceptance "${a}": only commands that run unattended in the worktree; put checks a human does in criteria, marked "(you, in review)"`);
    }
  }
}

// Plan-level checks (board plan): errors block writing the plan, warnings are printed.
const LINT_ONLY = /\b(lint|eslint|prettier|format|fmt|typecheck|type-check|tsc|clippy|vet|ruff|black|flake8|mypy|biome|stylelint)\b/i;
// limits: [plan] max_tasks (a plan above it should be split into features).
export function checkPlan(f, { max_tasks = 10 } = {}) {
  const errors = [], warnings = [];
  const tasks = Object.entries(f.tasks);
  for (const [id, t] of tasks) {
    for (const fz of t.contract.frozen) {
      const by = tasks.filter(([, o]) => o.contract.files.some((p) => p === fz || p.startsWith(fz.replace(/\/?$/, '/')))).map(([o]) => o);
      if (by.length) errors.push(`${id}: frozen "${fz}" is in ${by.join(', ')}'s files; a path this feature changes can't be frozen (guard it with an acceptance command instead)`);
    }
    const acc = t.contract.acceptance;
    if (acc.length && acc.every((a) => LINT_ONLY.test(a) && !/\btest/i.test(a))) warnings.push(`${id}: acceptance only lints/type-checks; nothing proves its criteria (add a test command)`);
  }
  if (tasks.length > max_tasks) warnings.push(`${tasks.length} tasks, over this project's ${max_tasks} ([plan] max_tasks): split into features that merge on their own (board feature set <slug> after=…)`);
  return { errors, warnings };
}

export function checkState(s, allowed) { if (!allowed.includes(s)) fail(`state "${s}" not in ${allowed.join(', ')}`); }

export function readBoard(project) {
  const file = boardFile(project);
  if (!fs.existsSync(file)) fail(`no board for ${project} (run: board init)`);
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  b.agents ||= {};
  for (const f of Object.values(b.features)) {
    if (ARCHIVED.includes(f.state) && !Object.keys(f.tasks || {}).length) {
      const a = readArchive(project, f.slug);
      f.tasks = a.tasks || {};
      if (a.jobs) f.jobs = [...a.jobs, ...(f.jobs || [])]; // jobs added since (e.g. learn) by a process on older code
    }
    f.tasks ||= {};
    f.decisions ||= []; f.round ||= 0; f.after ||= [];
    for (const t of Object.values(f.tasks)) t.contract = { files: [], acceptance: [], wiring: [], frozen: [], depends_on: [], ...t.contract };
  }
  return b;
}

export function writeBoard(project, b) {
  b.updated = new Date().toISOString();
  const file = boardFile(project);
  const tmp = `${file}.${process.pid}.tmp`;
  const features = {};
  for (const [slug, f] of Object.entries(b.features)) {
    if (!ARCHIVED.includes(f.state)) { features[slug] = f; continue; }
    const { tasks, jobs, ...rest } = f;
    writeArchive(project, slug, { tasks, jobs });
    features[slug] = { ...rest, tasks: {} }; // empty, not absent: processes still on older code read f.tasks
  }
  fs.writeFileSync(tmp, JSON.stringify({ ...b, features }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Finished features keep their tasks and job list in features/<slug>/archive.json, not board.json: the board panel
// reads board.json through Herdr, which refuses text files over 1 MiB. readBoard puts them back, so callers see no change.
const ARCHIVED = ['done', 'dropped'];
const archiveFile = (project, slug) => path.join(featureDir(project, slug), 'archive.json');
function readArchive(project, slug) {
  try { return JSON.parse(fs.readFileSync(archiveFile(project, slug), 'utf8')); } catch { return {}; }
}
function writeArchive(project, slug, data) {
  const file = archiveFile(project, slug), text = JSON.stringify(data, null, 2) + '\n';
  try { if (fs.readFileSync(file, 'utf8') === text) return; } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}.tmp`, text);
  fs.renameSync(`${file}.${process.pid}.tmp`, file);
}

// Read-modify-write under a lock directory; stale locks (> 10 s) are taken over. Returns fn's result.
export function withBoard(project, fn) {
  const lock = `${boardFile(project)}.lock`;
  const start = Date.now();
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
      if (Date.now() - start > 15000) fail('board is locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try { const b = readBoard(project); const r = fn(b); writeBoard(project, b); return r; }
  finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

export const feature = (b, slug) => b.features[slug] || fail(`no feature ${slug}`);
export const task = (f, id) => f.tasks[id] || fail(`no task ${id} in ${f.slug}`);

// Files a feature shares with features in progress (queued, building, needing you, in review): [[slug, files]].
const IN_PROGRESS = ['queued', 'building', 'needs-you', 'review'];
const nearPath = (a, b) => a === b || a.startsWith(b.replace(/\/?$/, '/')) || b.startsWith(a.replace(/\/?$/, '/'));
const filesOf = (f) => Object.values(f.tasks).flatMap((t) => t.contract.files);
export function overlapsInProgress(b, f) {
  const mine = filesOf(f);
  return Object.values(b.features).filter((o) => o.slug !== f.slug && IN_PROGRESS.includes(o.state))
    .map((o) => [o.slug, [...new Set(filesOf(o).filter((x) => mine.some((y) => nearPath(x, y))))]]).filter(([, xs]) => xs.length);
}
export const overlapText = (ov) => ov.map(([s, xs]) => `${s} (${xs.slice(0, 3).join(', ')})`).join('; ');

// Feature dependencies: f.after = [slugs that must come first], f.epic = a group name. A feature starts only when
// every predecessor is merged (done); when exactly one is still open and it is in review, it can start on top of
// that branch (stacked, f.stacked_on) if you ask for it; anything earlier blocks it.
// → { hard: [reasons], soft: slug | null }
export function blockers(b, f) {
  const hard = [], review = [];
  for (const s of f.after || []) {
    const p = b.features[s];
    if (!p) hard.push(`${s} (unknown feature)`);
    else if (p.state === 'done') continue;
    else if (p.state === 'review') review.push(s);
    else hard.push(`${s} (${p.state}${p.state === 'dropped' ? ': remove the dependency' : ''})`);
  }
  if (!hard.length && review.length > 1) return { hard: review.map((s) => `${s} (review: one in-review feature to build on at a time)`), soft: null };
  return { hard, soft: hard.length ? null : review[0] || null };
}
export const blockerText = (bl) => bl.hard.length ? `after ${bl.hard.join(', ')}` : bl.soft ? `after ${bl.soft} (in review: can build on it)` : '';

// Rejects unknown predecessors, self-dependencies and cycles across the board.
export function checkDeps(b) {
  for (const f of Object.values(b.features)) for (const s of f.after || []) {
    if (s === f.slug) fail(`${f.slug} can't come after itself`);
    if (!b.features[s]) fail(`${f.slug}: no feature ${s}`);
  }
  const seen = new Set(), stack = new Set();
  const visit = (s, trail) => {
    if (stack.has(s)) fail(`dependency cycle: ${[...trail.slice(trail.indexOf(s)), s].join(' → ')}`);
    if (seen.has(s)) return;
    stack.add(s);
    for (const p of b.features[s].after || []) visit(p, [...trail, s]);
    stack.delete(s); seen.add(s);
  };
  for (const s of Object.keys(b.features)) visit(s, []);
}

// Dependency depth: 0 when nothing open comes before it, else 1 + the deepest open predecessor's.
export function depth(b, f, memo = {}) {
  if (f.slug in memo) return memo[f.slug];
  const open = (f.after || []).map((s) => b.features[s]).filter((p) => p && p.state !== 'done');
  return (memo[f.slug] = open.length ? 1 + Math.max(...open.map((p) => depth(b, p, memo))) : 0);
}

// Priority (f.priority high|normal|low): the order work is picked in, before age. Effective priority is the highest of
// the feature's own and that of every open feature that comes after it, so marking X high pulls its predecessors
// forward too. → 0 high, 1 normal, 2 low. Dependencies still decide whether a feature may start at all.
export function rank(b, f, memo = {}) {
  if (f.slug in memo) return memo[f.slug];
  memo[f.slug] = 1; // cycle guard (checkDeps forbids cycles)
  const own = f.priority ? PRIORITIES.indexOf(f.priority) : 1;
  return (memo[f.slug] = Math.min(own, ...successors(b, f.slug).map((o) => rank(b, o, memo))));
}

// The branch a feature's work is compared against and synced from: its predecessor's while stacked on one that
// isn't merged yet, else the base branch.
// Port slots ([ports]): the lowest number ≥ 1 no feature holds. A feature holds its slot from start until it's merged
// or dropped. The main checkout is slot 0; a feature started without a slot has none (fixed ports, as before).
export function freeSlot(b) {
  const used = new Set(Object.values(b.features).map((f) => f.slot).filter((n) => n != null));
  let n = 1;
  while (used.has(n)) n += 1;
  return n;
}
export const slotOf = (b, slug) => (slug === 'main' ? 0 : b.features[slug]?.slot ?? null);

export function baseOf(b, f, baseBranch) {
  const p = f.stacked_on && b.features[f.stacked_on];
  return p && p.state !== 'done' && p.branch ? p.branch : baseBranch;
}

// Features that depend on slug and aren't finished.
export const successors = (b, slug) => Object.values(b.features).filter((o) => (o.after || []).includes(slug) && !['done', 'dropped'].includes(o.state));

export function assign(target, pairs, keys, states) {
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i < 1) fail(`expected key=value, got "${p}"`);
    const k = p.slice(0, i), v = p.slice(i + 1);
    if (!keys.includes(k)) fail(`unknown key "${k}" (${keys.join(', ')})`);
    if (k === 'after') { target.after = [...new Set(v.split(/[,\s]+/).filter(Boolean))]; continue; }
    if (k === 'state') checkState(v, states);
    if (k === 'phase' && v && !PHASES.includes(v)) fail(`phase must be one of ${PHASES.join(', ')}`);
    if (k === 'lane' && !LANES.includes(v)) fail(`lane must be one of ${LANES.join(', ')}`);
    if (k === 'priority' && v && !PRIORITIES.includes(v)) fail(`priority must be one of ${PRIORITIES.join(', ')}`);
    if (k === 'priority' && v === 'normal') { target.priority = null; continue; }
    target[k] = v === '' ? null : NUMERIC.includes(k) ? Number(v) : v;
    if (k === 'state' && v === 'ready' && 'slug' in target) target.ready_since = new Date().toISOString();
    if (k === 'state' && v === 'specifying' && 'slug' in target) target.specifying_since = new Date().toISOString(); // the board shows how long
  }
}

// Tasks in dependency waves: each wave's tasks have all deps in earlier waves.
export function waves(f) {
  const ids = Object.keys(f.tasks);
  for (const id of ids) for (const d of f.tasks[id].contract.depends_on) if (!f.tasks[d]) fail(`${id} depends on unknown task ${d}`);
  const out = [], placed = new Set();
  while (placed.size < ids.length) {
    const wave = ids.filter((id) => !placed.has(id) && f.tasks[id].contract.depends_on.every((d) => placed.has(d)));
    if (!wave.length) fail(`dependency cycle among ${ids.filter((id) => !placed.has(id)).join(', ')}`);
    wave.forEach((id) => placed.add(id));
    out.push(wave);
  }
  return out;
}

// Tasks in the same wave that share files must not run in parallel.
export function overlaps(f, a, b) {
  const fa = f.tasks[a].contract.files, fb = f.tasks[b].contract.files;
  return fa.some((x) => fb.some((y) => x === y || x.startsWith(y.replace(/\/?$/, '/')) || y.startsWith(x.replace(/\/?$/, '/'))));
}

// Only the direct predecessors in a dependency list: one that another entry already comes after is left out
// (T3 after T1, T2 with T2 after T1 → T2). For showing; stored lists stay as written. depsOf(id) → ids.
export function directDeps(list, depsOf) {
  const memo = {};
  const ancestors = (id, path = new Set()) => {
    if (memo[id]) return memo[id];
    const out = new Set();
    if (path.has(id)) return out; // a cycle: refused elsewhere (checkDeps, waves)
    path.add(id);
    for (const d of depsOf(id)) { out.add(d); for (const a of ancestors(d, path)) out.add(a); }
    path.delete(id);
    return (memo[id] = out);
  };
  return list.filter((x) => !list.some((y) => y !== x && ancestors(y).has(x)));
}
const taskDeps = (f, id) => directDeps(f.tasks[id].contract.depends_on, (d) => f.tasks[d]?.contract.depends_on || []);

// Epic colours: an index into the board's palette (EPIC_COLORS colours, mods/foundry-board), kept in b.epics so an
// epic keeps its colour. A new epic takes one no epic on the board has (the least used once all are taken); entries
// of epics no feature has any more don't count. The board mod picks colours the same way for epics not in b.epics.
export const EPIC_COLORS = 12;
export function epicColors(b) {
  const live = Object.values(b.features).filter((f) => f.epic && f.state !== 'dropped')
    .sort((x, y) => (x.created || '').localeCompare(y.created || '') || x.slug.localeCompare(y.slug));
  const names = [...new Set(live.map((f) => f.epic))];
  const out = {};
  for (const n of names) if (Number.isInteger(b.epics?.[n])) out[n] = b.epics[n];
  for (const n of names.filter((x) => !(x in out))) {
    const used = Array(EPIC_COLORS).fill(0);
    for (const i of Object.values(out)) used[i % EPIC_COLORS]++;
    out[n] = used.indexOf(Math.min(...used));
  }
  return out;
}

// plan.md: the waves and an index of the tasks; each task's contract is its own file, tasks/<id>.md.
export function renderPlan(f) {
  const L = [`# Plan · ${f.title}`, '', `lane: ${f.lane} · tasks: ${Object.keys(f.tasks).length}`, ''];
  waves(f).forEach((w, i) => L.push(`wave ${i + 1}: ${w.join(', ')}`));
  L.push('');
  for (const [id, t] of Object.entries(f.tasks)) {
    const deps = taskDeps(f, id);
    L.push(`- [${id} · ${t.title}](tasks/${id}.md)${deps.length ? ` · after ${deps.join(', ')}` : ''}`);
  }
  return L.join('\n') + '\n';
}

export function renderTask(f, id) {
  const t = f.tasks[id], c = t.contract, deps = taskDeps(f, id);
  const L = [`# ${id} · ${t.title}`, '', `feature: ${f.title}${deps.length ? ` · after ${deps.join(', ')}` : ''}`];
  const list = (label, xs, code) => { if (xs?.length) L.push('', `## ${label}`, '', ...xs.map((x) => `- ${code ? `\`${x}\`` : x}`)); };
  list('Acceptance criteria', c.criteria);
  list('Acceptance commands', c.acceptance, true);
  list('Files', c.files, true);
  list('Must be wired into', c.wiring, true);
  list('Tests it may not change', c.frozen, true);
  return L.join('\n') + '\n';
}

// Writes plan.md and tasks/<id>.md (removing files of tasks that are gone); returns plan.md's path.
export function writePlan(project, f) {
  const dir = featureDir(project, f.slug);
  const tdir = path.join(dir, 'tasks');
  fs.mkdirSync(tdir, { recursive: true });
  for (const n of fs.readdirSync(tdir)) if (n.endsWith('.md') && !f.tasks[n.slice(0, -3)]) fs.rmSync(path.join(tdir, n));
  for (const id of Object.keys(f.tasks)) fs.writeFileSync(path.join(tdir, `${id}.md`), renderTask(f, id));
  const file = path.join(dir, 'plan.md');
  fs.writeFileSync(file, renderPlan(f));
  return file;
}

export function appendInbox(project, entry) {
  fs.mkdirSync(projectDir(project), { recursive: true });
  fs.appendFileSync(inboxFile(project), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

// tasks.md: the task contracts as text you can edit by hand (scripts/edit), and back.
export const CONTRACT_KEYS = ['criteria', 'files', 'acceptance', 'wiring', 'frozen', 'depends_on'];
export function tasksText(f) {
  const L = [`# Tasks · ${f.title}`, '',
    '<!-- Edit, save and close: foundry applies it. "## <id>: <title>" starts a task; under it the keys',
    `     ${CONTRACT_KEYS.join(', ')}, each followed by "- item" lines. Remove a key to empty it. -->`];
  for (const [id, t] of Object.entries(f.tasks)) {
    L.push('', `## ${id}: ${t.title}`);
    for (const k of CONTRACT_KEYS) if (t.contract[k]?.length) L.push(`${k}:`, ...t.contract[k].map((v) => `- ${v}`));
  }
  return L.join('\n') + '\n';
}

// Parses tasksText back to { id: { title, contract } }, in order. Throws FoundryError on anything it can't read.
export function parseTasksText(text) {
  const tasks = {};
  let cur = null, key = null;
  text.replace(/<!--[\s\S]*?-->/g, '').split('\n').forEach((raw, i) => {
    const line = raw.trimEnd(), at = `line ${i + 1}`;
    if (!line.trim() || /^# /.test(line)) return;
    let m;
    if ((m = line.match(/^##\s+([A-Za-z0-9_.-]+)\s*:\s*(.+)$/))) {
      if (tasks[m[1]]) fail(`${at}: task ${m[1]} appears twice`);
      cur = tasks[m[1]] = { title: m[2].trim(), contract: Object.fromEntries(CONTRACT_KEYS.map((k) => [k, []])) };
      key = null;
    } else if ((m = line.match(/^([a-z_]+):\s*(.*)$/))) {
      if (!cur) fail(`${at}: "${m[1]}:" before any "## <id>: <title>"`);
      if (!CONTRACT_KEYS.includes(m[1])) fail(`${at}: unknown key "${m[1]}" (use ${CONTRACT_KEYS.join(', ')})`);
      key = m[1];
      const v = m[2].trim();
      if (v && v !== '-') cur.contract[key].push(...(key === 'depends_on' ? v.split(/[,\s]+/).filter(Boolean) : [v]));
    } else if ((m = line.match(/^\s*-\s+(.+)$/))) {
      if (!key) fail(`${at}: "- item" outside a key`);
      cur.contract[key].push(m[1].trim());
    } else fail(`${at}: can't read "${line.trim().slice(0, 60)}"`);
  });
  return tasks;
}

const EARLY = ['idea', 'specifying', 'specced', 'researching', 'planning', 'planned', 'ready', 'queued'];
// Applies parsed tasks to feature f (in place). Before the feature starts, tasks can be added, removed and
// reordered; once it is building, only existing tasks can change.
export function applyTasks(f, parsed) {
  const early = EARLY.includes(f.state);
  const ids = Object.keys(parsed);
  if (!ids.length) fail('no tasks in the file');
  const added = ids.filter((id) => !f.tasks[id]), removed = Object.keys(f.tasks).filter((id) => !parsed[id]);
  if (!early && (added.length || removed.length)) fail(`${f.slug} is ${f.state}: tasks can only be changed now, not added (${added.join(', ') || '-'}) or removed (${removed.join(', ') || '-'})`);
  const next = {};
  for (const id of ids) {
    next[id] = f.tasks[id] ? { ...f.tasks[id], title: parsed[id].title, contract: { ...f.tasks[id].contract, ...parsed[id].contract } } : newTask(parsed[id].title, 'queued', parsed[id].contract);
    checkContract(next[id].contract);
  }
  waves({ ...f, tasks: next });
  f.tasks = next;
  return { added, removed, changed: ids.filter((id) => !added.includes(id)) };
}
