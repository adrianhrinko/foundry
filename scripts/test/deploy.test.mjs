import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { normalizeConfig, parseToml, deployTarget } from '../lib/common.mjs';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-deploy-'));
const repo = path.join(tmp, 'd');
const env = { ...process.env, FOUNDRY_HOME: path.join(tmp, 'home'), FOUNDRY_WORKTREES: path.join(tmp, 'wts'), FOUNDRY_NO_HERDR: '1' };
const sh = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }; };
const g = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const list = () => JSON.parse(sh(`${S}/deploy`, ['--list']).out);
const commit = (msg) => { fs.appendFileSync(path.join(repo, 'app.txt'), `${msg}\n`); g(['commit', '-qam', msg]); return g(['rev-parse', 'HEAD']); };
const toml = (t) => fs.writeFileSync(path.join(repo, '.foundry.toml'), t);

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, '.gitignore'), '.foundry.toml\nout*\n');
fs.writeFileSync(path.join(repo, 'app.txt'), 'init\n');
g(['add', '.']); g(['commit', '-qm', 'init']);

test('config: no [deploy] = null; targets inherit [deploy]; confirm defaults to true', () => {
  assert.equal(normalizeConfig({}).deploy, null);
  const cfg = normalizeConfig(parseToml('[checks]\nbuild = "b"\n[deploy]\nrun = "d"\nchecks = ["build"]\n[deploy.targets.staging]\nconfirm = false\n[deploy.targets.prod]\nlabel = "Production"\nrun = "p"\n'));
  assert.deepEqual(deployTarget(cfg), { confirm: false, checks: ['build'], run: 'd', name: 'staging', label: 'staging' });
  assert.equal(deployTarget(cfg, 'prod').confirm, true);
  assert.equal(deployTarget(cfg, 'prod').run, 'p');
  assert.throws(() => deployTarget(cfg, 'nope'), /no deploy target "nope"/);
  assert.throws(() => normalizeConfig(parseToml('[deploy]\nrun = "d"\nchecks = ["lint"]\n')), /checks must list names from \[checks\]/);
  assert.throws(() => normalizeConfig(parseToml('[deploy]\nconfirm = "yes"\n')), /confirm must be true or false/);
});

test('without [deploy]: --list is [] and --status prints nothing', () => {
  assert.deepEqual(list(), []);
  assert.equal(sh(`${S}/deploy`, ['--status']).out, '');
});

test('deploys a commit, records it, lists only what came after', () => {
  toml('[checks]\nok = "true"\n[deploy]\nrun = "echo $SHA $TARGET $BRANCH > out-$TARGET.txt"\nchecks = ["ok"]\n[deploy.targets.prod]\nlabel = "Production"\n[deploy.targets.staging]\nconfirm = false\n');
  const a = commit('Feature A (foundry: feat-a)');
  const b = commit('direct fix');
  let prod = list().find((t) => t.name === 'prod');
  assert.equal(prod.live, null);
  assert.deepEqual(prod.commits.map((c) => c.sha), [b, a, g(['rev-parse', 'HEAD~2'])]);
  assert.equal(prod.commits[1].feature, 'feat-a');

  assert.equal(sh(`${S}/deploy`, ['prod', '--sha', a]).code, 5, 'prod asks to confirm');
  const r = sh(`${S}/deploy`, ['prod', '--sha', a, '--yes']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Run it yourself/);
  // a is not the checked-out commit → a throwaway worktree, removed afterwards
  const run = sh(`${S}/deploy-run`, ['prod', a]);
  assert.equal(run.code, 0, run.out + run.err);
  assert.match(run.out, /fresh worktree/);
  assert.equal(fs.readdirSync(path.join(tmp, 'wts', 'd')).length, 0);
  assert.equal(g(['worktree', 'list']).split('\n').length, 1);

  prod = list().find((t) => t.name === 'prod');
  assert.equal(prod.live.sha, a);
  assert.deepEqual(prod.commits.map((c) => c.sha), [b]);
  assert.match(sh(`${S}/deploy`, ['--status']).out, /^Production: .{7}, 0 min ago · 1 commit\(s\) not deployed$/m);
  assert.equal(list().find((t) => t.name === 'staging').live, null, 'per target');

  // tip of a clean main checkout → deploys right there
  const s = sh(`${S}/deploy-run`, ['staging', b]);
  assert.equal(s.code, 0, s.out + s.err);
  assert.equal(fs.readFileSync(path.join(repo, 'out-staging.txt'), 'utf8').trim(), `${b} staging main`);
});

test('a failing deploy is recorded but is not live; refuses commits off the base branch', () => {
  toml('[deploy]\nrun = "exit 3"\nconfirm = false\n');
  const r = sh(`${S}/deploy-run`, ['-', g(['rev-parse', 'HEAD'])]);
  assert.equal(r.code, 1);
  assert.match(r.out, /deploy command failed \(exit 3\)/);
  const [t] = list();
  assert.equal(t.live, null);
  assert.equal(t.last.ok, false);
  assert.match(sh(`${S}/deploy`, ['--status']).out, /never deployed · last try failed/);

  g(['switch', '-q', '-c', 'side']);
  const side = commit('side');
  g(['switch', '-q', 'main']);
  assert.match(sh(`${S}/deploy`, ['--sha', side]).err, /is not on main/);
});
