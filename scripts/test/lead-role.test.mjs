import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { leadRole } from '../lib/agents.mjs';

const repo = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fy-lead-'));
  execFileSync('git', ['init', '-q', d]);
  return d;
};
const read = (d) => fs.readFileSync(path.join(d, 'CLAUDE.local.md'), 'utf8');
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { fn(); } finally { console.log = l; } };

test('writes the block once, keeps the user\'s own notes, and keeps the file out of git', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'CLAUDE.local.md'), '# my notes\nkeep me\n');
  quiet(() => leadRole(d));
  quiet(() => leadRole(d));
  const t = read(d);
  assert.match(t, /^# my notes\nkeep me\n\n<!-- foundry:lead/);
  assert.equal(t.match(/<!-- foundry:lead/g).length, 1);
  assert.match(t, /Never change code yourself/);
  assert.doesNotMatch(t, /<plugin>/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: d, encoding: 'utf8' }), '');
  assert.equal(fs.readFileSync(path.join(d, '.git', 'info', 'exclude'), 'utf8').match(/CLAUDE\.local\.md/g).length, 1);
});

test('replaces a stale block in place', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'CLAUDE.local.md'), 'a\n<!-- foundry:lead old -->\nold text\n<!-- /foundry:lead -->\nb\n');
  quiet(() => leadRole(d));
  const t = read(d);
  assert.match(t, /^a\n<!-- foundry:lead \(managed/);
  assert.match(t, /<!-- \/foundry:lead -->\nb\n$/);
  assert.doesNotMatch(t, /old text/);
});
