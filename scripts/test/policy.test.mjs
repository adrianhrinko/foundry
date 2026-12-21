import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeDecision, globToRegExp } from '../lib/policy.mjs';
import { normalizeConfig } from '../lib/common.mjs';

const policy = (o = {}) => ({ ...normalizeConfig({}).merge, ...o });
const ready = (o = {}) => ({ lane: 'quick', review: { status: 'pass' }, qa: { status: 'pass' }, decisions: [], tasks: { T1: { round: 0 } }, round: 0, ...o });
const small = { lines: 12, files: ['src/date.ts', 'src/date.test.ts'] };

test('globToRegExp', () => {
  assert.ok(globToRegExp('**/auth/**').test('src/auth/login.ts'));
  assert.ok(globToRegExp('**/auth/**').test('auth/x.ts'));
  assert.ok(globToRegExp('**/*.rules').test('firestore.rules'));
  assert.ok(globToRegExp('**/.env*').test('apps/web/.env.local'));
  assert.ok(!globToRegExp('**/*.rules').test('src/rules.ts'));
});

test('default policy is never: everything waits for you', () => {
  assert.equal(normalizeConfig({}).merge.auto, 'never');
  assert.deepEqual(mergeDecision(ready(), policy(), small), { auto: false, why: 'your review (merge policy)' });
});

test('quick policy merges a clean quick feature; standard lane still waits', () => {
  assert.equal(mergeDecision(ready(), policy({ auto: 'quick' }), small).auto, true);
  assert.equal(mergeDecision(ready({ lane: 'standard' }), policy({ auto: 'quick' }), small).auto, false);
});

test('per-feature override beats the policy both ways', () => {
  assert.equal(mergeDecision(ready({ lane: 'standard', auto_merge: 'yes' }), policy(), small).auto, true);
  assert.equal(mergeDecision(ready({ auto_merge: 'yes', decisions: [{ text: 'x' }], round: 2 }), policy(), { lines: 900, files: ['src/a.ts'] }).auto, true,
    'auto-merge on: decisions, fix rounds and size do not hold it');
  assert.match(mergeDecision(ready({ auto_merge: 'yes' }), policy(), { lines: 5, files: ['db/migrations/1.sql'] }).why, /touches db\/migrations/);
  assert.match(mergeDecision(ready({ auto_merge: 'yes', review: { status: 'changes' } }), policy(), small).why, /did not approve/);
  assert.equal(mergeDecision(ready({ auto_merge: 'no' }), policy({ auto: 'always' }), small).auto, false);
});

test('guardrails: any one of them sends it to you, with the reason', () => {
  const p = policy({ auto: 'always' });
  assert.match(mergeDecision(ready({ review: { status: 'changes' } }), p, small).why, /did not approve/);
  assert.match(mergeDecision(ready({ decisions: [{ from: 'architect', text: 'x' }] }), p, small).why, /decisions/);
  assert.match(mergeDecision(ready({ disputed: true }), p, small).why, /dispute/);
  assert.match(mergeDecision(ready({ round: 1, tasks: { T1: { round: 1 } } }), p, small).why, /2 fix rounds/);
  assert.equal(mergeDecision(ready({ round: 1 }), p, small).auto, true, 'one fix round is fine');
  assert.match(mergeDecision(ready(), p, { lines: 400, files: ['a.ts'] }).why, /400 changed lines/);
  assert.match(mergeDecision(ready(), p, { lines: 5, files: ['firestore.rules'] }).why, /touches firestore\.rules/);
  assert.match(mergeDecision(ready(), p, null).why, /unknown/);
  assert.throws(() => normalizeConfig({ merge: { auto: 'sometimes' } }), /\[merge\] auto/);
});

test('autopilot: approved + green merges whatever its size or decisions; review_paths still wait', () => {
  const p = policy({ autopilot: true });
  const big = { lines: 900, files: ['src/a.ts'] };
  assert.equal(mergeDecision(ready({ lane: 'full', decisions: [{ text: 'x' }], round: 2 }), p, big).auto, true);
  assert.match(mergeDecision(ready(), p, { lines: 5, files: ['firestore.rules'] }).why, /touches firestore.rules/);
  assert.equal(mergeDecision(ready({ review: { status: 'changes' } }), p, big).auto, false);
  assert.equal(mergeDecision(ready({ auto_merge: 'no' }), p, big).auto, false, 'per-feature no still wins');
});
