import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-handoff-'));
process.env.FOUNDRY_HOME = path.join(tmp, 'home');
process.env.CLAUDE_PROJECTS_DIR = path.join(tmp, 'claude-projects');
const { handoff } = await import('../lib/handoff.mjs');
const { normalizeConfig, parseToml } = await import('../lib/common.mjs');

// a worktree with one commit and one uncommitted file
const wt = path.join(tmp, 'wt', 'feat');
fs.mkdirSync(wt, { recursive: true });
const g = (...a) => execFileSync('git', a, { cwd: wt, stdio: 'pipe' });
g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
fs.writeFileSync(path.join(wt, 'a.ts'), 'a'); g('add', '-A'); g('commit', '-qm', 'T1: store');
fs.writeFileSync(path.join(wt, 'b.ts'), 'b');

const claudeDir = path.join(process.env.CLAUDE_PROJECTS_DIR, wt.replace(/[^A-Za-z0-9]/g, '-'));
fs.mkdirSync(claudeDir, { recursive: true });
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const say = (text, extra = {}) => ({ type: 'assistant', ...extra, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const use = (id, name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, is_error = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const write = (file, entries) => fs.writeFileSync(path.join(claudeDir, file), `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`);

test('claude: the current job only, its messages, commands with output, edits, todos, where it stopped, the worktree', () => {
  write('s1.jsonl', [
    user('job /h/jobs/01-builder-feat-build.md'), say('Old job work.'), use('t0', 'Bash', { command: 'echo old' }), result('t0', 'old'),
    user('<hc from="t1">job /h/jobs/02-builder-feat-fix.md</hc>'),
    say('Fixing the review findings.'),
    use('t1', 'Bash', { command: 'pnpm test' }), result('t1', 'Tests 3 failed', true),
    use('t2', 'Edit', { file_path: '/wt/src/store.ts', old_string: 'x', new_string: 'y' }), result('t2', 'ok'),
    use('t3', 'Read', { file_path: '/wt/src/api.ts' }), result('t3', 'SECRET FILE BODY'),
    use('t4', 'TodoWrite', { todos: [{ content: 'fix store', status: 'completed' }, { content: 'fix api', status: 'in_progress' }] }),
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'subagent chatter' }] } },
    say('Store fixed; now the api.'),
    say("You've hit your 5-hour limit · resets 7pm (Europe/Warsaw)", { isApiErrorMessage: true, error: 'rate_limit' }),
  ]);
  const h = handoff('claude', { cwd: wt, project: 'demo', agent: 'builder-feat' });
  assert.match(h, /## Job\n<hc from="t1">job \/h\/jobs\/02-builder-feat-fix.md/);
  assert.ok(!h.includes('Old job work') && !h.includes('echo old'), 'earlier jobs are left out');
  assert.match(h, /\$ pnpm test\n\n  ```\n  \[error\] Tests 3 failed/);
  assert.match(h, /## Files it edited\n- \/wt\/src\/store.ts/);
  assert.match(h, /## Files it read\n- \/wt\/src\/api.ts/);
  assert.ok(!h.includes('SECRET FILE BODY'), 'file contents are not copied');
  assert.match(h, /## Its todo list \(last\)\n- \[x\] fix store\n- \[~\] fix api/);
  assert.match(h, /## Its last message\nStore fixed; now the api./);
  assert.match(h, /## Where it stopped\nYou've hit your 5-hour limit/);
  assert.match(h, /## The worktree now\nUncommitted \(1\):\n    \?\? b.ts\nLast commits:\n    \w+ T1: store/);
  assert.ok(!h.includes('subagent chatter'));
});

test('claude: the agent\'s own session, not another one in the same folder; nothing done → no handoff; 0 = off', () => {
  write('s2.jsonl', [user('job /h/jobs/09-reviewer-feat-review.md'), say('Reviewing.')]);
  fs.utimesSync(path.join(claudeDir, 's2.jsonl'), new Date(), new Date(Date.now() + 5000));
  assert.match(handoff('claude', { cwd: wt, project: 'demo', agent: 'builder-feat' }), /02-builder-feat-fix/, 'the newest session that mentions it');
  assert.equal(handoff('claude', { cwd: wt, project: 'demo', agent: 'builder-feat', maxKb: 0 }), null);
  write('s3.jsonl', [user('job /h/jobs/03-architect-feat-plan.md'), say("You've hit your weekly limit", { isApiErrorMessage: true })]);
  assert.equal(handoff('claude', { cwd: wt, project: 'demo', agent: 'architect-feat' }), null, 'it stopped on its first request');
  assert.equal(handoff('claude', { cwd: wt, project: 'demo', agent: 'researcher-nobody' }), null);
});

test('size cap: newest steps in full, older ones without output, the rest left out (and said so)', () => {
  const steps = [];
  for (let i = 0; i < 400; i++) steps.push(use(`c${i}`, 'Bash', { command: `step ${i}` }), result(`c${i}`, `output ${i} `.repeat(60)));
  write('big.jsonl', [user('job /h/jobs/04-builder-big-build.md'), ...steps, say('Halfway.')]);
  fs.utimesSync(path.join(claudeDir, 'big.jsonl'), new Date(), new Date(Date.now() + 10000));
  const h = handoff('claude', { cwd: wt, project: 'demo', agent: 'builder-big', maxKb: 9 });
  assert.ok(Buffer.byteLength(h) <= 9 * 1024 + 200, `${Buffer.byteLength(h)} bytes`);
  assert.match(h, /earlier step\(s\) left out \(handoff_kb = 9\)/);
  assert.match(h, /\$ step 399\n\n  ```\n  output 399/, 'the newest step has its output');
  assert.ok(!/\$ step 385\n\n/.test(h) && h.includes('$ step 385'), 'an older step is kept without its output');
  assert.ok(h.indexOf('$ step 390') < h.indexOf('$ step 399'), 'oldest first');
  assert.ok(!h.includes('$ step 0\n'));
});

test('codex: item_completed messages, commands with exit code, file changes', () => {
  const dir = path.join(process.env.FOUNDRY_HOME, 'demo', 'codex-home', 'sessions', '2026', '12', '22');
  fs.mkdirSync(dir, { recursive: true });
  const item = (it) => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: it } });
  fs.writeFileSync(path.join(dir, 'rollout-1.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { cwd: wt } }),
    item({ type: 'UserMessage', content: [{ type: 'text', text: 'job /h/jobs/05-reviewer-feat-review.md' }] }),
    item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'Reading the diff first.' }] }),
    item({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'git diff main'], parsed_cmd: [{ type: 'unknown', cmd: 'git diff main' }], aggregated_output: 'diff --git a/x', exit_code: 1 }),
    item({ type: 'FileChange', changes: { '/wt/review.md': { type: 'add' } } }),
    item({ type: 'Reasoning', summary_text: [] }),
  ].join('\n'));
  const h = handoff('codex', { cwd: wt, project: 'demo', agent: 'reviewer-feat' });
  assert.match(h, /Codex ran out of credits/);
  assert.match(h, /\$ git diff main\n\n  ```\n  \[exit 1\] diff --git a\/x/);
  assert.match(h, /## Files it edited\n- \/wt\/review.md/);
  assert.match(h, /## Its last message\nReading the diff first./);
});

test('[vendors] handoff_kb: 100 by default, a whole number ≥ 0', () => {
  assert.equal(normalizeConfig({}).vendors.handoff_kb, 100);
  assert.equal(normalizeConfig(parseToml('[vendors]\nhandoff_kb = 0\n')).vendors.handoff_kb, 0);
  assert.throws(() => normalizeConfig(parseToml('[vendors]\nhandoff_kb = -1\n')), /handoff_kb/);
});
