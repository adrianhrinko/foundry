import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

import { normalizeConfig } from '../lib/common.mjs';
const S = path.join(import.meta.dirname, '..');
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-config-'));
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
const toml = path.join(repo, '.foundry.toml');
const run = (...a) => spawnSync(`${S}/config`, a, { cwd: repo, encoding: 'utf8' });

test('set keeps comments and order, appends missing sections, refuses invalid values', () => {
  fs.writeFileSync(toml, '# my project\nbase_branch = "main"  # trunk\n\n[checks]\ntest = "pnpm test"\n');
  assert.equal(run('set', 'merge.auto', 'quick').status, 0);
  assert.equal(run('set', 'base_branch', 'develop').status, 0);
  assert.equal(run('set', 'checks.lint', 'pnpm lint').status, 0);
  assert.equal(run('set', 'merge.max_lines', '200').status, 0);
  assert.equal(fs.readFileSync(toml, 'utf8'),
    '# my project\nbase_branch = "develop"  # trunk\n\n[checks]\ntest = "pnpm test"\nlint = "pnpm lint"\n\n[merge]\nauto = "quick"\nmax_lines = 200\n');
  const bad = run('set', 'merge.auto', 'sometimes');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /\[merge\] auto/);
  assert.match(fs.readFileSync(toml, 'utf8'), /auto = "quick"/, 'unchanged after a refused set');
  assert.equal(run('get', 'merge.auto').stdout.trim(), 'quick');
});

test('[plan] critic is off by default and only takes off, full or all', () => {
  fs.writeFileSync(toml, '[checks]\ntest = "true"\n');
  assert.equal(run('get', 'plan.critic').stdout.trim(), 'off');
  assert.equal(run('set', 'plan.critic', 'full').status, 0);
  assert.equal(run('get', 'plan.critic').stdout.trim(), 'full');
  const bad = run('set', 'plan.critic', 'sometimes');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /\[plan\] critic/);
});

test('[autopilot] is off by default; validates on; an old until key is ignored', () => {
  assert.deepEqual(normalizeConfig({}).autopilot, { on: false, from: 'specced' });
  assert.deepEqual(normalizeConfig({ autopilot: { on: true, until: 'review' } }).autopilot, { on: true, from: 'specced' });
  assert.deepEqual(normalizeConfig({ autopilot: { on: true, from: 'ready' } }).autopilot, { on: true, from: 'ready' });
  assert.throws(() => normalizeConfig({ autopilot: { on: 'yes' } }), /autopilot\] on/);
  assert.throws(() => normalizeConfig({ autopilot: { from: 'idea' } }), /autopilot\] from/);
});

test('preset: one choice sets merge.auto, plan.critic and autopilot; defaults not yet in the file stay out', () => {
  fs.writeFileSync(toml, '[checks]\ntest = "true"\n');
  assert.equal(run('preset', 'careful').status, 0);
  assert.equal(fs.readFileSync(toml, 'utf8'), '[checks]\ntest = "true"\n', 'careful = the defaults: nothing written');
  assert.equal(run('preset', 'hands-off').status, 0);
  assert.equal(run('get', 'autopilot.on').stdout.trim(), 'true');
  assert.equal(run('get', 'merge.auto').stdout.trim(), 'quick');
  assert.equal(run('get', 'plan.critic').stdout.trim(), 'full');
  assert.equal(run('preset', 'careful').status, 0, 'switching back resets the keys the file has');
  assert.equal(run('get', 'autopilot.on').stdout.trim(), 'false');
  assert.equal(run('get', 'merge.auto').stdout.trim(), 'never');
  assert.equal(run('get', 'plan.critic').stdout.trim(), 'off');
  assert.notEqual(run('preset', 'yolo').status, 0);
});

test('verify --main runs every check once in the main checkout and fails on a broken one', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-home-'));
  fs.writeFileSync(toml, '[checks]\nlint = "true"\ntest = "exit 3"\n');
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: repo });
  const r = spawnSync(`${S}/verify`, ['--main'], { cwd: repo, encoding: 'utf8', env: { ...process.env, FOUNDRY_HOME: home } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /verify main: fail \(lint ✓ test ✗\)/);
  assert.match(r.stderr, /test: ✗ \(exit 3\)/);
  assert.ok(fs.existsSync(path.join(home, path.basename(repo), 'setup', 'evidence.md')));
});
