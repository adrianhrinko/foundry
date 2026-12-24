import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BOARD = path.join(import.meta.dirname, '..', 'board');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-board-'));
const run = (...args) => {
  const r = spawnSync(BOARD, [...args, '--project', 'demo'], { encoding: 'utf8', env: { ...process.env, FOUNDRY_HOME: home } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const read = () => JSON.parse(fs.readFileSync(path.join(home, 'demo', 'board.json'), 'utf8'));

test('init, add feature and tasks, update, show', () => {
  assert.equal(run('init').code, 0);
  assert.equal(run('feature', 'add', 'date-fmt', '--title', 'Friendly dates', '--lane', 'quick', '--state', 'ready').code, 0);
  assert.ok(fs.existsSync(path.join(home, 'demo', 'features', 'date-fmt', 'runs')));
  assert.equal(run('task', 'add', 'date-fmt', 'T1', '--title', 'formatDate').code, 0);
  assert.equal(run('task', 'set', 'date-fmt', 'T1', 'state=fixing', 'round=1').code, 0);
  assert.equal(run('feature', 'set', 'date-fmt', 'state=building', 'pr=43').code, 0);
  assert.equal(run('note', 'date-fmt', 'check failed', '--from', 'builder').code, 0);

  const f = read().features['date-fmt'];
  assert.equal(f.state, 'building');
  assert.equal(f.tasks.T1.round, 1);
  assert.equal(f.notes[0].from, 'builder');

  const show = run('show').out;
  assert.match(show, /date-fmt · quick · building · 0\/1/);
  assert.match(show, /T1 ↺ fixing r1/);
  assert.match(show, /last: \[builder\] check failed/);
});

test('rejects bad input without touching the board', () => {
  const before = fs.readFileSync(path.join(home, 'demo', 'board.json'), 'utf8');
  assert.notEqual(run('feature', 'set', 'date-fmt', 'state=nope').code, 0);
  assert.notEqual(run('task', 'set', 'date-fmt', 'T1', 'colour=red').code, 0);
  assert.notEqual(run('feature', 'add', 'Bad Slug', '--title', 'x').code, 0);
  assert.notEqual(run('feature', 'add', 'date-fmt', '--title', 'dup').code, 0);
  assert.equal(fs.readFileSync(path.join(home, 'demo', 'board.json'), 'utf8'), before);
});

test('parallel writers do not lose updates', async () => {
  run('feature', 'add', 'race', '--title', 'race');
  const jobs = Array.from({ length: 12 }, (_, i) => new Promise((resolve) => {
    const p = spawnSync(BOARD, ['task', 'add', 'race', `T${i}`, '--title', `t${i}`, '--project', 'demo'], { env: { ...process.env, FOUNDRY_HOME: home } });
    resolve(p.status);
  }));
  await Promise.all(jobs);
  // spawnSync is sequential; run a real parallel burst too
  const { spawn } = await import('node:child_process');
  await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((resolve) => {
    spawn(BOARD, ['note', 'race', `n${i}`, '--project', 'demo'], { env: { ...process.env, FOUNDRY_HOME: home } }).on('exit', resolve);
  })));
  const f = read().features.race;
  assert.equal(Object.keys(f.tasks).length, 12);
  assert.equal(f.notes.length, 12);
});

test('waves, cycles, plan render, decisions, report inbox', () => {
  run('feature', 'add', 'imp', '--title', 'Import');
  const c = (o) => JSON.stringify(o);
  assert.equal(run('task', 'add', 'imp', 'T1', '--title', 'parser', '--contract', c({ files: ['p.ts'], acceptance: ['t1'] })).code, 0);
  assert.equal(run('task', 'add', 'imp', 'T3', '--title', 'ui', '--contract', c({ files: ['ui.tsx'] })).code, 0);
  assert.equal(run('task', 'add', 'imp', 'T2', '--title', 'fn', '--contract', c({ depends_on: ['T1'] })).code, 0);
  assert.equal(run('task', 'add', 'imp', 'T4', '--title', 'wire', '--contract', c({ depends_on: ['T2', 'T3'] })).code, 0);
  assert.equal(run('waves', 'imp').out, 'wave 1: T1 T3\nwave 2: T2\nwave 3: T4');
  const bad = run('task', 'add', 'imp', 'T5', '--title', 'x', '--contract', c({ depends_on: ['T9'] }));
  assert.match(bad.err, /unknown task T9/);
  assert.equal(read().features.imp.tasks.T5, undefined, 'rejected task not saved');

  const plan = run('plan', 'imp').out;
  assert.match(fs.readFileSync(plan, 'utf8'), /wave 1: T1, T3[\s\S]*- \[T2 · fn\]\(tasks\/T2\.md\) · after T1/);
  const tdir = path.join(path.dirname(plan), 'tasks');
  assert.deepEqual(fs.readdirSync(tdir).sort(), ['T1.md', 'T2.md', 'T3.md', 'T4.md']);
  assert.match(fs.readFileSync(path.join(tdir, 'T1.md'), 'utf8'), /^# T1 · parser\n\nfeature: Import\n\n## Acceptance commands\n\n- `t1`\n\n## Files\n\n- `p.ts`\n$/);
  fs.writeFileSync(path.join(tdir, 'T9.md'), 'stale');
  run('plan', 'imp');
  assert.ok(!fs.existsSync(path.join(tdir, 'T9.md')), 'files of removed tasks are removed');

  run('decision', 'imp', 'T2 acceptance corrected', '--from', 'architect');
  assert.equal(read().features.imp.decisions[0].from, 'architect');

  assert.equal(run('report', 'done imp T1 abc123', '--from', 'builder-1').code, 0);
  const inbox = fs.readFileSync(path.join(home, 'demo', 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual([inbox.at(-1).from, inbox.at(-1).line], ['builder-1', 'done imp T1 abc123']);

  assert.equal(run('feature', 'set', 'imp', 'phase=verify', 'builder=builder-1', 'round=1').code, 0);
  assert.notEqual(run('feature', 'set', 'imp', 'phase=bogus').code, 0);
  assert.match(run('show', 'imp').out, /imp · standard · idea · builder-1 · 0\/4/);
});

test('feature rm deletes early features with their files, refuses once queued', () => {
  run('init');
  run('feature', 'add', 'gone', '--title', 'Gone');
  run('feature', 'add', 'busy', '--title', 'Busy', '--state', 'queued');
  assert.deepEqual(run('feature', 'rm', 'gone'), { code: 0, out: 'gone deleted', err: '' });
  assert.equal(read().features.gone, undefined);
  assert.ok(!fs.existsSync(path.join(home, 'demo', 'features', 'gone')));
  const r = run('feature', 'rm', 'busy');
  assert.notEqual(r.code, 0);
  assert.match(r.err, /busy is queued/);
  assert.ok(read().features.busy);
});

test('dependencies: after/epic, unknown and cycles rejected, queue guard, next in order', () => {
  run('init');
  assert.equal(run('feature', 'add', 'books', '--title', 'Cookbooks', '--epic', 'social').code, 0);
  assert.equal(run('feature', 'add', 'share', '--title', 'Sharing', '--after', 'books', '--epic', 'social').code, 0);
  assert.equal(run('feature', 'add', 'collab', '--title', 'Collaborators', '--after', 'share').code, 0);
  assert.deepEqual(read().features.share.after, ['books']);
  assert.equal(read().features.share.epic, 'social');
  assert.match(run('feature', 'add', 'x', '--title', 'X', '--after', 'nope').err, /no feature nope/);
  assert.equal(read().features.x, undefined);
  assert.match(run('feature', 'set', 'books', 'after=collab').err, /dependency cycle: books → collab → share → books|cycle/);
  assert.deepEqual(read().features.books.after, [], 'a refused set changes nothing');
  assert.match(run('feature', 'set', 'books', 'after=books').err, /after itself/);

  // queue guard: hard while the predecessor isn't in review, soft (via start) when it is
  run('feature', 'set', 'share', 'state=ready');
  assert.match(run('feature', 'set', 'share', 'state=queued').err, /can't start yet: after books \(idea\)/);
  run('feature', 'set', 'books', 'state=review');
  assert.match(run('feature', 'set', 'share', 'state=queued').err, /books, which is in review: start share/);
  assert.equal(run('feature', 'set', 'share', 'state=queued', 'stacked_on=books').code, 0);

  // next: what can move first, then what waits (spec/plan may run ahead)
  run('feature', 'set', 'share', 'state=ready', 'stacked_on=');
  const next = run('next').out;
  assert.match(next, /^can move now:\n/);
  assert.match(next, /\n {2}share · ready · social → start on top of books/);
  assert.match(next, /waiting:\n {2}collab · idea → spec ahead if you like; starts after share \(ready\)/);
  assert.ok(next.indexOf('share') < next.indexOf('collab'));
  assert.match(run('show', 'share').out, /epic social · after books ⧗/);

  // a predecessor with open successors can't be deleted; clearing the dependency frees it
  assert.match(run('feature', 'rm', 'share').err, /collab comes after share/);
  assert.equal(run('feature', 'set', 'collab', 'after=').code, 0);
  assert.equal(run('feature', 'rm', 'collab').code, 0);
});

test('report: valid lines reach the inbox; malformed or unknown ones fail with exit 2 and send nothing', () => {
  run('feature', 'add', 'rep', '--title', 'rep');
  run('task', 'add', 'rep', 'T1', '--title', 't1');
  const inbox = path.join(home, 'demo', 'inbox.jsonl');
  const lines = () => (fs.existsSync(inbox) ? fs.readFileSync(inbox, 'utf8').trim().split('\n').filter(Boolean).length : 0);
  const n = lines();
  assert.equal(run('report', 'done rep T1 abc1234', '--from', 'builder-rep').code, 0);
  assert.equal(lines(), n + 1);
  const bad = run('report', 'all done with rep');
  assert.equal(bad.code, 2);
  assert.match(bad.err, /not a report line[\s\S]*done <slug>/);
  assert.equal(run('report', 'done rep T7 abc1234').code, 2);
  assert.equal(run('report', 'done nope T1 abc1234').code, 2);
  assert.equal(run('report', 'done rep T1 <short-sha>').code, 2);
  assert.equal(lines(), n + 1, 'nothing sent for rejected lines');
});

test('contracts: task add refuses wiring sentences and non-command acceptance; plan refuses frozen paths a task changes', () => {
  run('feature', 'add', 'con', '--title', 'con');
  const add = (id, c) => run('task', 'add', 'con', id, '--title', id, '--contract', JSON.stringify(c));
  const w = add('T1', { wiring: ['formatDate is used by the list'] });
  assert.notEqual(w.code, 0);
  assert.match(w.err, /wiring .*no spaces/);
  assert.match(add('T1', { acceptance: ['manual (phone attached): open the app'] }).err, /\(you, in review\)/);
  assert.notEqual(add('T1', { acceptance: ['check it on device (you, in review)'] }).code, 0);
  assert.notEqual(add('T1', { acceptance: [' '] }).code, 0);
  assert.equal(read().features.con.tasks.T1, undefined, 'nothing saved');

  assert.equal(add('T1', { files: ['scripts/build.sh'], acceptance: ['test -x scripts/build.sh'], wiring: ['build.sh'] }).code, 0);
  assert.equal(add('T2', { files: ['src/a.ts'], frozen: ['scripts/build.sh'], acceptance: ['pnpm lint'] }).code, 0);
  const p = run('plan', 'con');
  assert.notEqual(p.code, 0);
  assert.match(p.err, /T2: frozen "scripts\/build.sh" is in T1's files/);
  assert.match(p.err, /T2: acceptance only lints/);
  assert.ok(!fs.existsSync(path.join(home, 'demo', 'features', 'con', 'plan.md')));
});

test('plan: warnings only (lint-only acceptance, > 10 tasks) still write the plan', () => {
  run('feature', 'add', 'big', '--title', 'big');
  for (let i = 1; i <= 11; i++) run('task', 'add', 'big', `T${i}`, '--title', `t${i}`, '--contract', JSON.stringify({ acceptance: [i === 1 ? 'npx tsc --noEmit' : 'pnpm test a'] }));
  const p = run('plan', 'big');
  assert.equal(p.code, 0);
  assert.match(p.err, /T1: acceptance only lints/);
  assert.match(p.err, /11 tasks, over this project's 10 \(\[plan\] max_tasks\): split into features/);
  assert.ok(p.out.endsWith('plan.md'));
});

test('epics: a new epic gets a colour no other epic on the board has; kept once given', () => {
  for (const [i, e] of ['alpha', 'beta', 'gamma'].entries()) {
    assert.equal(run('feature', 'add', `ep-${i}`, '--title', `E${i}`, '--epic', e).code, 0);
  }
  const first = read().epics;
  for (const e of ['alpha', 'beta', 'gamma']) assert.ok(Number.isInteger(first[e]), `${e} has a colour`);
  assert.equal(new Set(Object.values(first)).size, Object.keys(first).length, 'every epic its own colour');
  assert.equal(run('feature', 'set', 'ep-0', 'epic=delta').code, 0); // alpha has no feature now
  const next = read().epics;
  assert.equal(next.beta, first.beta, 'existing epics keep their colour');
  const others = Object.entries(next).filter(([n]) => n !== 'delta' && n !== 'alpha').map(([, i]) => i);
  assert.ok(!others.includes(next.delta), 'delta differs from the epics still on the board');
});

test('directDeps: only direct predecessors are shown (plan and task files); stored lists stay as written', async () => {
  const { directDeps } = await import('../lib/store.mjs');
  const deps = { T1: [], T2: ['T1'], T3: ['T1', 'T2'], T4: ['T1', 'T2', 'T3'] };
  assert.deepEqual(directDeps(deps.T4, (d) => deps[d]), ['T3']);
  assert.deepEqual(directDeps(['T1', 'T9'], (d) => deps[d] || []), ['T1', 'T9'], 'unrelated ones stay');
  assert.equal(run('feature', 'add', 'chain', '--title', 'Chain').code, 0);
  for (const [id, d] of Object.entries(deps)) assert.equal(run('task', 'add', 'chain', id, '--title', id, '--contract', JSON.stringify({ depends_on: d })).code, 0);
  assert.equal(run('plan', 'chain').code, 0);
  const dir = path.join(home, 'demo', 'features', 'chain');
  assert.match(fs.readFileSync(path.join(dir, 'plan.md'), 'utf8'), /\[T4 · T4\]\(tasks\/T4\.md\) · after T3\n/);
  assert.match(fs.readFileSync(path.join(dir, 'tasks', 'T4.md'), 'utf8'), /feature: Chain · after T3\n/);
  assert.deepEqual(read().features.chain.tasks.T4.contract.depends_on, ['T1', 'T2', 'T3']);
});

test('archive: a done feature keeps its tasks and jobs in archive.json, not board.json; they come back when it reopens', () => {
  assert.equal(run('feature', 'add', 'arch', '--title', 'Archived', '--state', 'ready').code, 0);
  assert.equal(run('task', 'add', 'arch', 'T1', '--title', 'one').code, 0);
  assert.equal(run('feature', 'set', 'arch', 'state=done').code, 0);
  const archive = path.join(home, 'demo', 'features', 'arch', 'archive.json');
  assert.deepEqual(read().features.arch.tasks, {});
  assert.equal(JSON.parse(fs.readFileSync(archive, 'utf8')).tasks.T1.title, 'one');
  assert.equal(run('task', 'set', 'arch', 'T1', 'round=2').code, 0); // edits reach the archive through readBoard
  assert.equal(JSON.parse(fs.readFileSync(archive, 'utf8')).tasks.T1.round, 2);
  assert.equal(run('feature', 'set', 'arch', 'state=idea').code, 0);
  assert.equal(read().features.arch.tasks.T1.round, 2);
});

test('priority: set, validated, normal clears; next lists high (and what it needs) first', () => {
  assert.equal(run('feature', 'add', 'p-base', '--title', 'Base').code, 0);
  assert.equal(run('feature', 'add', 'p-old', '--title', 'Old').code, 0);
  assert.equal(run('feature', 'add', 'p-hot', '--title', 'Hot', '--after', 'p-base').code, 0);
  assert.match(run('feature', 'set', 'p-hot', 'priority=urgent').err, /priority must be one of high, normal, low/);
  assert.equal(run('feature', 'set', 'p-hot', 'priority=high').code, 0);
  assert.equal(read().features['p-hot'].priority, 'high');
  assert.match(run('show').out, /p-hot · high priority/);
  const next = run('next').out;
  assert.match(next, /▲ p-base · idea/);
  assert.ok(next.indexOf('p-base') < next.indexOf('p-old'), 'p-base inherits p-hot\'s priority');
  assert.equal(run('feature', 'set', 'p-hot', 'priority=normal').code, 0);
  assert.equal(read().features['p-hot'].priority, null);
});

test('specifying: an idea being specified records since when, can go back to idea or on to specced', () => {
  run('init');
  assert.equal(run('feature', 'add', 'spec-me', '--title', 'Spec me').code, 0);
  assert.equal(run('feature', 'set', 'spec-me', 'state=specifying').code, 0);
  assert.ok(read().features['spec-me'].specifying_since);
  assert.match(run('next').out, /spec-me · specifying → finish the spec/);
  assert.equal(run('feature', 'set', 'spec-me', 'state=idea').code, 0);
  assert.equal(run('feature', 'set', 'spec-me', 'state=specifying').code, 0);
  assert.equal(run('feature', 'set', 'spec-me', 'state=specced').code, 0);
  assert.equal(read().features['spec-me'].state, 'specced');
});
