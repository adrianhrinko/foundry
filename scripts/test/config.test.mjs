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

test('[autopilot] is off by default, until review; validates its values', () => {
  assert.deepEqual(normalizeConfig({}).autopilot, { on: false, until: 'review' });
  assert.equal(normalizeConfig({ autopilot: { on: true, until: 'merged' } }).autopilot.until, 'merged');
  assert.throws(() => normalizeConfig({ autopilot: { on: 'yes' } }), /autopilot\] on/);
  assert.throws(() => normalizeConfig({ autopilot: { until: 'ready' } }), /autopilot\] until/);
});
