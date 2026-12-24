import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReport, applyEvent, reconcile, attentionState, reportProblem, switchBack } from '../lib/rules.mjs';
import { newBoard, newFeature, newTask } from '../lib/store.mjs';

const ctx = (o = {}) => ({ maxRounds: 2, maxParallel: 2, head: () => 'h0', ...o });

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
const kinds = (actions) => actions.filter((a) => ['job', 'verify', 'start', 'summary'].includes(a.do))
  .map((a) => (a.do === 'verify' || a.do === 'summary' ? `${a.do}:${a.slug}` : a.do === 'start' ? `${a.agent}:build:${a.slug}` : `${a.agent}:${a.kind}:${a.slug}`));
// build → check pass → review ∥ verify pass → ready for review
const toReview = (b, slug, c = ctx()) => {
  ev(b, `done ${slug} T1 x`); ev(b, `checked ${slug} T1 pass /l`);
  reconcile(b, c); ev(b, `review ${slug}: 0 blockers`); ev(b, `qa ${slug}: pass`);
  return reconcile(b, c);
};

test('parseReport grammar', () => {
  assert.deepEqual(parseReport('done imp T1 abc'), { kind: 'done', slug: 'imp', task: 'T1', sha: 'abc' });
  assert.deepEqual(parseReport('review imp: 2 blockers, 1 should → /x'), { kind: 'review', slug: 'imp', blockers: 2 });
  assert.equal(parseReport('qa imp: fail (lint ✗) → /e').pass, false);
  assert.deepEqual(parseReport('disputed imp T2: test expects wrong field'), { kind: 'disputed', slug: 'imp', task: 'T2', why: 'test expects wrong field' });
  assert.deepEqual(parseReport('blocked imp: flaky emulator'), { kind: 'blocked', slug: 'imp', task: null, why: 'flaky emulator' });
  assert.deepEqual(parseReport('blocked imp T1 /r/blocked-T1.md'), { kind: 'blocked', slug: 'imp', task: 'T1', why: '/r/blocked-T1.md' });
  assert.deepEqual(parseReport('blocked imp flaky emulator'), { kind: 'blocked', slug: 'imp', task: null, why: 'flaky emulator' });
  assert.deepEqual(parseReport('feedback imp /r/feedback-1.md'), { kind: 'feedback', slug: 'imp', file: '/r/feedback-1.md' });
  assert.deepEqual(parseReport('learned imp: 1 new, 0 merged'), { kind: 'learned', slug: 'imp' });
  assert.equal(parseReport('pr imp #3 ready'), null, 'no GitHub in the solo flow');
  assert.equal(parseReport('hello there'), null);
});

test('happy path: queue → build → check → review ∥ verify → ready for your review (summary, no agent)', () => {
  const b = board(['a', ['T1']]);
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:build:a']);
  assert.deepEqual(ev(b, 'done a T1 s1'), [{ do: 'check', slug: 'a', task: 'T1' }]);
  ev(b, 'checked a T1 pass /log');
  assert.deepEqual(kinds(reconcile(b, ctx())).sort(), ['reviewer-a:review:a', 'verify:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'nothing re-sent while in flight');
  ev(b, 'review a: 0 blockers → r');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'waits for verify too');
  ev(b, 'qa a: pass → e');
  const out = reconcile(b, ctx());
  assert.deepEqual(kinds(out), ['summary:a']);
  assert.match(out.find((x) => x.do === 'notify').text, /a ready for your review/);
  assert.equal(b.features.a.state, 'review');
  assert.ok(b.features.a.ready_at);
  assert.equal(attentionState(b), 'idle');
});

test('two in progress: each gets its own reviewer, all review and verify at once; the third waits for capacity', () => {
  const b = board(['a', ['T1']], ['b', ['T1']], ['c', ['T1']]);
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-a:build:a', 'builder-b:build:b']);
  assert.equal(b.features.c.state, 'queued');
  for (const s of ['a', 'b']) { ev(b, `done ${s} T1 x`); ev(b, `checked ${s} T1 pass /l`); }
  assert.deepEqual(kinds(reconcile(b, ctx())).sort(), ['reviewer-a:review:a', 'reviewer-b:review:b', 'verify:a', 'verify:b']);
  ev(b, 'review a: 0 blockers'); ev(b, 'review b: 0 blockers');
  assert.deepEqual(kinds(reconcile(b, ctx())), []);
  ev(b, 'qa a: pass'); ev(b, 'qa b: pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['summary:a', 'summary:b'], 'both ready at once');
  assert.equal(b.features.c.state, 'queued', 'features in review still hold their builders');
  ev(b, 'merged a');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-c:build:c', 'builder-b:sync:b'], 'c starts; b (in review) syncs with the new base');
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
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect-a:resolve:a']);
  const out = ev(b, 'resolved a T1: acceptance used the wrong locale; corrected');
  assert.deepEqual(kinds(out), ['builder-a:fix:a']);
  assert.ok(out.some((x) => x.do === 'stop' && x.agent === 'architect-a'), 'its architect is done');
  assert.equal(b.features.a.tasks.T1.round, 0);
});

test('architect escalates → you; dispatcher shows blocked', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'disputed a T1: frozen test contradicts spec');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect-a:resolve:a']);
  const out = ev(b, 'escalated a T1: the human wants to rethink it');
  assert.equal(b.features.a.state, 'needs-you');
  assert.ok(out.some((x) => x.do === 'notify'));
  assert.ok(out.some((x) => x.do === 'stop' && x.agent === 'architect-a'));
  assert.equal(attentionState(b), 'blocked');
});

test('review blockers → fix round, re-review since the pre-fix head; exhausted → architect once', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l');
  for (let r = 1; r <= 2; r++) {
    reconcile(b, ctx());
    ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass');
    const fix = reconcile(b, ctx({ head: () => `h${r}` })).find((x) => x.kind === 'fix');
    assert.deepEqual(fix.args.slice(0, 2), ['--inputs', 'runs/review.md']);
    ev(b, 'done a fix z');
    assert.deepEqual(reconcile(b, ctx()).find((x) => x.kind === 'review').args, ['--since', `h${r}`]);
    ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass');
    if (r === 1) { reconcile(b, ctx({ head: () => 'h2' })); ev(b, 'done a fix z2'); reconcile(b, ctx()); ev(b, 'review a: 1 blockers'); ev(b, 'qa a: pass'); break; }
  }
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect-a:resolve:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'not escalated twice');
});

test('your review notes → fix round → back in review', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); toReview(b, 'a');
  assert.equal(b.features.a.state, 'review');
  const out = ev(b, 'feedback a /runs/feedback-1.md');
  assert.deepEqual(kinds(out), ['builder-a:fix:a']);
  assert.deepEqual(out[0].args.slice(0, 2), ['--inputs', '/runs/feedback-1.md']);
  assert.equal(b.features.a.state, 'building');
  ev(b, 'done a fix f1');
  reconcile(b, ctx()); ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['summary:a']);
  assert.equal(b.features.a.state, 'review');
});

test('merge: other features in progress sync once their builder is idle; a merge conflict syncs that feature', () => {
  const b = board(['a', ['T1']], ['b', ['T1']]);
  reconcile(b, ctx());
  toReview(b, 'a');
  ev(b, 'merged a');
  assert.equal(b.features.a.state, 'done');
  assert.ok(b.features.b.needs_sync);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'b still building');
  assert.deepEqual(kinds(toReview(b, 'b')), ['builder-b:sync:b'], 'syncs before asking you to review');
  assert.equal(b.features.b.state, 'building');
  ev(b, 'done b sync s');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['verify:b'], 'review kept, verify re-runs after sync');
  ev(b, 'qa b: pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['summary:b']);
  ev(b, 'conflict b');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-b:sync:b'], 'merge script found a conflict');
  ev(b, 'conflict b');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'not twice while syncing');
});

test('merge check failed ([merge] verify): stays in review, flagged; merged or a sync clears it', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  toReview(b, 'a');
  assert.deepEqual(parseReport('mergefail a /r/merge-verify/evidence.md'), { kind: 'mergefail', slug: 'a', file: '/r/merge-verify/evidence.md' });
  const acts = ev(b, 'mergefail a /r/merge-verify/evidence.md');
  assert.equal(b.features.a.state, 'review');
  assert.match(b.features.a.attention, /merge check failed.*evidence\.md/);
  assert.ok(acts.some((x) => x.do === 'notify'));
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'nothing starts by itself');
  ev(b, 'conflict a');
  assert.equal(b.features.a.attention, null);
  ev(b, 'mergefail a');
  ev(b, 'merged a');
  assert.equal(b.features.a.attention, null);
});

test('merge check failed → Send to builder (mergefix): fix round with the evidence, then back through review', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  toReview(b, 'a');
  ev(b, 'mergefail a /r/merge-verify/evidence.md');
  assert.deepEqual(parseReport('mergefix a /r/merge-verify/evidence.md'), { kind: 'mergefix', slug: 'a', file: '/r/merge-verify/evidence.md' });
  const acts = ev(b, 'mergefix a /r/merge-verify/evidence.md');
  const f = b.features.a;
  assert.equal(f.state, 'building');
  assert.equal(f.phase, 'fixing');
  assert.equal(f.attention, null);
  const job = acts.find((x) => x.do === 'job');
  assert.equal(job.kind, 'fix');
  assert.ok(job.args.includes('/r/merge-verify/evidence.md'));
  assert.match(job.args.join(' '), /Merge the base branch into your branch first/);
  assert.deepEqual(ev(b, 'mergefix a /r/x.md')[0].do, 'log', 'only while in review');
});

test('agent blocked → attention; crashed agent with a job is restarted once, twice → you', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'agent builder-a blocked');
  assert.equal(attentionState(b), 'blocked');
  ev(b, 'agent builder-a working');
  assert.equal(attentionState(b), 'working');
  assert.deepEqual(ev(b, 'agent builder-a exited')[0], { do: 'restart', agent: 'builder-a', slug: 'a' });
  ev(b, 'agent builder-a exited');
  assert.equal(b.features.a.state, 'needs-you');
  assert.match(b.features.a.attention, /crashed twice/);
  assert.deepEqual(ev(board(['z', []]), 'agent reviewer-z exited').filter((x) => x.do === 'restart'), [], 'idle agents are not restarted');
  const r = board(['r', ['T1']]);
  reconcile(r, ctx()); ev(r, 'done r T1 x'); ev(r, 'checked r T1 pass /l'); reconcile(r, ctx());
  assert.deepEqual(ev(r, 'agent reviewer-r exited')[0], { do: 'restart', agent: 'reviewer-r', slug: 'r' }, 'a reviewer mid-review is restarted');
});

test('builder stopped with tasks left (a fix job cut its build short) → those tasks again once, then you', () => {
  const b = board(['a', ['T1', 'T2', 'T3']]);
  reconcile(b, ctx());
  const at = (s) => ctx({ now: Date.parse('2026-12-08T16:00:00Z') + s * 1000 });
  ev(b, 'agent builder-a working', at(0));
  ev(b, 'done a T1 x', at(1));
  ev(b, 'checked a T1 fail /l', at(2)); // fix job for T1 while T2 is in progress
  ev(b, 'done a T1 y', at(3)); ev(b, 'checked a T1 pass /l', at(4));
  ev(b, 'done a T2 z', at(5)); ev(b, 'checked a T2 pass /l', at(6));
  ev(b, 'agent builder-a idle', at(7));
  assert.deepEqual(kinds(reconcile(b, at(10))), [], 'waits 10 s: a report may still be on its way');
  const r = reconcile(b, at(20));
  assert.deepEqual(kinds(r), ['builder-a:build:a']);
  assert.deepEqual(r.find((x) => x.do === 'job').args.slice(0, 2), ['--tasks', 'T3']);
  assert.deepEqual(kinds(reconcile(b, at(40))), [], 'not again while it is idle');
  ev(b, 'agent builder-a working', at(41)); ev(b, 'agent builder-a idle', at(50));
  reconcile(b, at(70));
  assert.equal(b.features.a.state, 'building', 'a second stop waits: it may be waiting on its background subagents');
  reconcile(b, at(660));
  assert.equal(b.features.a.state, 'needs-you', 'stopped twice with the same task left, idle 10 min');
  ev(b, 'done a T3 w', at(700));
  assert.equal(b.features.a.state, 'building', 'it reports again: it wasn\'t stopped, so it no longer needs you');
  assert.equal(b.features.a.attention, null);
  const fresh = board(['n', ['T1']]);
  reconcile(fresh, ctx());
  ev(fresh, 'agent builder-n idle', at(0));
  assert.deepEqual(kinds(reconcile(fresh, at(60))), [], 'idle before ever working (just started) is not a stop');
});

test('merged feature that needed fixes → architect learn job, one at a time; clean feature → none', () => {
  const b = board(['a', ['T1']], ['b', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'done a T1 x'); ev(b, 'checked a T1 fail /l'); ev(b, 'done a T1 y'); ev(b, 'checked a T1 pass /l');
  ev(b, 'done b T1 x'); ev(b, 'checked b T1 pass /l');
  ev(b, 'merged a'); ev(b, 'merged b');
  assert.equal(b.features.a.learn, 'pending');
  assert.equal(b.features.b.learn, undefined);
  assert.deepEqual(kinds(reconcile(b, ctx())), ['architect-a:learn:a']);
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'one learn at a time');
  ev(b, 'learned a: 1 new, 0 merged');
  assert.equal(b.features.a.learn, 'done');
});

test('ready + merge policy allows it → automerge instead of asking you; not allowed → notify as usual', () => {
  const allow = ctx({ mergePolicy: { auto: 'quick', max_lines: 150, review_paths: [] }, diffStat: () => ({ lines: 10, files: ['a.ts'] }) });
  const b = board(['a', ['T1']]);
  reconcile(b, allow);
  const out = toReview(b, 'a', allow);
  assert.deepEqual(kinds(out), ['summary:a']);
  assert.equal(out.find((x) => x.do === 'automerge')?.slug, 'a');
  assert.ok(!out.some((x) => x.do === 'notify'));
  const big = ctx({ mergePolicy: { auto: 'quick', max_lines: 5, review_paths: [] }, diffStat: () => ({ lines: 10, files: ['a.ts'] }) });
  const b2 = board(['b', ['T1']]);
  reconcile(b2, big);
  const out2 = toReview(b2, 'b', big);
  assert.ok(!out2.some((x) => x.do === 'automerge'));
  assert.match(out2.find((x) => x.do === 'notify').text, /ready for your review/);
});

test('auto-start: ready features queue themselves in order; an overlap holds one back until the other is done', () => {
  const b = board();
  const add = (slug, files, since) => {
    const f = newFeature(slug, slug, 'quick', 'ready');
    f.ready_since = since; f.worktree = `/wt/${slug}`;
    f.tasks.T1 = newTask('t', 'queued', { files });
    b.features[slug] = f;
  };
  add('x', ['src/a.ts'], '2026-12-02T10:00:01Z');
  add('y', ['src/a.ts'], '2026-12-02T10:00:02Z');
  add('z', ['src/z.ts'], '2026-12-02T10:00:03Z');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'manual start: nothing moves');
  const out = reconcile(b, ctx({ autoStart: true, maxParallel: 3 }));
  assert.deepEqual(kinds(out), ['builder-x:build:x', 'builder-z:build:z']);
  assert.equal(b.features.y.state, 'ready');
  assert.match(b.features.y.held, /waits for x \(src\/a.ts\)/);
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: true, maxParallel: 3 }))), [], 'still held');
  ev(b, 'merged x');
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: true, maxParallel: 3 }))), ['builder-y:build:y']);
  assert.equal(b.features.y.held, null);
  assert.deepEqual(parseReport('ready y'), { kind: 'ready', slug: 'y' });
});

test('dependencies: a feature waits until its predecessors merge; stacked on one in review only when you chose it', () => {
  const b = board(['first', ['T1']], ['second', ['T1']], ['third', ['T1']]);
  b.features.second.after = ['first'];
  b.features.third.after = ['second'];
  b.features.third.state = 'ready';
  let a = reconcile(b, ctx({ autoStart: true }));
  assert.deepEqual(kinds(a), ['builder-first:build:first'], 'queued second waits for first, ready third never auto-starts');
  assert.equal(b.features.second.state, 'queued');
  reconcile(b, ctx({ autoStart: true })); // the reason follows the predecessor on the next pass
  assert.equal(b.features.second.held, 'after first (building)');
  assert.equal(b.features.third.held, 'after second (queued)');

  toReview(b, 'first');
  assert.equal(b.features.first.state, 'review');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'in review: still not automatic');
  assert.equal(b.features.second.held, 'after first (in review: can build on it)');

  b.features.second.stacked_on = 'first'; // you pressed Start anyway (scripts/start --force)
  assert.deepEqual(kinds(reconcile(b, ctx())), ['builder-second:build:second']);
  assert.equal(b.features.second.held, null);

  // first gets a fix round from your review → second syncs its new commits
  ev(b, 'feedback first /r/feedback-1.md'); reconcile(b, ctx());
  ev(b, 'done first fix abc');
  assert.equal(b.features.second.needs_sync, true);
});

test('on hold: a ready or queued feature on hold never starts; released, it carries on', () => {
  const b = board(['q', ['T1']]);
  const r = newFeature('r', 'r', 'quick', 'ready');
  r.tasks.T1 = newTask('t', 'queued', { files: ['src/r.ts'] });
  b.features.r = r;
  b.features.q.on_hold = 'needs a spike';
  r.on_hold = 'blocker';
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: true, maxParallel: 3 }))), [], 'neither starts');
  assert.equal(r.state, 'ready');
  b.features.q.on_hold = null; r.on_hold = null;
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: true, maxParallel: 3 }))), ['builder-q:build:q', 'builder-r:build:r']);
});

test('reportProblem: unknown feature or task, or a placeholder sha, is rejected; fix/sync/verify targets are fine', () => {
  const b = board(['a', ['T1']]);
  assert.equal(reportProblem(b, parseReport('done a T1 abc1234')), null);
  assert.equal(reportProblem(b, parseReport('done a fix abc1234')), null);
  assert.equal(reportProblem(b, parseReport('resolved a verify: ok')), null);
  assert.equal(reportProblem(b, parseReport('planned a: 3 tasks, 2 waves')), null);
  assert.match(reportProblem(b, parseReport('done zz T1 abc1234')), /no feature "zz"/);
  assert.match(reportProblem(b, parseReport('done a T9 abc1234')), /no task "T9"/);
  assert.match(reportProblem(b, parseReport('done a T1 <short-sha>')), /not a commit sha/);
  assert.match(reportProblem(b, parseReport('blocked <slug>: x')), /no feature/);
});

test('watchdog: a building feature with no report for stall_minutes, no agent working → flagged, again with backoff; a report resets it', () => {
  const b = board(['a', ['T1', 'T2']]);
  const t0 = Date.parse('2026-12-02T10:00:00Z'), min = 60_000;
  const at = (m) => ctx({ now: t0 + m * min, stallMinutes: 45 });
  const notes = (acts) => acts.filter((x) => x.do === 'notify').map((x) => x.text);
  reconcile(b, at(0));
  assert.deepEqual(notes(reconcile(b, at(44))), []);
  applyEvent(b, parseReport('agent builder-a working'), at(44));
  assert.deepEqual(notes(reconcile(b, at(50))), [], 'its builder is working');
  applyEvent(b, parseReport('agent builder-a idle'), at(50));
  b.idle = {}; // keep the resume-a-stopped-builder rule out of this test
  const first = notes(reconcile(b, at(50)));
  assert.equal(first.length, 1);
  assert.match(first[0], /a: no progress for 50 min/);
  assert.equal(b.features.a.state, 'building', 'no state change');
  assert.match(b.features.a.notes.at(-1).text, /no progress/);
  assert.deepEqual(notes(reconcile(b, at(90))), [], 'not again before 2 × stall_minutes');
  assert.equal(b.features.a.attention ?? null, null, 'the first flag is only a note');
  const second = notes(reconcile(b, at(141)));
  assert.equal(second.length, 1, 'again after 2 × 45 min');
  assert.match(b.features.a.attention, /^no progress for 2 h/);
  assert.equal(attentionState(b), 'blocked', 'from the second flag on it needs you');
  assert.deepEqual(notes(reconcile(b, at(300))), [], 'the third waits 4 × 45 min');
  assert.equal(notes(reconcile(b, at(322))).length, 1);
  applyEvent(b, parseReport('done a T1 abc1234'), at(323));
  assert.equal(b.features.a.stalled, null);
  assert.equal(b.features.a.attention, null, 'a report clears it');
  assert.equal(notes(reconcile(b, at(372))).length, 1, 'flagged again after a new quiet spell');
  const off = board(['o', ['T1']]);
  reconcile(off, ctx({ now: t0, stallMinutes: 0 }));
  assert.deepEqual(notes(reconcile(off, ctx({ now: t0 + 600 * min, stallMinutes: 0 }))), [], '0 = off');
});

test('lead-only reports (planned, researched, plan-reviewed) parse, so board report accepts them', () => {
  for (const line of ['planned x: 3 tasks, 2 waves', 'researched x: go → /r.md', 'plan-reviewed x: 1 blockers, 0 should, 2 nits → /p.md'])
    assert.equal(parseReport(line)?.slug, 'x', line);
});

test('a fix job sent straight to a feature in review (the lead, not feedback) → re-review and verify → back in review', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); toReview(b, 'a');
  assert.equal(b.features.a.state, 'review');
  ev(b, 'done a fix f1'); // nothing moved it to building first
  assert.equal(b.features.a.state, 'building');
  const out = reconcile(b, ctx());
  assert.deepEqual(kinds(out).sort(), ['reviewer-a:review:a', 'verify:a']);
  ev(b, 'review a: 0 blockers'); ev(b, 'qa a: pass');
  assert.deepEqual(kinds(reconcile(b, ctx())), ['summary:a']);
  assert.equal(b.features.a.state, 'review');
});

test('a feature in review whose merge check failed shows the dispatcher blocked, like the board strip', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx()); toReview(b, 'a');
  assert.equal(attentionState(b), 'idle');
  ev(b, 'mergefail a /runs/merge-verify/evidence.md');
  assert.equal(b.features.a.state, 'review');
  assert.equal(attentionState(b), 'blocked');
});

// Autopilot: a specced feature goes on without the lead.
const prepBoard = (...slugs) => {
  const b = newBoard('demo', '/repo');
  slugs.forEach((slug, i) => { const f = newFeature(slug, slug, 'standard', 'specced'); f.created = `2026-12-18T10:0${i}:00Z`; b.features[slug] = f; });
  return b;
};
const prepJobs = (actions) => actions.filter((a) => ['job', 'approve', 'stop'].includes(a.do)).map((a) => (a.do === 'job' ? `${a.agent}:${a.kind}${a.args.includes('--revise') ? ':revise' : ''}` : `${a.do}:${a.agent || a.slug}`));
const auto = (o = {}) => ctx({ autopilot: true, ...o });

test('autopilot off: specced features wait for the lead; their prep reports stay the lead\'s', () => {
  const b = prepBoard('a');
  assert.deepEqual(reconcile(b, ctx()), []);
  assert.deepEqual(prepJobs(ev(b, 'planned a: 3 tasks, 2 waves')), []);
  assert.equal(b.features.a.state, 'specced');
});

test('autopilot: plan → critic passes → approve; oldest first, at most maxParallel preparing', () => {
  const b = prepBoard('a', 'b', 'c');
  assert.deepEqual(prepJobs(reconcile(b, auto())), ['architect-a:plan', 'architect-b:plan']);
  assert.equal(b.features.a.state, 'planning');
  assert.deepEqual(prepJobs(reconcile(b, auto())), [], 'c waits for a free prep slot');
  assert.ok(reconcile(b, auto()).every((a) => a.do !== 'job'));
  assert.deepEqual(prepJobs(ev(b, 'planned a: 3 tasks, 2 waves', auto())), ['reviewer-a:plan-review']);
  assert.deepEqual(prepJobs(ev(b, 'plan-reviewed a: 0 blockers, 1 should, 0 nits → /p.md', auto())), ['stop:reviewer-a', 'approve:a']);
  assert.equal(b.features.a.prep, 'approve');
  b.features.a.state = 'ready'; b.features.a.prep = null; // what the approve action does
  assert.deepEqual(prepJobs(reconcile(b, auto())), ['architect-c:plan'], 'a free slot: c starts preparing');
});

test('autopilot: critic findings → one revision → second critic; still findings → needs you', () => {
  const b = prepBoard('a');
  reconcile(b, auto()); ev(b, 'planned a: 3 tasks', auto());
  assert.deepEqual(prepJobs(ev(b, 'plan-reviewed a: 2 blockers, 0 should → /p.md', auto())), ['stop:reviewer-a', 'architect-a:plan:revise']);
  assert.deepEqual(prepJobs(ev(b, 'planned a: 3 tasks', auto())), ['reviewer-a:plan-review']);
  const out = ev(b, 'plan-reviewed a: 1 blockers → /p.md', auto());
  assert.deepEqual(prepJobs(out), ['stop:reviewer-a', 'stop:architect-a']);
  assert.equal(b.features.a.state, 'needs-you');
  assert.match(b.features.a.attention, /1 required finding left after one revision/);
  assert.ok(out.some((a) => a.do === 'notify'));
});

test('autopilot: the architect asks for research → researcher → go: planned again; blocked → needs you', () => {
  const b = prepBoard('a', 'z');
  b.features.z.on_hold = 'later';
  reconcile(b, auto());
  assert.deepEqual(prepJobs(ev(b, 'needs-research a: the share-sheet API is untried', auto())), ['stop:architect-a', 'researcher-a:research']);
  assert.equal(b.features.a.state, 'researching');
  assert.deepEqual(prepJobs(ev(b, 'researched a: caveats → /r.md', auto())), ['stop:researcher-a']);
  assert.equal(b.features.a.state, 'specced');
  assert.deepEqual(prepJobs(reconcile(b, auto())), ['architect-a:plan'], 'planned again on the research; z stays on hold');
  assert.equal(b.features.a.critics, 0);
  ev(b, 'needs-research a: again', auto());
  assert.equal(b.features.a.state, 'needs-you', 'research runs once');
  const c = prepBoard('c'); reconcile(c, auto()); ev(c, 'needs-research c: x', auto());
  ev(c, 'researched c: blocked → /r.md', auto());
  assert.equal(c.features.c.state, 'needs-you');
});

test('autopilot: a crashed prep agent is restarted; one the dispatcher stopped is not', () => {
  const b = prepBoard('a');
  reconcile(b, auto());
  assert.equal(ev(b, 'agent architect-a exited', auto())[0].do, 'restart');
  ev(b, 'planned a: 1 task', auto()); ev(b, 'plan-reviewed a: 0 blockers', auto());
  assert.ok(!ev(b, 'agent reviewer-a exited', auto()).some((a) => a.do === 'restart'));
  assert.ok(!ev(b, 'agent architect-a exited', auto()).some((a) => a.do === 'restart'), 'stopped after approval');
});

test('autopilot starts Ready features even with auto_start off', () => {
  const b = board(['r', ['T1']]);
  b.features.r.state = 'ready';
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: false, autopilot: true }))), ['builder-r:build:r']);
});

test('autopilot from ready: specced features wait for the lead; Ready ones still start', () => {
  const b = prepBoard('a');
  assert.deepEqual(prepJobs(reconcile(b, auto({ autopilotPlans: false }))), []);
  assert.equal(b.features.a.state, 'specced');
  const r = board(['r', ['T1']]);
  r.features.r.state = 'ready';
  assert.deepEqual(kinds(reconcile(r, ctx({ autoStart: false, autopilot: true, autopilotPlans: false }))), ['builder-r:build:r']);
});

test('autopilot report grammar', () => {
  assert.deepEqual(parseReport('needs-research a: untried API'), { kind: 'needs-research', slug: 'a', why: 'untried API' });
  assert.deepEqual(parseReport('researched a: caveats → /r.md'), { kind: 'researched', slug: 'a', verdict: 'caveats' });
  assert.deepEqual(parseReport('plan-reviewed a: 3 blockers, 1 should → /p'), { kind: 'plan-reviewed', slug: 'a', blockers: 3 });
});

test('an agent stuck in error with a job in flight is restarted fresh after 5 min, once; again → you', () => {
  const b = board(['a', ['T1']]);
  const t0 = Date.parse('2026-12-02T10:00:00Z'), min = 60_000;
  const at = (m) => ctx({ now: t0 + m * min, stallMinutes: 0 });
  reconcile(b, at(0));
  applyEvent(b, parseReport('agent builder-a error'), at(1));
  assert.deepEqual(reconcile(b, at(4)).filter((x) => x.do === 'restart'), [], 'it may recover by itself');
  applyEvent(b, parseReport('agent builder-a error'), at(5));
  assert.deepEqual(reconcile(b, at(6)).filter((x) => x.do === 'restart'), [{ do: 'restart', agent: 'builder-a', slug: 'a', fresh: true }], 'measured from the first error');
  assert.equal(b.attention['builder-a'], undefined);
  applyEvent(b, parseReport('agent builder-a error'), at(7));
  reconcile(b, at(13));
  assert.equal(b.features.a.state, 'needs-you');
  assert.match(b.features.a.attention, /failed twice/);
  const w = board(['w', ['T1']]);
  reconcile(w, at(0));
  applyEvent(w, parseReport('agent builder-w error'), at(1));
  applyEvent(w, parseReport('agent builder-w working'), at(2));
  assert.deepEqual(reconcile(w, at(10)).filter((x) => x.do === 'restart'), [], 'it recovered');
  const idle = board(['i', []]);
  applyEvent(idle, parseReport('agent reviewer-i error'), at(0));
  assert.deepEqual(reconcile(idle, at(10)).filter((x) => x.do === 'restart'), [], 'no job in flight: nothing to resend');
});

test('[verify] triage in the qa report: flaky is noted; base red is noted, notified and blocks auto-merge', () => {
  assert.deepEqual(parseReport('qa a: pass · flaky: test,lint · base red: e2e'), { kind: 'qa', slug: 'a', pass: true, flaky: ['test', 'lint'], base_red: ['e2e'] });
  assert.deepEqual(parseReport('qa a: pass'), { kind: 'qa', slug: 'a', pass: true, flaky: [], base_red: [] });
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'done a T1 x'); ev(b, 'checked a T1 pass /l'); reconcile(b, ctx());
  ev(b, 'review a: 0 blockers');
  const acts = ev(b, 'qa a: pass · base red: e2e');
  assert.match(acts.find((x) => x.do === 'notify').text, /e2e fails on the base branch too/);
  const r = reconcile(b, ctx({ mergePolicy: { auto: 'always', max_lines: 999, review_paths: [] }, diffStat: () => ({ lines: 1, files: ['x'] }) }));
  assert.equal(b.features.a.state, 'review');
  assert.deepEqual(r.filter((x) => x.do === 'automerge'), [], 'not merged on its own while the base is red');
});

test('failover: a limit restarts the agent on the other vendor with the same job, not counted as a crash', () => {
  assert.deepEqual(parseReport('limit builder-a claude 2026-12-02T15:00:00.000Z 5-hour'), { kind: 'limit', agent: 'builder-a', vendor: 'claude', until: '2026-12-02T15:00:00.000Z', what: '5-hour', handoff: null });
  assert.equal(parseReport('limit builder-a claude - weekly /h/runs/handoff-builder-a.md').handoff, '/h/runs/handoff-builder-a.md');
  assert.equal(parseReport('limit builder-a claude - weekly').until, null);
  assert.deepEqual(parseReport('restored codex'), { kind: 'restored', vendor: 'codex' });
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'agent builder-a error');
  const out = ev(b, 'limit builder-a claude 2026-12-02T15:00:00.000Z 5-hour /h/handoff-builder-a.md', ctx({ isOut: () => false }));
  const r = out.find((x) => x.do === 'restart');
  assert.equal(r.agent, 'builder-a'); assert.equal(r.slug, 'a'); assert.equal(r.fresh, true); assert.match(r.note, /Claude ran out of credits: read \/h\/handoff-builder-a.md first/);
  assert.ok(out.some((x) => x.do === 'notify' && /Claude is out of credits/.test(x.text)));
  assert.equal(b.errored['builder-a'], undefined, 'the error-state restart does not fire on top');
  assert.equal(b.restarts?.['builder-a'], undefined, 'the crash guard is untouched');
  assert.deepEqual(b.failover.out, { claude: { until: '2026-12-02T15:00:00.000Z' } });
  assert.ok(!ev(b, 'limit reviewer-a claude - 5-hour', ctx({ isOut: () => false })).some((x) => x.do === 'notify'), 'notified once per vendor');
  assert.deepEqual(ev(board(['z', []]), 'limit reviewer-z claude - 5-hour', ctx({ isOut: () => false })).filter((x) => x.do === 'restart'), [], 'nothing in flight: nothing to restart');
});

test('failover: both out → the agent waits, nothing new starts, board blocked; one back → its job again', () => {
  const b = board(['a', ['T1']], ['q', ['T1']]);
  reconcile(b, ctx({ maxParallel: 1 }));
  ev(b, 'limit builder-a claude - 5-hour', ctx({ isOut: () => false }));
  const out = ev(b, 'limit builder-a codex - usage /h/handoff-builder-a.md', ctx({ isOut: (v) => v === 'claude' }));
  assert.deepEqual(out.filter((x) => x.do === 'restart'), []);
  assert.deepEqual(b.failover.waiting, { 'builder-a': 'a' });
  assert.equal(attentionState(b), 'blocked');
  b.features.a.state = 'done'; // a slot frees up, but both are out
  assert.deepEqual(reconcile(b, ctx({ maxParallel: 1, paused: true })), []);
  b.features.a.state = 'building';
  const back = ev(b, 'restored codex', ctx({ isOut: (v) => v === 'claude', crewAgents: [] }));
  assert.equal(back.find((x) => x.do === 'restart')?.agent, 'builder-a');
  assert.match(back.find((x) => x.do === 'restart').note, /read \/h\/handoff-builder-a.md first/, 'the handoff waits with it');
  assert.deepEqual(b.failover.waiting, {});
  assert.deepEqual(Object.keys(b.failover.out), ['claude']);
});

test('failover: restored → idle agents on the fallback stop, busy ones switch after their report', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  ev(b, 'limit builder-a claude - 5-hour', ctx({ isOut: () => false }));
  const fallback = ctx({ onFallback: (a) => ['builder-a', 'reviewer-a'].includes(a), crewAgents: ['builder-a', 'reviewer-a'] });
  const back = ev(b, 'restored claude', fallback);
  assert.deepEqual(back.filter((x) => x.do === 'stop').map((x) => x.agent), ['reviewer-a'], 'the builder is mid-build: it keeps going');
  assert.deepEqual(ev(b, 'restored claude', fallback), [], 'already back');
  assert.deepEqual(switchBack(b, 'builder-a', [], fallback), [], 'still in flight');
  b.features.a.inflight.builder = null;
  assert.deepEqual(switchBack(b, 'builder-a', [{ do: 'job', agent: 'builder-a' }], fallback), [], 'a job in this batch keeps it');
  assert.equal(switchBack(b, 'builder-a', [], fallback)[0].do, 'stop');
  assert.deepEqual(switchBack(b, 'builder-a', [], ctx()), [], 'failover off: never');
});

test('priority: the queue starts high before older normal, low last', () => {
  const b = board(['a', ['T1']], ['b', ['T1']], ['c', ['T1']]);
  b.features.a.priority = 'low'; b.features.c.priority = 'high';
  assert.deepEqual(kinds(reconcile(b, ctx({ maxParallel: 2 }))), ['builder-c:build:c', 'builder-b:build:b']);
  assert.equal(b.features.a.state, 'queued');
});

test('priority: auto-start queues a high Ready feature before an older one', () => {
  const b = board(['old', ['T1']], ['hot', ['T1']]);
  Object.assign(b.features.old, { state: 'ready', ready_since: '2026-12-02T09:00:00Z', tasks: { T1: newTask('t', 'queued', { files: ['a'] }) } });
  Object.assign(b.features.hot, { state: 'ready', ready_since: '2026-12-02T09:05:00Z', priority: 'high', tasks: { T1: newTask('t', 'queued', { files: ['b'] }) } });
  assert.deepEqual(kinds(reconcile(b, ctx({ autoStart: true, maxParallel: 1 }))), ['builder-hot:build:hot']);
  assert.equal(b.features.old.state, 'queued');
});

test('priority: autopilot plans high first; a predecessor inherits its successor\'s priority', () => {
  const b = prepBoard('a', 'b', 'c'); // oldest first: a, b, c
  b.features.c.priority = 'high'; b.features.c.after = ['b'];
  assert.deepEqual(prepJobs(reconcile(b, auto({ maxParallel: 1 }))), ['architect-b:plan'], 'b goes first: high c needs it');
});

test('priority: dependencies still win over priority', () => {
  const b = board(['pre', ['T1']], ['hot', ['T1']]);
  b.features.pre.state = 'specced'; b.features.hot.after = ['pre']; b.features.hot.priority = 'high';
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'hot waits for pre');
});

test('"done <slug> fix" mid-build checks the fixing tasks and keeps building (no jump to review)', () => {
  const b = board(['a', ['T1', 'T2', 'T3']]);
  reconcile(b, ctx());
  ev(b, 'done a T1 x'); ev(b, 'checked a T1 fail /l');
  const acts = ev(b, 'done a fix y');
  assert.deepEqual(acts.filter((x) => x.do === 'check').map((x) => x.task), ['T1']);
  assert.equal(b.features.a.phase, 'build');
  assert.equal(b.features.a.tasks.T1.state, 'checking');
  assert.ok(b.features.a.inflight.builder, 'T2 and T3 are still to build');
  assert.deepEqual(kinds(reconcile(b, ctx())), [], 'no review or verify yet');
});

test('agent ended its job without a report → reminded once, ended silently again (10 min) → you; a report closes it', () => {
  const b = board(['a', ['T1']]);
  reconcile(b, ctx());
  const t0 = Date.parse('2026-12-24T15:52:00Z');
  const at = (s) => ctx({ now: t0 + s * 1000 });
  ev(b, 'done a T1 x', at(0)); ev(b, 'checked a T1 pass /l', at(1));
  reconcile(b, at(1)); // → review job for reviewer-a
  const f = b.features.a;
  f.jobs = [{ agent: 'reviewer-a', kind: 'review', sent: new Date(t0 + 1000).toISOString(), done: null }];
  ev(b, 'agent reviewer-a working', at(2)); ev(b, 'agent reviewer-a idle', at(15));
  assert.deepEqual(reconcile(b, at(30)).filter((x) => x.do === 'send'), [], 'waits a minute: a report may be on its way');
  const sends = reconcile(b, at(80)).filter((x) => x.do === 'send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].agent, 'reviewer-a');
  assert.match(sends[0].text, /without the report your review job asks for/);
  assert.deepEqual(reconcile(b, at(200)).filter((x) => x.do === 'send'), [], 'once');
  ev(b, 'agent reviewer-a working', at(210)); ev(b, 'agent reviewer-a idle', at(220));
  reconcile(b, at(300));
  assert.equal(f.state, 'building', 'a second stop waits 10 min');
  reconcile(b, at(830));
  assert.equal(f.state, 'needs-you');
  assert.match(f.attention, /ended its review job twice without a report/);
  const ok = board(['o', ['T1']]);
  reconcile(ok, ctx());
  ok.features.o.jobs = [{ agent: 'builder-o', kind: 'build', sent: new Date(t0).toISOString(), done: new Date(t0 + 5000).toISOString() }];
  ev(ok, 'agent builder-o working', at(0)); ev(ok, 'agent builder-o idle', at(5));
  assert.deepEqual(reconcile(ok, at(120)).filter((x) => x.do === 'send'), [], 'it reported since its last job');
  ok.features.o.jobs.push({ agent: 'builder-o', kind: 'fix', sent: new Date(t0 + 300_000).toISOString(), done: null });
  assert.deepEqual(reconcile(ok, at(301)).filter((x) => x.do === 'send'), [], 'idle from before a new job was sent is not ending it');
});

test('watchdog: a "working" flag of an agent no longer in the crew does not keep it quiet', () => {
  const b = board(['a', ['T1']]);
  const t0 = Date.parse('2026-12-24T15:52:00Z'), min = 60_000;
  reconcile(b, ctx({ now: t0, stallMinutes: 45 }));
  b.worked = { 'architect-a': true }; // stopped while working: its idle event never came
  const notes = (acts) => acts.filter((x) => x.do === 'notify').map((x) => x.text);
  assert.deepEqual(notes(reconcile(b, ctx({ now: t0 + 50 * min, stallMinutes: 45 }))), [], 'without the crew list: as before');
  assert.equal(notes(reconcile(b, ctx({ now: t0 + 50 * min, stallMinutes: 45, crewAgents: ['builder-a'] }))).length, 1);
  assert.equal(b.worked['architect-a'], undefined);
});

test('builder stopped with a task still fixing (went on after a failed check) → sent again with the fix first', () => {
  const b = board(['a', ['T1', 'T2']]);
  reconcile(b, ctx());
  const at = (s) => ctx({ now: Date.parse('2026-12-24T13:00:00Z') + s * 1000 });
  ev(b, 'agent builder-a working', at(0));
  ev(b, 'done a T1 x', at(1)); ev(b, 'checked a T1 fail /l', at(2));
  ev(b, 'done a T2 y', at(3)); ev(b, 'checked a T2 pass /l', at(4));
  ev(b, 'agent builder-a idle', at(5));
  const job = reconcile(b, at(20)).find((x) => x.do === 'job');
  assert.deepEqual(job.args.slice(0, 2), ['--tasks', 'T1']);
  assert.match(job.args[3], /T1 failed their check: fix them first/);
});
