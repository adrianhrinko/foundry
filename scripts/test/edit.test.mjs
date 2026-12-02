import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTask, tasksText, parseTasksText, applyTasks } from '../lib/store.mjs';

const feat = (state) => ({
  slug: 'f', title: 'F', state, tasks: {
    T1: newTask('First', 'done', { files: ['a.ts'], acceptance: ['npm test -- a'], criteria: ['does a'] }),
    T2: newTask('Second', 'queued', { depends_on: ['T1'] }),
  },
});

test('tasks.md round-trips', () => {
  const f = feat('ready');
  const parsed = parseTasksText(tasksText(f));
  assert.deepEqual(Object.keys(parsed), ['T1', 'T2']);
  assert.deepEqual(parsed.T1.contract.criteria, ['does a']);
  assert.deepEqual(parsed.T2.contract.depends_on, ['T1']);
  applyTasks(f, parsed);
  assert.equal(f.tasks.T1.state, 'done');
  assert.deepEqual(f.tasks.T1.contract.acceptance, ['npm test -- a']);
});

test('edits, additions and inline values apply before start', () => {
  const f = feat('ready');
  const text = tasksText(f).replace('- does a', '- does a\n- and b') + '\n## T3: Third\ndepends_on: T1, T2\nacceptance: npm test\n';
  const r = applyTasks(f, parseTasksText(text));
  assert.deepEqual(r.added, ['T3']);
  assert.deepEqual(f.tasks.T1.contract.criteria, ['does a', 'and b']);
  assert.deepEqual(f.tasks.T3.contract, { files: [], acceptance: ['npm test'], wiring: [], frozen: [], depends_on: ['T1', 'T2'], criteria: [] });
});

test('once building, tasks can change but not be added or removed', () => {
  const f = feat('building');
  assert.throws(() => applyTasks(f, parseTasksText('## T1: First\n')), /only be changed/);
  const r = applyTasks(f, parseTasksText(tasksText(f).replace('First', 'First, renamed')));
  assert.deepEqual(r.changed, ['T1', 'T2']);
  assert.equal(f.tasks.T1.title, 'First, renamed');
});

test('bad input is refused with a line number', () => {
  assert.throws(() => parseTasksText('## T1: A\nowner: me\n'), /line 2: unknown key/);
  assert.throws(() => parseTasksText('files:\n- x\n'), /before any/);
  assert.throws(() => applyTasks(feat('ready'), parseTasksText('## T1: A\ndepends_on: T9\n')), /unknown task T9/);
  assert.throws(() => applyTasks(feat('ready'), parseTasksText('## A: a\ndepends_on: B\n## B: b\ndepends_on: A\n')), /cycle/);
});
