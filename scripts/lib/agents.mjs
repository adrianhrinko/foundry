// How crew agents are launched, and the small Herdr/hc helpers shared by crew, space and try.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { foundryHome, worktreesHome, FoundryError, git } from './common.mjs';
import { isOut, other } from './vendors.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
const installed = ROOT.startsWith(path.join(os.homedir(), '.claude', 'plugins'));

export function hc(args) {
  try { return execFileSync('hc', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) {
    let msg = (e.stderr || e.message || '').trim();
    try { msg = JSON.parse(msg).error.message; } catch {}
    throw new FoundryError(`hc ${args[0]}: ${msg.split('\n')[0]}`);
  }
}
export const hcJson = ([sub, ...args]) => JSON.parse(hc([sub, '--json', ...args]));
export const alive = (t) => { try { const g = hcJson(['get', t]); return g.state === 'live' ? g : null; } catch { return null; } };

export const herdrOff = () => process.env.FOUNDRY_NO_HERDR === '1';
export function herdr(args) {
  if (herdrOff()) return null;
  const r = spawnSync('herdr-app', args, { encoding: 'utf8' });
  let j = null; try { j = JSON.parse((r.stdout || '').trim()); } catch {}
  return r.status !== 0 || !j || j.error ? null : j;
}
export const herdrSpaces = () => herdr(['ls'])?.spaces || [];

// The project's own space: the one holding the calling terminal, else by folder, else by name.
export function projectSpace(repo, spaces = herdrSpaces()) {
  const me = process.env.HC_TERMINAL_ID;
  return spaces.find((s) => me && s.folder !== undefined && s.tabs.some((tb) => tb.terminals.some((x) => x.terminal === me)) && !s.folder.startsWith(worktreesHome()))
    || spaces.find((s) => s.folder === repo) || spaces.find((s) => s.name === path.basename(repo)) || null;
}
export const spaceByFolder = (folder, spaces = herdrSpaces()) => spaces.find((s) => s.folder === folder) || null;

// crew.json: read freely; writes go through update(), which re-reads under a lock and changes only the
// entries given, so two builders starting at the same moment can't drop each other's record.
export function crewState(project) {
  const file = path.join(foundryHome(), project, 'crew.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const crew = read();
  const update = (changes) => {
    const lock = `${file}.lock`;
    for (let i = 0; ; i++) {
      try { fs.mkdirSync(lock); break; } catch {
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
        if (i > 300) throw new Error('crew.json is locked');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    try {
      const cur = read();
      for (const [k, v] of Object.entries(changes)) { if (v === null) delete cur[k]; else cur[k] = v; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(cur, null, 2) + '\n');
      fs.renameSync(`${file}.tmp`, file);
      Object.keys(crew).forEach((k) => delete crew[k]); Object.assign(crew, cur);
    } finally { fs.rmSync(lock, { recursive: true, force: true }); }
  };
  return { crew, update };
}

// A terminal name hc accepts and that can't collide with a leftover: <project>-<agent>-<random>.
export const termName = (project, agent) => `${project}-${agent}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 26) + '-' + Math.random().toString(36).slice(2, 7);

// repo: the main checkout, readable (not writable) by the crew, e.g. to compare with or copy from the base branch.
export function renderSettings(project, repo) {
  const file = path.join(foundryHome(), project, 'crew-settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, 'settings', 'crew.json'), 'utf8')
    .replaceAll('{{PLUGIN_ROOT}}', ROOT).replaceAll('{{FOUNDRY_HOME}}', foundryHome())
    .replaceAll('{{WORKTREES}}', path.join(worktreesHome(), project)).replaceAll('{{REPO}}', repo));
  return file;
}

export const roleOf = (agent) => agent.match(/^(builder|reviewer|architect|researcher)-/)?.[1] ?? agent;

// Environment for everything the crew runs (agents and the dispatcher). hc starts programs with the core's
// environment, not ours, so foundry's settings are passed explicitly. Crew commits are authored by Claude (agentArgv
// sets Codex for Codex agents).
export function crewEnv() {
  const pass = ['FOUNDRY_HOME', 'FOUNDRY_WORKTREES', 'FOUNDRY_NO_HERDR'].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
  return [...pass, 'GIT_AUTHOR_NAME=Claude', 'GIT_AUTHOR_EMAIL=noreply@anthropic.com'];
}

// [vendors] <role>: the agent CLI that runs a crew role. With failover on, the other one while it's out of credits
// (unless both are out: then the configured one, and the dispatcher holds new work).
export const configuredVendor = (cfg, role) => cfg.vendors?.[role] || 'claude';
export function vendorOf(cfg, role) {
  const v = configuredVendor(cfg, role);
  return cfg.vendors?.failover && isOut(v) && !isOut(other(v)) ? other(v) : v;
}
// [models]: a role's model on its configured vendor; on the fallback, [models] claude / codex (else the CLI's default).
const modelOf = (cfg, role, v) => (v === configuredVendor(cfg, role) ? cfg.models?.[role] : cfg.models?.[v]);

// Codex crew agents get their own CODEX_HOME per project (the user's ~/.codex stays as it is): the sandbox and
// trusted folders (settings/crew-codex.toml), the commands that ask the human (settings/crew-codex.rules) and the
// user's login (auth.json, linked). Rewritten on every launch, like crew-settings.json.
export function codexHome(project, repo, cfg) {
  const home = path.join(foundryHome(), project, 'codex-home');
  fs.mkdirSync(path.join(home, 'rules'), { recursive: true });
  const fill = (s) => s.replaceAll('{{PLUGIN_ROOT}}', ROOT).replaceAll('{{FOUNDRY_HOME}}', foundryHome())
    .replaceAll('{{WORKTREES}}', path.join(worktreesHome(), project)).replaceAll('{{REPO}}', repo);
  const writable = (cfg.codex?.writable || []).map((p) => `${JSON.stringify(p)} = "write"`).join('\n');
  fs.writeFileSync(path.join(home, 'config.toml'), fill(fs.readFileSync(path.join(ROOT, 'settings', 'crew-codex.toml'), 'utf8')).replace('{{WRITABLE}}', writable));
  fs.writeFileSync(path.join(home, 'rules', 'default.rules'), fill(fs.readFileSync(path.join(ROOT, 'settings', 'crew-codex.rules'), 'utf8')));
  const auth = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json');
  if (!fs.existsSync(auth)) throw new FoundryError(`no Codex login at ${auth}: run \`codex login\` first`);
  const link = path.join(home, 'auth.json');
  if (!fs.existsSync(link)) { fs.rmSync(link, { force: true }); fs.symlinkSync(auth, link); } // force: a dangling link
  return home;
}

// A role's instructions for a CLI without plugin agents: its agents/<role>.md body, the shared rules, the Codex note.
export function roleInstructions(role) {
  const body = fs.readFileSync(path.join(ROOT, 'agents', `${role}.md`), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  return [body.trim(), ...['crew-rules.md', 'crew-rules-codex.md'].map((f) => fs.readFileSync(path.join(ROOT, 'references', f), 'utf8').trim())].join('\n\n');
}

// argv for a crew agent. The crew can be swapped for a test double with FOUNDRY_CREW_CMD (JSON argv).
// env: extra variables for this agent (its feature's port slot).
export function agentArgv({ agent, project, repo, cfg, first, env: extra = {} }) {
  const role = roleOf(agent);
  const env = ['env', `FOUNDRY_AGENT=${agent}`, ...crewEnv(), ...Object.entries(extra).map(([k, v]) => `${k}=${v}`)];
  if (process.env.FOUNDRY_CREW_CMD) return [...env, ...JSON.parse(process.env.FOUNDRY_CREW_CMD), ...(first ? [first] : [])];
  const boot = `foundry boot: agent=${agent} project=${project} repo=${repo} board=${path.join(ROOT, 'scripts', 'board')}. Reply "ready" and wait for jobs.`;
  const vendor = vendorOf(cfg, role), model = modelOf(cfg, role, vendor);
  if (vendor === 'codex') {
    // --no-daemon: a CODEX_HOME of its own would start its own background server, which can stop the TUI on a prompt.
    return [...env, 'GIT_AUTHOR_NAME=Codex', 'GIT_AUTHOR_EMAIL=noreply@openai.com', `CODEX_HOME=${codexHome(project, repo, cfg)}`,
      'codex', '--no-daemon', '-c', `developer_instructions=${JSON.stringify(roleInstructions(role))}`,
      ...(model ? ['-m', model] : []), first || boot];
  }
  const a = [...env, 'claude', '--agent', `fy:${role}`, '--permission-mode', 'auto',
    '--settings', renderSettings(project, repo), // no --add-dir: it asks for folder trust every session; allow rules cover the worktrees
    '--append-system-prompt-file', path.join(ROOT, 'references', 'crew-rules.md')]; // the rules every role shares
  if (!installed) a.push('--plugin-dir', ROOT);
  if (model) a.push('--model', model);
  a.push(first || boot);
  return a;
}

export function label(t, project, agent) {
  hc(['label', t, `foundry.project=${project}`, `foundry.role=${roleOf(agent)}`, `foundry.agent=${agent}`]);
}

// The lead's role, always loaded in the main checkout (survives /clear and compaction, unlike skill text): a
// marked block in CLAUDE.local.md, refreshed from references/lead-role.md. Kept out of git via .git/info/exclude.
export function leadRole(repo) {
  const file = path.join(repo, 'CLAUDE.local.md');
  const start = '<!-- foundry:lead (managed by /fy:up; edit references/lead-role.md in the plugin) -->', end = '<!-- /foundry:lead -->';
  const block = `${start}\n${fs.readFileSync(path.join(ROOT, 'references', 'lead-role.md'), 'utf8').replaceAll('<plugin>', ROOT).trim()}\n${end}`;
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const re = /<!-- foundry:lead[^\n]*-->[\s\S]*?<!-- \/foundry:lead -->/;
  const next = re.test(cur) ? cur.replace(re, () => block) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${block}\n`;
  if (next !== cur) { fs.writeFileSync(file, next); console.log(`lead role ${cur.includes(start) ? 'updated' : 'written'} in CLAUDE.local.md`); }
  try { git(['check-ignore', '-q', 'CLAUDE.local.md'], repo); } catch {
    const exclude = path.join(git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo), 'info', 'exclude');
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.appendFileSync(exclude, `${fs.existsSync(exclude) && !fs.readFileSync(exclude, 'utf8').endsWith('\n') ? '\n' : ''}CLAUDE.local.md\n`);
  }
}
