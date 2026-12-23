// Shared helpers for foundry scripts. No dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export class FoundryError extends Error {}
export const fail = (msg) => { throw new FoundryError(msg); };

export function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// The main checkout of the repo containing cwd (also when cwd is a worktree).
export function mainRepo(cwd = process.cwd()) {
  try { return path.dirname(git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd)); }
  catch {
    // In a project's folder under ~/.foundry (e.g. a feature dir): its board knows the repo.
    const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const rel = path.relative(real(foundryHome()), real(cwd)).split(path.sep)[0];
    try { if (rel && rel !== '..') { const repo = JSON.parse(fs.readFileSync(path.join(foundryHome(), rel, 'board.json'), 'utf8')).repo; if (repo) return repo; } } catch {}
    fail('not in a git repo (or a project folder under ~/.foundry)');
  }
}

export const foundryHome = () => process.env.FOUNDRY_HOME || path.join(os.homedir(), '.foundry');
export const worktreesHome = () => process.env.FOUNDRY_WORKTREES || path.join(os.homedir(), '.herdr', 'worktrees');

export function loadBoard(project) {
  const file = path.join(foundryHome(), project, 'board.json');
  if (!fs.existsSync(file)) fail(`no board for ${project} (run: board init)`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Minimal TOML subset for .foundry.toml: [section], key = "str" | 'str' | number | bool | ["str", ...]
export function parseToml(text) {
  const out = {};
  let cur = out;
  for (const [n, raw] of text.split('\n').entries()) {
    const line = raw.replace(/^\s+|\s+$/g, '');
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[([A-Za-z0-9_.-]+)\]\s*(#.*)?$/);
    if (sec) { cur = out[sec[1]] = out[sec[1]] || {}; continue; }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*(#[^"'\]]*)?$/);
    if (!kv) fail(`.foundry.toml line ${n + 1}: cannot parse "${line}"`);
    cur[kv[1]] = value(kv[2], n + 1);
  }
  return out;
}

function value(v, n) {
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^".*"$/.test(v)) return JSON.parse(v);
  if (/^'.*'$/.test(v)) return v.slice(1, -1);
  if (v.startsWith('[')) {
    try { return JSON.parse(v.replace(/'([^']*)'/g, (_, s) => JSON.stringify(s)).replace(/,\s*]$/, ']')); }
    catch { fail(`.foundry.toml line ${n}: arrays must hold quoted strings on one line`); }
  }
  fail(`.foundry.toml line ${n}: unsupported value ${v}`);
}

export function loadConfig(repo) {
  const file = path.join(repo, '.foundry.toml');
  const cfg = fs.existsSync(file) ? parseToml(fs.readFileSync(file, 'utf8')) : {};
  return normalizeConfig(cfg);
}

// Generic, stack-agnostic config. Old flat keys (typecheck/lint/test/build, run_app/app_ready) still work.
//   [checks]  name = "command"   run in file order by verify; all must pass
//   [app]     run = "…"  ready = "text printed when up"     (only ever started by you, via /fy:try)
//             ports = [8080, …]   freed before it starts (whatever listens there is stopped), watched while it runs
//             prepare = "…"       runs first, in the app tab (e.g. a native build); the app starts only if it passes. Both get env ROOT = main checkout
//   [app.targets.<name>]  label = "…"  plus any [app] key; env = ["KEY=value", …] ($ROOT, $HOST_IP expanded)
//             ways to run the app (simulator, device, browser…); a target inherits what it doesn't set from [app];
//             the first one is the default. None: [app] itself is the only way.
//   [lock]    name = "…"  checks = ["test"]   machine-wide lock shared by the app and these checks
//             acceptance = ["fragment"]   task acceptance commands containing one run under it too
//             reset = ""   run in the new user's checkout when the stack passes to another feature (or from the app)
//             idle_minutes = 15   a builder's hold (`stack take`) drops after this long untouched
//             acceptance = ["emulators:exec"]  task acceptance commands containing any of these take it too (check)
//             (not needed for ports moved per feature with [ports])
//   [merge]   auto = "never"|"quick"|"always"  max_lines, review_paths, push   (see lib/policy.mjs)
//             verify = true   run [checks] on the merged result in a throwaway worktree before the base branch moves
//   [verify]  artifacts = ["e2e/screenshots/**", …]   what checks leave behind, kept in runs/verify/artifacts/ for review
//             triage = false   true: a failed check reruns once (passes → flaky), then on the base branch (fails there too
//             → "base red", not the feature's); verify passes when every failure is one of those
//   [check]   clean = false   true: task acceptance runs in a throwaway checkout of the task's commit, not the live worktree
//   [deploy]  run = "…"  prepare, env (as [app])  checks = ["build"] (names from [checks], run first)
//             confirm = true (default; false: no second click)   optional: without it there is no deploy anywhere
//   [build]   parallel = false   true: a wave's tasks that share no files are written at once by implementer subagents in
//             the feature's worktree (batches in the job); the builder then runs each one's acceptance and commits it
//   [dispatch] stall_minutes = 45  a building feature with no report for this long (and no agent working) is flagged once; 0 = off
//   [plan]    critic = "off" (default) | "full" | "all"   the reviewer checks a plan before you approve it (full lane / every lane)
//             max_tasks = 10   board plan warns above it; max_lines = 0 (off) a feature's budget of changed code+test lines:
//             the architect plans within it, the plan critic and the reviewer flag a feature over it
//   [deploy.targets.<name>]  label = "…" plus any [deploy] key (staging, prod…); the first one is the default
//   [learn]   max_kb = 12   learnings.md size cap; the architect's learn job merges and prunes entries to stay under it
//   [ports]   stride = 100  NAME = base port, e.g. FIRESTORE_PORT = 8080   optional: each feature in progress gets a slot
//             (1, 2, …; the main checkout is 0) and worktree_setup, checks, verify, its crew and try get env
//             FOUNDRY_SLOT plus NAME = base + slot × stride, so parallel features don't fight over ports
//   [skills]  builder = ["…"], reviewer, architect, researcher: project skills each role loads before it starts (job files)
//   [models]  <role> = "opus"   a role's model · builder_fix = "opus": from fix round 2 the builder hands the fix to a
//             subagent on that model
//   [vendors] <role> = "claude" (default) | "codex"   which agent CLI runs a crew role ([models] goes to that CLI)
//             failover = false   true: a role whose vendor is out of credits runs on the other one until it's back
//             (state machine-wide in ~/.foundry/vendors.json; [models] claude / codex = the model used there)
//             handoff_kb = 100   size cap of the handoff the new agent reads first (what the stuck one did on the job,
//             from its session log); 0 = no handoff
//   [codex]   writable = ["~/.gradle", …]   more folders a Codex crew agent may write (its sandbox: worktrees,
//             foundry's folder, tmp and ~/.cache)
//   [autopilot] on = false   true: an approved spec goes on by itself: research when the architect asks for it,
//             plan, plan critic (stands in for your approval), Ready, start, merge once review and checks pass
//             (only [merge] review_paths still wait for you). Agents take their recommended option instead of
//             asking you and record it as a decision. Real stops still come to you.
//             from = "specced"   "ready": autopilot leaves specced features to you (you plan and approve them);
//             it starts Ready ones and merges them as above
//   [notify]  desktop = false   true: a desktop notification when you're needed (macOS, or notify-send on Linux)
//             command = ""      run with the text in env FOUNDRY_MESSAGE (and FOUNDRY_PROJECT), e.g. a push to your phone
export function normalizeConfig(raw) {
  const cfg = { base_branch: 'main', worktree_setup: [], max_fix_rounds: 2, builders: 2, ...raw };
  if (!raw.checks) {
    cfg.checks = {};
    for (const k of ['typecheck', 'lint', 'test', 'build']) if (raw[k]) cfg.checks[k] = raw[k];
  }
  for (const [k, v] of Object.entries(cfg.checks)) if (typeof v !== 'string' || !v.trim()) fail(`.foundry.toml: checks.${k} must be a command string`);
  cfg.app = raw.app || (raw.run_app ? { run: raw.run_app, ready: raw.app_ready } : null);
  const targets = [];
  for (const k of Object.keys(raw)) {
    const m = k.match(/^app\.targets\.([A-Za-z0-9_-]+)$/);
    if (!m) continue;
    delete cfg[k];
    targets.push({ name: m[1], label: m[1], ...raw[k] });
  }
  if (targets.length) cfg.app = { ...(cfg.app || {}), targets };
  for (const [where, a] of [['[app]', cfg.app], ...targets.map((t) => [`[app.targets.${t.name}]`, t])]) {
    if (a?.ports !== undefined && !(Array.isArray(a.ports) && a.ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536))) fail(`.foundry.toml: ${where} ports must be a list of port numbers`);
    if (a?.env !== undefined && !(Array.isArray(a.env) && a.env.every((e) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(e)))) fail(`.foundry.toml: ${where} env must be a list of "KEY=value" strings`);
  }
  // [deploy]: optional; same shape as [app] (run, prepare, env, targets) plus checks and confirm. None: no deploy anywhere.
  const dtargets = [];
  for (const k of Object.keys(raw)) {
    const m = k.match(/^deploy\.targets\.([A-Za-z0-9_-]+)$/);
    if (!m) continue;
    delete cfg[k];
    dtargets.push({ name: m[1], label: m[1], ...raw[k] });
  }
  cfg.deploy = raw.deploy || dtargets.length ? { ...(raw.deploy || {}), targets: dtargets } : null;
  for (const [where, d] of [['[deploy]', cfg.deploy], ...dtargets.map((t) => [`[deploy.targets.${t.name}]`, t])]) {
    if (!d) continue;
    if (d.env !== undefined && !(Array.isArray(d.env) && d.env.every((e) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(e)))) fail(`.foundry.toml: ${where} env must be a list of "KEY=value" strings`);
    if (d.confirm !== undefined && typeof d.confirm !== 'boolean') fail(`.foundry.toml: ${where} confirm must be true or false`);
    if (d.checks !== undefined && !(Array.isArray(d.checks) && d.checks.every((c) => cfg.checks[c]))) fail(`.foundry.toml: ${where} checks must list names from [checks]`);
  }
  // [ports]: per-feature port slots (slotEnv). None: no slot env anywhere.
  if (raw.ports) {
    const { stride = 100, ...vars } = raw.ports;
    if (!(Number.isInteger(stride) && stride > 0)) fail('.foundry.toml: [ports] stride must be a positive whole number');
    for (const [k, v] of Object.entries(vars)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || !(Number.isInteger(v) && v > 0 && v < 65536)) fail(`.foundry.toml: [ports] ${k} must be NAME = port number`);
    }
    cfg.ports = { stride, vars };
  } else cfg.ports = null;
  cfg.lock = { name: null, checks: [], acceptance: [], ...(raw.lock || {}) };
  if (!(Array.isArray(cfg.lock.acceptance) && cfg.lock.acceptance.every((x) => typeof x === 'string' && x.trim()))) fail('.foundry.toml: [lock] acceptance must be a list of command fragments');
  if ((cfg.lock.checks.length || cfg.lock.acceptance.length) && !cfg.lock.name) cfg.lock.name = 'default';
  cfg.lock = { reset: '', idle_minutes: 15, ...cfg.lock };
  if (typeof cfg.lock.reset !== 'string') fail('.foundry.toml: [lock] reset must be a command string');
  if (!(typeof cfg.lock.idle_minutes === 'number' && cfg.lock.idle_minutes > 0)) fail('.foundry.toml: [lock] idle_minutes must be a positive number');
  // [merge]: which features may merge without your review (see lib/policy.mjs). Default: none.
  cfg.merge = { auto: 'never', max_lines: 150, push: Boolean(raw.push_after_merge), verify: false,
    review_paths: ['**/auth/**', '**/*.rules', '**/.github/**', '**/migrations/**', '**/.env*'], ...(raw.merge || {}) };
  if (!['never', 'quick', 'always'].includes(cfg.merge.auto)) fail('.foundry.toml: [merge] auto must be "never", "quick" or "always"');
  if (typeof cfg.merge.verify !== 'boolean') fail('.foundry.toml: [merge] verify must be true or false');
  // [verify]: artifacts = globs (in the worktree) verify keeps as evidence, e.g. e2e screenshots.
  cfg.verify = { artifacts: [], triage: false, ...(raw.verify || {}) };
  if (typeof cfg.verify.triage !== 'boolean') fail('.foundry.toml: [verify] triage must be true or false');
  if (!(Array.isArray(cfg.verify.artifacts) && cfg.verify.artifacts.every((x) => typeof x === 'string' && x.trim()))) fail('.foundry.toml: [verify] artifacts must be a list of paths or globs');
  // [check]: clean = true runs task acceptance in a throwaway checkout of the task's commit (worktree_setup first).
  cfg.check = { clean: false, ...(raw.check || {}) };
  if (typeof cfg.check.clean !== 'boolean') fail('.foundry.toml: [check] clean must be true or false');
  // [run]: auto_start = true queues Ready features by itself (held back while they overlap work in progress).
  cfg.run = { auto_start: true, ...(raw.run || {}) };
  if (typeof cfg.run.auto_start !== 'boolean') fail('.foundry.toml: [run] auto_start must be true or false');
  // [build]: parallel = true has the builder write a wave's file-disjoint tasks at once (subagents in its worktree).
  cfg.build = { parallel: false, ...(raw.build || {}) };
  if (typeof cfg.build.parallel !== 'boolean') fail('.foundry.toml: [build] parallel must be true or false');
  cfg.dispatch = { stall_minutes: 45, ...(raw.dispatch || {}) };
  if (!(Number.isFinite(cfg.dispatch.stall_minutes) && cfg.dispatch.stall_minutes >= 0)) fail('.foundry.toml: [dispatch] stall_minutes must be a number ≥ 0 (0 = off)');
  cfg.learn = { max_kb: 12, ...(raw.learn || {}) };
  if (!(typeof cfg.learn.max_kb === 'number' && cfg.learn.max_kb > 0)) fail('.foundry.toml: [learn] max_kb must be a positive number');
  // [notify]: off by default; the dispatcher's "needs you" lines also go to your desktop and/or a command of yours.
  cfg.notify = { desktop: false, command: '', ...(raw.notify || {}) };
  if (typeof cfg.notify.desktop !== 'boolean') fail('.foundry.toml: [notify] desktop must be true or false');
  if (typeof cfg.notify.command !== 'string') fail('.foundry.toml: [notify] command must be a command string');
  // [plan]: critic = a reviewer pass on the plan before you approve it. Opt-in.
  cfg.plan = { critic: 'off', max_tasks: 10, max_lines: 0, ...(raw.plan || {}) };
  if (!['off', 'full', 'all'].includes(cfg.plan.critic)) fail('.foundry.toml: [plan] critic must be "off", "full" or "all"');
  for (const k of ['max_tasks', 'max_lines']) if (!(Number.isInteger(cfg.plan[k]) && cfg.plan[k] >= 0)) fail(`.foundry.toml: [plan] ${k} must be a whole number ≥ 0`);
  // [skills]: per role, the project's own skills the agent loads before it starts (names, as the Skill tool knows them).
  cfg.skills = { ...(raw.skills || {}) };
  for (const [k, v] of Object.entries(cfg.skills)) {
    if (!['builder', 'reviewer', 'architect', 'researcher'].includes(k)) fail(`.foundry.toml: [skills] ${k}: roles are builder, reviewer, architect, researcher`);
    if (!(Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()))) fail(`.foundry.toml: [skills] ${k} must be a list of skill names`);
  }
  // [vendors]: per role, the agent CLI that runs it (lib/agents.mjs). [codex] writable: extra sandbox folders.
  cfg.vendors = { ...(raw.vendors || {}) };
  cfg.vendors.failover ??= false;
  if (typeof cfg.vendors.failover !== 'boolean') fail('.foundry.toml: [vendors] failover must be true or false');
  cfg.vendors.handoff_kb ??= 100;
  if (!(Number.isInteger(cfg.vendors.handoff_kb) && cfg.vendors.handoff_kb >= 0)) fail('.foundry.toml: [vendors] handoff_kb must be a whole number ≥ 0');
  for (const [k, v] of Object.entries(cfg.vendors)) {
    if (['failover', 'handoff_kb'].includes(k)) continue;
    if (!['builder', 'reviewer', 'architect', 'researcher'].includes(k)) fail(`.foundry.toml: [vendors] ${k}: roles are builder, reviewer, architect, researcher`);
    if (!['claude', 'codex'].includes(v)) fail(`.foundry.toml: [vendors] ${k} must be "claude" or "codex"`);
  }
  cfg.codex = { writable: [], ...(raw.codex || {}) };
  if (!(Array.isArray(cfg.codex.writable) && cfg.codex.writable.every((x) => typeof x === 'string' && /^(\/|~\/)/.test(x)))) fail('.foundry.toml: [codex] writable must be a list of absolute or ~/ paths');
  // [autopilot]: off by default; approved specs go on to Ready and start by themselves (lib/rules.mjs).
  cfg.autopilot = { on: raw.autopilot?.on ?? false, from: raw.autopilot?.from ?? 'specced' }; // an old `until` key is ignored: autopilot always goes on to merged
  if (typeof cfg.autopilot.on !== 'boolean') fail('.foundry.toml: [autopilot] on must be true or false');
  if (!['specced', 'ready'].includes(cfg.autopilot.from)) fail('.foundry.toml: [autopilot] from must be "specced" or "ready"');
  return cfg;
}

// How to run the app for `try`: the named target (default: the first), merged over [app]; without targets, [app].
export function appTarget(cfg, name) {
  if (!cfg.app) fail('no [app] in .foundry.toml');
  const { targets = [], ...base } = cfg.app;
  if (!targets.length) {
    if (name) fail(`no [app.targets.${name}] in .foundry.toml (no targets defined)`);
    return { name: null, label: 'app', ...base };
  }
  const t = name ? targets.find((x) => x.name === name) : targets[0];
  if (!t) fail(`no target "${name}" (targets: ${targets.map((x) => x.name).join(', ')})`);
  return { ...base, ...t };
}

// How to deploy: the named target (default: the first) over [deploy]. confirm defaults to true.
export function deployTarget(cfg, name) {
  if (!cfg.deploy) fail('no [deploy] in .foundry.toml');
  const { targets = [], ...base } = cfg.deploy;
  let t = { name: null, label: 'deploy' };
  if (targets.length) t = (name ? targets.find((x) => x.name === name) : targets[0]) || fail(`no deploy target "${name}" (targets: ${targets.map((x) => x.name).join(', ')})`);
  else if (name) fail(`no [deploy.targets.${name}] in .foundry.toml (no targets defined)`);
  return { confirm: true, checks: [], ...base, ...t };
}

// This machine's address on the local network: what a phone or an Android emulator uses to reach dev servers here.
export function hostIp() {
  const nets = Object.entries(os.networkInterfaces())
    .filter(([n]) => !/^(lo|utun|bridge|docker|veth|awdl|llw|vmnet|vboxnet|tun|tap)/.test(n))
    .flatMap(([n, a]) => a.filter((x) => x.family === 'IPv4' && !x.internal).map((x) => ({ n, ip: x.address })));
  const pick = nets.find((x) => /^(en|eth|wl)/.test(x.n)) || nets[0];
  return pick ? pick.ip : '127.0.0.1';
}

// Env for a port slot ([ports]): FOUNDRY_SLOT and each NAME = base + slot × stride. No [ports] or no slot: {}.
export function slotEnv(cfg, slot) {
  if (!cfg.ports || slot == null) return {};
  const env = { FOUNDRY_SLOT: String(slot) };
  for (const [k, base] of Object.entries(cfg.ports.vars)) {
    const port = base + slot * cfg.ports.stride;
    if (port >= 65536) fail(`[ports] ${k}: slot ${slot} gives port ${port}, above 65535 (lower stride or base)`);
    env[k] = String(port);
  }
  return env;
}

// A port of the main checkout moved to a slot: a [ports] base port shifts, any other port stays.
export const slotPort = (cfg, slot, port) => (cfg.ports && slot && Object.values(cfg.ports.vars).includes(port) ? port + slot * cfg.ports.stride : port);

// Expands $NAME / ${NAME} in "KEY=value" entries, from vars.
export function expandEnv(entries = [], vars) {
  const out = {};
  for (const e of entries) {
    const i = e.indexOf('=');
    out[e.slice(0, i)] = e.slice(i + 1).replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, k) => vars[k] ?? out[k] ?? m);
  }
  return out;
}

export function runMain(main) {
  const handle = (e) => {
    if (!(e instanceof FoundryError)) throw e;
    process.stderr.write(`${path.basename(process.argv[1])}: ${e.message}\n`);
    process.exitCode = 1;
  };
  try { const r = main(); if (r && typeof r.then === 'function') r.catch(handle); } catch (e) { handle(e); }
}
