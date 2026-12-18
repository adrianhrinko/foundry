import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { normalizeConfig, parseToml } from '../lib/common.mjs';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-stack-'));
const repo = path.join(tmp, 'svc');
const home = path.join(tmp, 'home');
const resets = path.join(tmp, 'resets.log');
const env = { ...process.env, FOUNDRY_HOME: home, FOUNDRY_WORKTREES: path.join(tmp, 'wts'), FOUNDRY_NO_HERDR: '1', HC_TERMINAL_ID: '' };
const sh = (cmd, args, { cwd = repo, agent } = {}) => {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...(agent && { FOUNDRY_AGENT: agent }) }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const owner = () => path.join(home, 'locks', 'db', 'owner.json');
const resetDirs = () => (fs.existsSync(resets) ? fs.readFileSync(resets, 'utf8').trim().split('\n').map((p) => path.basename(p)) : []);

test('[lock] reset / idle_minutes: defaults and validation', () => {
  const c = normalizeConfig(parseToml('[lock]\nname = "db"\n'));
  assert.deepEqual([c.lock.reset, c.lock.idle_minutes], ['', 15]);
  assert.throws(() => normalizeConfig(parseToml('[lock]\nname = "db"\nidle_minutes = 0\n')), /idle_minutes/);
  assert.throws(() => normalizeConfig(parseToml('[lock]\nname = "db"\nreset = 3\n')), /reset/);
});

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, '.foundry.toml'),
  `[checks]\nbuild = "true"\n[lock]\nname = "db"\nacceptance = ["db:test"]\nreset = "pwd >> ${resets}"\n`);
g(['add', '.']); g(['commit', '-qm', 'init']);
sh(`${S}/board`, ['init']);
const wt = {};
for (const s of ['a', 'b']) {
  sh(`${S}/board`, ['feature', 'add', s, '--title', s]);
  for (const t of ['T1', 'T2']) sh(`${S}/board`, ['task', 'add', s, t, '--title', t, '--contract', JSON.stringify({ acceptance: ['echo db:test'] })]);
  assert.equal(sh(`${S}/worktree`, ['create', s]).code, 0);
  wt[s] = sh(`${S}/worktree`, ['path', s]).out.trim();
  fs.writeFileSync(path.join(wt[s], `${s}.txt`), s); g(['add', '.'], wt[s]); g(['commit', '-qm', s], wt[s]);
}

test('a hold keeps other features off the stack until its task check ends it; reset runs on hand-over only', () => {
  const a = sh(`${S}/stack`, ['take', 'T1'], { cwd: wt.a, agent: 'builder-a' });
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /holding "db" for a T1 \(stack reset/);
  assert.deepEqual(resetDirs(), ['foundry-a']);
  assert.match(sh(`${S}/stack`, ['take', 'T1'], { cwd: wt.a, agent: 'builder-a' }).out, /holding "db" for a T1\. /, 'retake: no second reset');
  assert.deepEqual(resetDirs(), ['foundry-a']);

  const b = sh(`${S}/stack`, ['take', 'T1', '--wait', '0'], { cwd: wt.b, agent: 'builder-b' });
  assert.equal(b.code, 2, b.out);
  assert.match(b.out, /busy: "db" is still held by svc\/a/);
  assert.equal(sh(`${S}/locked`, ['echo db:test'], { cwd: wt.a, agent: 'builder-a' }).code, 0, 'own locked command passes through the hold');

  assert.equal(sh(`${S}/check`, ['a', 'T2'], { cwd: wt.a }).code, 0, "a's other task's check passes through");
  assert.ok(fs.existsSync(owner()), 'a check of another task keeps the hold');
  const c = sh(`${S}/check`, ['a', 'T1'], { cwd: wt.a });
  assert.equal(c.code, 0, c.out);
  assert.ok(!fs.existsSync(owner()), "T1's check ends T1's hold");

  assert.equal(sh(`${S}/stack`, ['take', 'T1', '--wait', '0'], { cwd: wt.b, agent: 'builder-b' }).code, 0);
  assert.deepEqual(resetDirs(), ['foundry-a', 'foundry-b'], "reset in b's worktree when the stack passes to b");
  assert.match(sh(`${S}/stack`, ['status']).out, /held by svc\/b \(builder-b T1\)/);
  assert.match(sh(`${S}/stack`, ['release', 'T1'], { agent: 'builder-a' }).out, /a doesn't hold/);
  assert.match(sh(`${S}/stack`, ['release'], { agent: 'builder-b' }).out, /released "db"/);
});

test('an untouched hold goes stale after idle_minutes; a builder may only hold for its own feature', () => {
  assert.equal(sh(`${S}/stack`, ['take', 'T1'], { cwd: wt.b, agent: 'builder-b' }).code, 0);
  const o = JSON.parse(fs.readFileSync(owner(), 'utf8'));
  fs.writeFileSync(owner(), JSON.stringify({ ...o, touched: new Date(Date.now() - 16 * 60 * 1000).toISOString() }));
  assert.equal(sh(`${S}/stack`, ['take', 'T2', '--wait', '0'], { cwd: wt.a, agent: 'builder-a' }).code, 0, 'stale hold taken over');
  assert.equal(sh(`${S}/stack`, ['take', 'T1', '--feature', 'b'], { agent: 'builder-a' }).code, 1);
  sh(`${S}/stack`, ['release'], { agent: 'builder-a' });
});

test('a failing reset fails the take and drops the hold', () => {
  const toml = path.join(repo, '.foundry.toml');
  fs.writeFileSync(toml, '[checks]\nbuild = "true"\n[lock]\nname = "db"\nacceptance = ["db:test"]\nreset = "echo boom; exit 4"\n');
  try {
    const r = sh(`${S}/stack`, ['take', 'T1'], { cwd: wt.b, agent: 'builder-b' });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /boom[\s\S]*reset failed \(exit 4\)/);
    assert.ok(!fs.existsSync(owner()));
  } finally { g(['checkout', '.foundry.toml']); }
});
