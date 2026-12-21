import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const S = path.join(import.meta.dirname, '..');

function setup(toml) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-par-'));
  const home = path.join(tmp, 'home'), repo = path.join(tmp, 'demo');
  fs.mkdirSync(repo);
  const sh = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, FOUNDRY_HOME: home } });
  sh('git', ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, '.foundry.toml'), `[checks]\ntest = "true"\n${toml}`);
  sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'x', '--allow-empty']);
  const board = (...a) => sh(path.join(S, 'board'), [...a, '--project', 'demo']);
  board('init');
  board('feature', 'add', 'f1', '--title', 'F1', '--lane', 'standard');
  board('feature', 'set', 'f1', `worktree=${repo}`, 'branch=main', 'builder=builder-f1');
  const add = (id, files, deps = []) => board('task', 'add', 'f1', id, '--title', id, '--contract', JSON.stringify({ files, depends_on: deps }));
  add('T1', ['src/a.ts', 'src/index.ts']);
  add('T2', ['src/index.ts', 'src/b.ts']); // shares index.ts with T1
  add('T3', ['src/c']);
  add('T4', ['src/c/d.ts'], ['T1']); // wave 2, alone
  const r = sh(path.join(S, 'job'), ['builder', 'build', 'f1', '--dry']);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('build job: [build] parallel splits waves into file-disjoint batches', () => {
  const job = setup('\n[build]\nparallel = true\n');
  assert.match(job, /wave 1: \[T1 ∥ T3\] → T2/);
  assert.match(job, /wave 2: T4/);
  assert.match(job, /no isolation/);
  assert.match(job, /never run git/);
});

test('build job: without [build] parallel the waves are listed as before', () => {
  const job = setup('');
  assert.match(job, /wave 1: T1, T2, T3/);
  assert.doesNotMatch(job, /∥/);
});

test('config: [build] parallel must be a boolean', () => {
  const r = spawnSync(process.execPath, ['-e', `import('${path.join(S, 'lib', 'common.mjs')}').then((m) => m.normalizeConfig({ build: { parallel: 'yes' } }))`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
});
