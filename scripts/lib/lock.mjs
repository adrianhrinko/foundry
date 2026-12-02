// Machine-wide named locks in ~/.foundry/locks/<name>/ (shared by every project on this computer).
// The holder writes owner.json {pid, terminal, project, what, since}; a lock whose pid is gone is stale.
import fs from 'node:fs';
import path from 'node:path';
import { foundryHome } from './common.mjs';

const dir = (name) => path.join(foundryHome(), 'locks', name.replace(/[^A-Za-z0-9._-]/g, '_'));
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function holder(name) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir(name), 'owner.json'), 'utf8'));
    return pidAlive(o.pid) ? o : null;
  } catch { return null; }
}

// Returns true when taken (or already ours), false when someone else holds it.
export function tryLock(name, info) {
  const d = dir(name);
  fs.mkdirSync(path.dirname(d), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'owner.json'), JSON.stringify({ pid: process.pid, terminal: process.env.HC_TERMINAL_ID || null, since: new Date().toISOString(), ...info }));
      return true;
    } catch {
      const h = holder(name);
      if (h?.pid === process.pid) return true;
      if (h) return false;
      // stale (or owner.json not written yet by a fresh holder: give it a moment)
      try { if (Date.now() - fs.statSync(d).mtimeMs < 2000 && !fs.existsSync(path.join(d, 'owner.json'))) return false; } catch {}
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  return false;
}

export function unlock(name) {
  const h = holder(name);
  if (!h || h.pid === process.pid) fs.rmSync(dir(name), { recursive: true, force: true });
}

export async function waitLock(name, info, { timeoutMs = 30 * 60 * 1000, onWait } = {}) {
  const start = Date.now();
  let told = false;
  while (!tryLock(name, info)) {
    if (!told && onWait) { onWait(holder(name)); told = true; }
    if (Date.now() - start > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return true;
}
