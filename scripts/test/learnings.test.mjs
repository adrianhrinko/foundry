import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { filterLearnings, parseLearnings } from '../lib/learnings.mjs';
import { normalizeConfig } from '../lib/common.mjs';

const FILE = `# demo learnings

- **What**: untagged, applies everywhere · **Why**: … · **Prevention**: …
- [paths: apps/functions/**, **/*.rules] **What**: functions and rules
  continued on a second line
- [paths: src/ui] **What**: a plain directory
`;

test('parse: scope tags, untagged entries, continuation lines', () => {
  const { head, entries } = parseLearnings(FILE);
  assert.equal(head[0], '# demo learnings');
  assert.deepEqual(entries.map((e) => e.paths), [[], ['apps/functions/**', '**/*.rules'], ['src/ui']]);
  assert.match(entries[1].lines.join('\n'), /second line/);
});

test('filter: untagged always; tagged only when a glob matches a file', () => {
  const r = filterLearnings(FILE, ['apps/functions/src/feed.ts']);
  assert.equal(r.kept, 2);
  assert.match(r.text, /untagged/);
  assert.match(r.text, /functions and rules\n  continued/);
  assert.doesNotMatch(r.text, /plain directory/);
  assert.match(r.text, /^# demo learnings/);
  assert.equal(filterLearnings(FILE, ['firestore.rules']).kept, 2);
  assert.equal(filterLearnings(FILE, ['src/ui/Button.tsx']).kept, 2); // a plain directory glob covers its files
  assert.equal(filterLearnings(FILE, ['README.md']).kept, 1);
});

test('filter: a directory scope ("apps/functions/") matches globs inside it', () => {
  assert.equal(filterLearnings(FILE, ['apps/functions/']).kept, 2);
  assert.equal(filterLearnings(FILE, ['src/']).kept, 2);
});

test('filter: no files (plan, research) keeps everything', () => {
  assert.equal(filterLearnings(FILE, null).kept, 3);
  assert.equal(filterLearnings(FILE, []).total, 3);
});

test('[learn] max_kb: default 12, must be a positive number', () => {
  assert.equal(normalizeConfig({}).learn.max_kb, 12);
  assert.equal(normalizeConfig({ learn: { max_kb: 20 } }).learn.max_kb, 20);
  const r = spawnSync(process.execPath, ['-e', `import('${path.join(import.meta.dirname, '..', 'lib', 'common.mjs')}').then((m) => m.normalizeConfig({ learn: { max_kb: 'x' } }))`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
});

test('job: a build job gets only the learnings for its tasks\' files; learn sorts lessons and states the cap', () => {
  const S = path.join(import.meta.dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-learn-'));
  const home = path.join(tmp, 'home'), repo = path.join(tmp, 'demo');
  fs.mkdirSync(repo);
  const sh = (cmd, args, cwd = repo) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, FOUNDRY_HOME: home } });
  sh('git', ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, '.foundry.toml'), '[checks]\ntest = "true"\n');
  sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'x', '--allow-empty']);
  const board = (...a) => sh(path.join(S, 'board'), [...a, '--project', 'demo']);
  board('init');
  board('feature', 'add', 'f1', '--title', 'F1', '--lane', 'standard');
  board('feature', 'set', 'f1', `worktree=${repo}`, 'branch=main', 'builder=builder-f1');
  board('task', 'add', 'f1', 'T1', '--title', 't', '--contract', '{"files":["apps/functions/src/a.ts"]}');
  fs.writeFileSync(path.join(home, 'demo', 'learnings.md'), FILE);

  const build = sh(path.join(S, 'job'), ['builder', 'build', 'f1', '--write-only']);
  assert.equal(build.status, 0, build.stderr);
  const job = fs.readFileSync(build.stdout.trim(), 'utf8');
  const mine = path.join(home, 'demo', 'features', 'f1', 'runs', 'learnings-builder.md');
  assert.match(job, new RegExp(`learnings: ${mine} \\(2 of 3`));
  assert.match(job, /all learnings: .*learnings\.md/);
  assert.doesNotMatch(fs.readFileSync(mine, 'utf8'), /plain directory/);

  const plan = sh(path.join(S, 'job'), ['architect', 'plan', 'f1', '--dry']).stdout;
  assert.match(plan, /learnings: .*demo\/learnings\.md \(past mistakes/);

  const learn = sh(path.join(S, 'job'), ['architect', 'learn', 'f1', '--dry']).stdout;
  assert.match(learn, /foundry-feedback\.md/);
  assert.match(learn, /feature add/);
  assert.match(learn, /\[paths: glob, glob\]/);
  assert.match(learn, /under 12 KB \(now 1 KB\)/);
});

test('job: docs/foundry/project.md (the project brief) goes into plan, build and review jobs, not fix', () => {
  const S = path.join(import.meta.dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-brief-'));
  const home = path.join(tmp, 'home'), repo = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(repo, 'docs', 'foundry'), { recursive: true });
  const sh = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, FOUNDRY_HOME: home } });
  sh('git', ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, '.foundry.toml'), '[checks]\ntest = "true"\n');
  sh(path.join(S, 'board'), ['init', '--project', 'demo']);
  sh(path.join(S, 'board'), ['feature', 'add', 'f1', '--title', 'F1', '--lane', 'standard', '--project', 'demo']);
  sh(path.join(S, 'board'), ['feature', 'set', 'f1', `worktree=${repo}`, 'branch=main', 'builder=builder-f1', '--project', 'demo']);
  const job = (...a) => sh(path.join(S, 'job'), [...a, '--dry']).stdout;
  assert.doesNotMatch(job('architect', 'plan', 'f1'), /project:/, 'no brief, no line');
  fs.writeFileSync(path.join(repo, 'docs', 'foundry', 'project.md'), '# Demo\n');
  for (const j of [job('architect', 'plan', 'f1'), job('builder', 'build', 'f1'), job('reviewer', 'review', 'f1')]) {
    assert.match(j, /project: .*docs\/foundry\/project\.md \(what we build/);
  }
  assert.doesNotMatch(job('builder', 'fix', 'f1', '--inputs', 'x.md'), /project:/);
});
