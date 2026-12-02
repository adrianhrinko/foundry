// How crew agents are launched, and the small Herdr/hc helpers shared by crew, space and try.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { foundryHome, worktreesHome, FoundryError } from './common.mjs';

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

export function renderSettings(project) {
  const file = path.join(foundryHome(), project, 'crew-settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, 'settings', 'crew.json'), 'utf8')
    .replaceAll('{{PLUGIN_ROOT}}', ROOT).replaceAll('{{FOUNDRY_HOME}}', foundryHome())
    .replaceAll('{{WORKTREES}}', path.join(worktreesHome(), project)));
  return file;
}

export const roleOf = (agent) => (agent.startsWith('builder-') ? 'builder' : agent);

// Environment for everything the crew runs (agents and the dispatcher). hc starts programs with the core's
// environment, not ours, so foundry's settings are passed explicitly. With a GitHub App set up, `gh` and git
// pushes act as the app (bin/gh, scripts/git-credential); commits are authored by Claude either way.
export function crewEnv() {
  const pass = ['FOUNDRY_HOME', 'FOUNDRY_WORKTREES', 'FOUNDRY_NO_HERDR'].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
  const out = [...pass, `PATH=${path.join(ROOT, 'bin')}:${process.env.PATH}`, 'GIT_AUTHOR_NAME=Claude', 'GIT_AUTHOR_EMAIL=noreply@anthropic.com'];
  let app = null;
  try { app = JSON.parse(fs.readFileSync(path.join(foundryHome(), 'github-app', 'app.json'), 'utf8')); } catch {}
  if (app?.bot_id) out.push(`GIT_COMMITTER_NAME=${app.slug}[bot]`, `GIT_COMMITTER_EMAIL=${app.bot_id}+${app.slug}[bot]@users.noreply.github.com`);
  if (app) {
    out.push('GIT_CONFIG_COUNT=3', 'GIT_CONFIG_KEY_0=credential.helper', 'GIT_CONFIG_VALUE_0=',
      'GIT_CONFIG_KEY_1=credential.helper', `GIT_CONFIG_VALUE_1=!${path.join(ROOT, 'scripts', 'git-credential')}`,
      'GIT_CONFIG_KEY_2=credential.useHttpPath', 'GIT_CONFIG_VALUE_2=true');
  }
  return out;
}

// argv for a crew agent. Builders can be swapped for a test double with FOUNDRY_BUILDER_CMD (JSON argv).
export function agentArgv({ agent, project, repo, cfg, first }) {
  const role = roleOf(agent);
  const env = ['env', `FOUNDRY_AGENT=${agent}`, ...crewEnv()];
  if (role === 'builder' && process.env.FOUNDRY_BUILDER_CMD) return [...env, ...JSON.parse(process.env.FOUNDRY_BUILDER_CMD), ...(first ? [first] : [])];
  const a = [...env, 'claude', '--agent', `foundry:${role}`, '--permission-mode', 'auto',
    '--settings', renderSettings(project)]; // no --add-dir: it asks for folder trust every session; allow rules cover the worktrees
  if (!installed) a.push('--plugin-dir', ROOT);
  if (cfg.models?.[role]) a.push('--model', cfg.models[role]);
  a.push(first || `foundry boot: agent=${agent} project=${project} repo=${repo} board=${path.join(ROOT, 'scripts', 'board')}. Reply "ready" and wait for jobs.`);
  return a;
}

export function label(t, project, agent) {
  hc(['label', t, `foundry.project=${project}`, `foundry.role=${roleOf(agent)}`, `foundry.agent=${agent}`]);
}
