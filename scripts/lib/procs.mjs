// Process helpers for the app tab (macOS/Linux: ps + lsof).
//   listening(ports) → [{port, pid, cmd}]   who listens on these TCP ports
//   procTable()      → Map pid → {ppid, cmd}
//   cwdOf(pid)       → the folder a process runs in
//   stopAll(pids)    → stops processes gracefully: parents first (they shut their children down, e.g. an
//                      emulator CLI exporting its data), then whatever is left; SIGKILL as a last resort
import { execFileSync } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function procTable() {
  const t = new Map();
  let out = '';
  try { out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 16 << 20 }); } catch { return t; }
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) t.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
  }
  return t;
}

// All descendants of root (not root itself).
export function descendants(root, table = procTable()) {
  const out = [];
  const walk = (p) => { for (const [pid, x] of table) if (x.ppid === p) { out.push(pid); walk(pid); } };
  walk(root);
  return out;
}

export function listening(ports) {
  if (!ports?.length) return [];
  let out = '';
  try { out = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { out = e.stdout || ''; }
  const want = new Set(ports.map(Number));
  const seen = new Map();
  let pid = 0, cmd = '';
  for (const line of out.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'c') cmd = line.slice(1);
    else if (line[0] === 'n') {
      const port = Number(line.slice(line.lastIndexOf(':') + 1));
      if (want.has(port) && !seen.has(`${port}/${pid}`)) seen.set(`${port}/${pid}`, { port, pid, cmd });
    }
  }
  return [...seen.values()];
}

// The folder a process runs in (null if it's gone or not ours to inspect).
export function cwdOf(pid) {
  let out = '';
  try { out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { out = e.stdout || ''; }
  return out.split('\n').find((l) => l[0] === 'n')?.slice(1) || null;
}

async function waitGone(pids, ms) {
  for (let t = 0; t < ms && pids.some(alive); t += 250) await sleep(250);
  return pids.filter(alive);
}

export async function stopAll(pids, { graceMs = 15000 } = {}) {
  pids = [...new Set(pids)].filter((p) => p !== process.pid && alive(p));
  if (!pids.length) return [];
  const table = procTable();
  const parents = pids.filter((p) => pids.some((c) => table.get(c)?.ppid === p));
  const kill = (ps, sig) => ps.forEach((p) => { try { process.kill(p, sig); } catch {} });
  if (parents.length) { kill(parents, 'SIGTERM'); await waitGone(pids, graceMs); }
  let left = pids.filter(alive);
  kill(left, 'SIGTERM');
  left = await waitGone(left, 3000);
  kill(left, 'SIGKILL');
  return pids;
}
