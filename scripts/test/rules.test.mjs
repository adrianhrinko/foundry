import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReport, applyEvent, reconcile, attentionState } from '../lib/rules.mjs';
import { newBoard, newFeature, newTask } from '../lib/store.mjs';

const ctx = (o = {}) => ({ maxRounds: 2, maxParallel: 2, shared: { reviewer: true, architect: true }, head: () => 'h0', ...o });

function board(...specs) {
  const b = newBoard('demo', '/repo');
  specs.forEach(([slug, tasks], i) => {
    const f = newFeature(slug, slug, 'quick', 'queued');
    f.queued_at = `2026-12-02T10:0${i}:00Z`;
    f.worktree = `/wt/${slug}`;
    for (const id of tasks) f.tasks[id] = newTask(id);
    b.features[slug] = f;
  });
  return b;
}
const ev = (b, line, c = ctx()) => applyEvent(b, parseReport(line), c);
const kinds = (actions) => actions.filter((a) => ['job', 'verify', 'start'].includes(a.do)).map((a) => (a.do === 'verify' ? `verify:${a.slug}` : a.do === 'start' ? `${a.agent}:build:${a.slug}` : `${a.agent}:${a.kind}:${a.slug}`));

test('parseReport grammar', () => {
  assert.deepEqual(parseReport('done imp T1 abc'), { kind: 'done', slug: 'imp', task: 'T1', sha: 'abc' });
  assert.deepEqual(parseReport('review imp: 2 blockers, 1 should → /x'), { kind: 'review', slug: 'imp', blockers: 2 });
  assert.equal(parseReport('qa imp: fail (lint ✗) → /e').pass, false);
  assert.deepEqual(parseReport('pr imp #42 ready'), { kind: 'pr', slug: 'imp', pr: 42 });
  assert.deepEqual(parseReport('disputed imp T2: test expects wrong field'), { kind: 'disputed', slug: 'imp', task: 'T2', why: 'test expects wrong field' });
  assert.deepEqual(parseReport('blocked imp: flaky emulator'), { kind: 'blocked', slug: 'imp', task: null, why: 'flaky emulator' });
  assert.equal(parseReport('hello there'), null);
});

test('happy path: queue → build → check → review ∥ verify → ship → PR', () => {
  const b = board(['a', ['T1']]);
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:build:a']);
  assert.equal(b.features.a.tasks.T1.state, 'building');
  assert.deepEqual(ev(b, 'done a T1 s1'), [{ do: 'check', slug: 'a', task: 'T1' }]);
  ev(b, 'checked a T1 pass /log');
  assert.deepEqual(kinds(reconcile(b, ctx())).sort(), ['reviewer:review:a', 'verify:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'nothing re-sent while in flight');
  ev(b, 'review a: 0 blockers → r');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'waits for qa too');
  ev(b, 'qa a: pass → e');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:ship:a']);
  ev(b, 'pr a #7 ready');
  assert.equal(b.features.a.phase, 'ci', 'waits for CI before asking you');
  const n = ev(b, 'ci a pass');
  assert.equal(b.features.a.state, 'review');
  assert.deepEqual(n.find((x) => x.do === 'ready'), { do: 'ready', slug: 'a', pr: 7 });
  assert.match(n.find((x) => x.do === 'notify').text, /PR #7 ready.*CI green/);
  assert.equal(attentionState(b), 'idle');
});

test('two features share the reviewer, verify runs in parallel; third waits for capacity', () => {
  const b = board(['a', ['T1']], ['b', ['T1']], ['c', ['T1']]);
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:build:a', 'builder-b:build:b']);
  assert.equal(b.features.c.state, 'queued');
  for (const s of ['a', 'b']) { ev(b, `done ${s} T1 x`); ev(b, `checked ${s} T1 pass /l`); }
  assert.deepEqual(kinds(reconcile(b, ctx())).sort(), ['reviewer:review:a', 'verify:a', 'verify:b'], 'reviewer: oldest first; verify: both');
  ev(b, 'review a: 0 blockers');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['reviewer:review:b']);
  ev(b, 'qa a: pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:ship:a'], 'b verify already in flight');
  ev(b, 'pr a #1 ready'); ev(b, 'ci a pass');
  assert.equal(b.features.c.state, 'queued', 'two in progress: c waits until one merges');
  ev(b, 'merged a');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-c:build:c']);
});

test('check failure → fix rounds → architect → resolved → fix again', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'done a T1 x');
  for (let r = 1; r <= 2; r++) {
    assert.deepEqual(kinds(ev(b, 'checked a T1 fail /log')), ['builder-a:fix:a']);
    assert.equal(b.features.a.tasks.T1.round, r);
    ev(b, 'done a T1 y');
  }
  assert.deepEqual(kinds(ev(b, 'checked a T1 fail /log')), []);
  assert.equal(b.features.a.tasks.T1.state, 'escalated');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect:resolve:a']);
  assert.deepEqual(kinds(ev(b, 'resolved a T1: acceptance used the wrong locale; corrected')), ['builder-a:fix:a']);
  assert.equal(b.features.a.tasks.T1.round, 0);
});

test('no architect running → straight to you; dispatcher shows blocked', () => {
  const b = board(['a', ['T1']]);
  const c = ctx({ shared: { reviewer: true, architect: false } });
  reconcile(b, c);
  const out = ev(b, 'disputed a T1: frozen test contradicts spec', c);
  assert.equal(b.features.a.state, 'needs-you');
  assert.ok(out.some((x) => x.do === 'notify'));
  assert.equal(attentionState(b), 'blocked');
});

test('review blockers → feature fix round with re-review since head; exhausted → architect once', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  for (let r = 1; r <= 2; r++) {
    reconcile(b, ctx());
    ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass');
    const fix = reconcile(b, ctx(({ head: () => `h${r}` }))).find((a) => a.kind === 'fix');
    assert.deepEqual(fix.args.slice(0, 2), ['--inputs', 'runs/review.md']);
    ev(b, 'done a fix z');
    const rr = reconcile(b, ctx()).find((a) => a.kind === 'review');
    assert.deepEqual(rr.args, ['--since', `h${r}`]);
    ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass');
    if (r === 1) { reconcile(b, ctx({ head: () => 'h2' })); ev(b, 'done a fix z2'); reconcile(b, ctx()); ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass'); break; }
  }
  const out = reconcile(b, ctx());
  assert.deepEqual(kinds(out), ['architect:resolve:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'not escalated twice');
});

test('merge triggers sync for other active features once their builder is idle', () => {
  const b = board(['a', ['T1']], ['b', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'merged a');
  assert.ok(b.features.b.needs_sync);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'b still building');
  ev(b, 'done b T1 x'); ev(b, 'checked b T1 pass /l');
  reconcile(b, ctx()); ev(b, 'review b: 0 blockers'); ev(b, 'qa b: pass');
  reconcile(b, ctx()); ev(b, 'pr b #2 ready'); ev(b, 'ci b pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-b:sync:b']);
  ev(b, 'done b sync s');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['verify:b'], 'review kept, QA re-runs after sync');
});

test('PR comments → address round; agent blocked → attention', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx()); ev(b, 'pr a #3 ready'); ev(b, 'ci a pass');
  assert.deepEqual(kinds(ev(b, 'address a /runs/pr-comments.md')), ['builder-a:fix:a']);
  assert.equal(b.features.a.state, 'building');
  ev(b, 'agent builder-1 blocked');
  assert.equal(attentionState(b), 'blocked');
  ev(b, 'agent builder-1 working');
  assert.equal(attentionState(b), 'working');
});

test('PR comment baseline: set when first ready, kept across rounds, moved by address', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx()); ev(b, 'pr a #3 ready'); ev(b, 'ci a pass');
  const first = b.features.a.comments_since;
  assert.ok(first);
  ev(b, 'address a /runs/pr-comments.md');
  const moved = b.features.a.comments_since;
  assert.ok(moved >= first);
  ev(b, 'done a fix z'); reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx());
  ev(b, 'pr a #3 ready'); ev(b, 'ci a pass');
  assert.equal(b.features.a.comments_since, moved, 'not reset on ready: comments made during the round still count');
});

test('CI red → fix round with the CI log; green after the fix → ready', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx()); ev(b, 'pr a #5 ready');
  const fix = ev(b, 'ci a fail /runs/ci.log');
  assert.deepEqual(kinds(fix), ['builder-a:fix:a']);
  assert.deepEqual(fix[0].args.slice(0, 2), ['--inputs', '/runs/ci.log']);
  assert.equal(b.features.a.state, 'building');
  ev(b, 'done a fix f1'); reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx());
  ev(b, 'pr a #5 ready');
  assert.ok(ev(b, 'ci a none').some((x) => x.do === 'ready'));
  assert.equal(b.features.a.state, 'review');
});

test('a conflicting PR gets a sync, also while waiting for CI', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass'); reconcile(b, ctx()); ev(b, 'pr a #6 ready');
  ev(b, 'conflict a');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:sync:a']);
  ev(b, 'conflict a');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'not twice while syncing');
});

test('crashed agent with a job in flight is restarted once; twice → you', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  const r1 = ev(b, 'agent builder-a exited');
  assert.deepEqual(r1[0], { do: 'restart', agent: 'builder-a', slug: 'a' });
  assert.equal(b.features.a.state, 'building');
  ev(b, 'agent builder-a exited');
  assert.equal(b.features.a.state, 'needs-you');
  assert.match(b.features.a.attention, /crashed twice/);
  const idle = board(['z', []]);
  assert.deepEqual(ev(idle, 'agent reviewer exited').filter((x) => x.do === 'restart'), [], 'idle agents are not restarted');
});

test('merged feature with fix rounds → architect learn job when free; clean feature → none', () => {
  const b = board(['a', ['T1']], ['b', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'done a T1 x'); ev(b, 'checked a T1 fail /l'); ev(b, 'done a T1 y'); ev(b, 'checked a T1 pass /l');
  ev(b, 'done b T1 x'); ev(b, 'checked b T1 pass /l');
  ev(b, 'merged a'); ev(b, 'merged b');
  assert.equal(b.features.a.learn, 'pending');
  assert.equal(b.features.b.learn, undefined, 'nothing went wrong: nothing to learn');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect:learn:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'architect busy');
  ev(b, 'learned a: 1 new, 0 merged');
  assert.equal(b.features.a.learn, 'done');
});
