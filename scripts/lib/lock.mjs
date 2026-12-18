// Machine-wide named locks in ~/.foundry/locks/<name>/ (shared by every project on this computer).
// The holder writes owner.json {pid, terminal, project, what, since}; a lock whose pid is gone is stale.
// A feature hold (`stack take`) has no pid: owner.json {hold: "<project>/<slug>", task, terminal, touched, idle_ms};
// it's stale when its terminal is gone or nothing touched it for idle_ms. Locks taken with the same `hold` pass
// through it (the feature's own checks and `locked` commands), and touch it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { foundryHome } from './common.mjs';
import { alive as terminalAlive, herdrOff } from './agents.mjs';

const dir = (name) => path.join(foundryHome(), 'locks', name.replace(/[^A-Za-z0-9._-]/g, '_'));
const lastFile = (name) => `${dir(name)}.last`;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const holdAlive = (o) => Date.now() - Date.parse(o.touched) < o.idle_ms && (!o.terminal || herdrOff() || Boolean(terminalAlive(o.terminal)));
const owner = (name) => path.join(dir(name), 'owner.json');
const touch = (name, o, extra = {}) => fs.writeFileSync(owner(name), JSON.stringify({ ...o, ...extra, touched: new Date().toISOString() }));

export function holder(name) {
  try {
    const o = JSON.parse(fs.readFileSync(owner(name), 'utf8'));
    return (o.hold ? holdAlive(o) : pidAlive(o.pid)) ? o : null;
  } catch { return null; }
}

// Returns true when taken (or already ours, or held by info.hold), false when someone else holds it.
// hold: write a feature hold instead of a pid lock (see top).
function take(name, info, hold) {
  const d = dir(name);
  fs.mkdirSync(path.dirname(d), { recursive: true });
  const rec = () => (hold
    ? { pid: null, terminal: process.env.HC_TERMINAL_ID || null, since: new Date().toISOString(), touched: new Date().toISOString(), ...info }
    : { pid: process.pid, terminal: process.env.HC_TERMINAL_ID || null, since: new Date().toISOString(), ...info });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(d);
      fs.writeFileSync(owner(name), JSON.stringify(rec()));
      return true;
    } catch {
      const h = holder(name);
      if (h && !h.hold && h.pid === process.pid) return true;
      if (h?.hold && info.hold === h.hold) { touch(name, h, hold ? { task: info.task, what: info.what } : {}); return true; }
      if (h) return false;
      // stale (or owner.json not written yet by a fresh holder: give it a moment)
      try { if (Date.now() - fs.statSync(d).mtimeMs < 2000 && !fs.existsSync(owner(name))) return false; } catch {}
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  return false;
}

export const tryLock = (name, info) => take(name, info, false);
// A feature hold: info = { hold: "<project>/<slug>", task, idle_ms, project, what }.
export const tryHold = (name, info) => take(name, info, true);

// Drops a pid lock of this process. A feature hold stays: only release() ends it.
export function unlock(name) {
  const h = holder(name);
  if (!h || (!h.hold && h.pid === process.pid)) fs.rmSync(dir(name), { recursive: true, force: true });
}

// Ends a feature hold (only for that task, when given). Returns true when it was released.
export function release(name, hold, task = null) {
  const h = holder(name);
  if (!h?.hold || h.hold !== hold || (task && h.task !== task)) return false;
  fs.rmSync(dir(name), { recursive: true, force: true });
  return true;
}

export async function waitLock(name, info, { timeoutMs = 30 * 60 * 1000, onWait, hold = false } = {}) {
  const start = Date.now();
  let told = false;
  while (!take(name, info, hold)) {
    if (!told && onWait) { onWait(holder(name)); told = true; }
    if (Date.now() - start > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return true;
}

// Who last used the stack behind a lock ("<project>/<slug>"; the app records its own).
export const lastUser = (name) => { try { return fs.readFileSync(lastFile(name), 'utf8').trim(); } catch { return null; } };
export const setLastUser = (name, key) => { fs.mkdirSync(path.dirname(lastFile(name)), { recursive: true }); fs.writeFileSync(lastFile(name), key); };

// [lock] reset: when the stack passes to another user, reset it from that user's checkout (its migrations and seed),
// so nobody works on what the previous one left. Call while holding the lock. Returns null when nothing ran.
export function resetOnHandover(cfg, key, cwd, env = process.env) {
  if (!cfg.lock.reset || lastUser(cfg.lock.name) === key) return null;
  const r = spawnSync(cfg.lock.reset, { cwd, shell: true, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 0) setLastUser(cfg.lock.name, key);
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}`.split('\n').slice(-40).join('\n') };
}
