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
