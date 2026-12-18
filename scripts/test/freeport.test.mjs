import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-freeport-')));
const repo = path.join(tmp, 'fp');
const env = { ...process.env, FOUNDRY_HOME: path.join(tmp, 'home'), FOUNDRY_WORKTREES: path.join(tmp, 'wts') };
delete env.FOUNDRY_AGENT;
const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const free = (args, cwd, agent) => {
  const r = spawnSync(`${S}/freeport`, args, { cwd, env: agent ? { ...env, FOUNDRY_AGENT: agent } : env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const procs = [];
// Exited (the test reaps its children, so a stopped server would otherwise linger as a zombie)? Waits up to 2 s.
const gone = (x) => new Promise((res) => {
  if (x.p.exitCode !== null || x.p.signalCode !== null) return res(true);
  const t = setTimeout(() => res(false), 2000);
  x.p.once('exit', () => { clearTimeout(t); res(true); });
});
const alive = async (x) => !(await gone(x));
after(() => procs.forEach((p) => { try { p.kill('SIGKILL'); } catch {} }));

// A server listening in dir; resolves with its port and pid.
function server(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const p = spawn(process.execPath, ['-e', 'const s=require("http").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port))'], { cwd: dir });
  procs.push(p);
  return new Promise((res) => p.stdout.once('data', (d) => res({ port: Number(String(d).trim()), pid: p.pid, p })));
}

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); g(['add', '.']); g(['commit', '-qm', 'init']);
spawnSync(`${S}/board`, ['init'], { cwd: repo, env });
for (const slug of ['own', 'other']) {
  spawnSync(`${S}/board`, ['feature', 'add', slug, '--title', slug, '--lane', 'quick'], { cwd: repo, env });
  spawnSync(`${S}/worktree`, ['create', slug], { cwd: repo, env });
}
const wt = path.join(env.FOUNDRY_WORKTREES, 'fp', 'foundry-own');

test("a builder stops its own worktree's and scratch folder's servers", async () => {
  const a = await server(path.join(wt, 'sub'));
  const b = await server(path.join(tmp, 'claude-501', wt.replace(/[^a-zA-Z0-9]/g, '-'), 'sess', 'scratchpad'));
  const r = free([String(a.port), String(b.port)], wt, 'builder-own');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`stopped ${a.port} `));
  assert.ok(await gone(a) && await gone(b));
});

test("refuses your main checkout's and another feature's servers and leaves them running", async () => {
  const main = await server(repo);
  const other = await server(path.join(env.FOUNDRY_WORKTREES, 'fp', 'foundry-other'));
  const r = free([String(main.port), String(other.port)], wt, 'builder-own');
  assert.equal(r.code, 1);
  assert.match(r.err, /main checkout/);
  assert.match(r.err, /feature other/);
  assert.ok(await alive(main) && await alive(other));
});

test('--pid, the researcher folder, the architect, and --feature for callers outside the crew', async () => {
  const research = path.join(env.FOUNDRY_HOME, 'fp', 'features', 'own', 'research');
  const a = await server(research);
  assert.equal(free(['--pid', String(a.pid)], research, 'researcher-own').code, 0);
  assert.ok(await gone(a));
  const b = await server(wt);
  assert.match(free([String(b.port)], repo).err, /which feature/);
  assert.match(free([String(b.port), '--feature', 'own'], repo, 'builder-other').err, /only stop its own/);
  assert.equal(free([String(b.port)], repo, 'architect-own').code, 0);
  const c = await server(wt);
  assert.equal(free([String(c.port), '--feature', 'own'], repo).code, 0);
  assert.ok(await gone(c));
  assert.ok(await gone(b));
  assert.match(free(['1'], wt, 'builder-own').out, /^1 free$/);
});
