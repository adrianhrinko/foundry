import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-merge-'));
const repo = path.join(tmp, 'm');
const env = { ...process.env, FOUNDRY_HOME: path.join(tmp, 'home'), FOUNDRY_WORKTREES: path.join(tmp, 'wts') };
const sh = (cmd, args, cwd = repo) => { const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }; };
const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const board = () => JSON.parse(fs.readFileSync(path.join(env.FOUNDRY_HOME, 'm', 'board.json'), 'utf8'));
const inbox = () => fs.readFileSync(path.join(env.FOUNDRY_HOME, 'm', 'inbox.jsonl'), 'utf8');

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, 'app.txt'), 'one\n');
g(['add', '.']); g(['commit', '-qm', 'init']);
sh(`${S}/board`, ['init']);

function feature(slug, content) {
  sh(`${S}/board`, ['feature', 'add', slug, '--title', `Feature ${slug}`, '--lane', 'quick']);
  const wt = sh(`${S}/worktree`, ['create', slug]).out;
  fs.writeFileSync(path.join(wt, 'app.txt'), content);
  g(['commit', '-qam', `${slug} change`], wt);
  sh(`${S}/board`, ['feature', 'set', slug, 'state=review']);
  return wt;
}

test('refuses when not in review, or the main checkout is on another branch', () => {
  feature('early', 'early\n');
  sh(`${S}/board`, ['feature', 'set', 'early', 'state=building']);
  assert.match(sh(`${S}/merge`, ['early']).err, /is building, not ready/);
  sh(`${S}/board`, ['feature', 'set', 'early', 'state=review']);
  g(['switch', '-q', '-c', 'elsewhere']);
  assert.match(sh(`${S}/merge`, ['early']).err, /main checkout is on "elsewhere"/);
  g(['switch', '-q', 'main']);
});

test('merges with the summary as message and reports merged', () => {
  const r = sh(`${S}/merge`, ['early']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /merged early into main/);
  assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'early\n');
  assert.match(g(['log', '-1', '--format=%B']), /Feature early \(foundry: early\)[\s\S]*## Feature early/);
  assert.match(inbox(), /"merged early"/);
});

test('a conflict aborts cleanly and sends the feature back to sync', () => {
  feature('clash', 'clash\n');   // branched before? no: from main after "early" → edit same line again
  fs.writeFileSync(path.join(repo, 'app.txt'), 'main moved on\n');
  g(['commit', '-qam', 'main moves']);
  const before = g(['rev-parse', 'HEAD']);
  const r = sh(`${S}/merge`, ['clash']);
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.out, /conflicts with main in: app\.txt/);
  assert.equal(g(['rev-parse', 'HEAD']), before, 'nothing merged');
  assert.equal(g(['status', '--porcelain']), '', 'no half-merge left behind');
  assert.match(inbox(), /"conflict clash"/);
});

test('your uncommitted changes in the way → refuses, keeps them', () => {
  feature('tidy', 'main moved on\ntidy\n');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'my local edit\n');
  const r = sh(`${S}/merge`, ['tidy']);
  assert.equal(r.code, 3, r.out + r.err);
  assert.match(r.out, /not merged/);
  assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'my local edit\n', 'your edit untouched');
  assert.equal(board().features.tidy.state, 'review');
});

test('--auto notes the policy in the commit; undo reverts and puts it back in Ideas', () => {
  g(['checkout', '-q', '--', '.']);   // drop the local edit from the previous test
  sh(`${S}/board`, ['feature', 'set', 'tidy', 'state=done']);
  feature('auto', 'main moved on\nauto\n');
  const r = sh(`${S}/merge`, ['auto', '--auto']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(g(['log', '-1', '--format=%B']), /Auto-merged by foundry under the \[merge\] policy/);
  assert.match(inbox(), /"from":"dispatcher","line":"merged auto"/);
  sh(`${S}/board`, ['feature', 'set', 'auto', 'state=done']);
  const u = sh(`${S}/undo`, ['auto']);
  assert.equal(u.code, 0, u.out + u.err);
  assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'main moved on\n');
  assert.equal(board().features.auto.state, 'idea');
  assert.match(g(['log', '-1', '--format=%s']), /Revert/);
});

test('[merge] verify: checks run on the merged result first; a failure leaves the base branch alone', () => {
  const toml = path.join(repo, '.foundry.toml');
  fs.writeFileSync(toml, '[checks]\ntest = "! grep -q broken app.txt"\n\n[merge]\nverify = true\n');
  try {
    feature('mvgood', 'fine\n');
    const ok = sh(`${S}/merge`, ['mvgood']);
    assert.equal(ok.code, 0, ok.out + ok.err);
    assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'fine\n');
    assert.match(g(['log', '-1', '--format=%B']), /Feature mvgood \(foundry: mvgood\)/, 'the same merge commit as without verify');
    assert.equal(g(['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').length, 3, 'a --no-ff merge commit');
    sh(`${S}/board`, ['feature', 'set', 'mvgood', 'state=done']);

    feature('mvbad', 'broken\n');
    const before = g(['rev-parse', 'HEAD']);
    const bad = sh(`${S}/merge`, ['mvbad']);
    assert.equal(bad.code, 4, bad.out + bad.err);
    assert.match(bad.out, /merged result fails its checks.*stays in review/);
    assert.equal(g(['rev-parse', 'HEAD']), before, 'base branch unchanged');
    assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'fine\n');
    assert.equal(board().features.mvbad.state, 'review');
    assert.match(inbox(), /"mergefail mvbad \S+merge-verify\/evidence\.md"/);
    const ev = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'm', 'features', 'mvbad', 'runs', 'merge-verify', 'evidence.md'), 'utf8');
    assert.match(ev, /# Merge check · mvbad into main[\s\S]*result: fail/);
    assert.ok(!g(['worktree', 'list']).includes('foundry-merge-mvbad'),'throwaway worktree removed');
    assert.ok(!fs.existsSync(path.join(env.FOUNDRY_HOME, 'm', 'merge-mvbad.json')), 'progress file removed');
    // A merge of it already running (lock held by a live pid): a second one refuses instead of removing its worktree.
    const lockDir = path.join(env.FOUNDRY_HOME, 'locks', 'merge-m-mvbad');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid }));
    const busy = sh(`${S}/merge`, ['mvbad']);
    fs.rmSync(lockDir, { recursive: true });
    assert.equal(busy.code, 1);
    assert.match(busy.err, /a merge of mvbad is already running/);
  } finally { fs.rmSync(toml); }
});

test('dependencies: start refuses or asks, stacks on a predecessor in review, merge keeps the order', () => {
  const B = (...a) => sh(`${S}/board`, a);
  B('feature', 'add', 'idea1', '--title', 'Idea');
  feature('base1', 'base1\n');
  B('feature', 'add', 'later', '--title', 'Later', '--after', 'base1,idea1', '--state', 'ready');
  B('task', 'add', 'later', 'T1', '--title', 't');
  assert.match(sh(`${S}/start`, ['later', '--force']).err, /can't start yet: it comes after idea1 \(idea\)/, 'hard: --force does not help');
  B('feature', 'set', 'later', 'after=base1');
  const ask = sh(`${S}/start`, ['later']);
  assert.equal(ask.code, 3);
  assert.match(ask.out, /builds on base1, which is in review/);
  assert.match(sh(`${S}/start`, ['later', '--force']).out, /later queued \(position \d+\), on top of base1/);
  assert.equal(board().features.later.stacked_on, 'base1');

  const wt = sh(`${S}/worktree`, ['create', 'later']).out;
  assert.equal(fs.readFileSync(path.join(wt, 'app.txt'), 'utf8'), 'base1\n', 'branched from base1, not main');
  fs.writeFileSync(path.join(wt, 'later.txt'), 'x\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'later'], wt);
  B('feature', 'set', 'later', 'state=review');
  assert.match(sh(`${S}/merge`, ['later']).err, /later comes after base1 \(review\): merge that first/);
  assert.equal(sh(`${S}/merge`, ['base1']).code, 0);
  B('feature', 'set', 'base1', 'state=done'); // the dispatcher does this on "merged base1"
  assert.equal(sh(`${S}/merge`, ['later']).code, 0);
  assert.ok(fs.existsSync(path.join(repo, 'later.txt')));
});
