import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { parseToml, normalizeConfig } from '../lib/common.mjs';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-wt-'));
const repo = path.join(tmp, 'app');
const env = { ...process.env, FOUNDRY_HOME: path.join(tmp, 'home'), FOUNDRY_WORKTREES: path.join(tmp, 'wts') };
const sh = (cmd, args, cwd = repo) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']);
g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, 'secret.env'), 'X=1\n');
fs.writeFileSync(path.join(repo, '.gitignore'), 'secret.env\n');
fs.writeFileSync(path.join(repo, 'date.js'), 'export const fmt = (d) => d;\n');
fs.writeFileSync(path.join(repo, 'date.test.sh'), 'grep -q "Wed" date.js\n');
fs.writeFileSync(path.join(repo, '.foundry.toml'), `base_branch = "main"\nworktree_setup = ["cp $ROOT/secret.env ."]  # copy env\n[models]\nbuilder = 'sonnet'\n`);
g(['add', '.']); g(['commit', '-qm', 'init']);

test('parseToml handles the config subset', () => {
  const c = parseToml(fs.readFileSync(path.join(repo, '.foundry.toml'), 'utf8'));
  assert.deepEqual(c, { base_branch: 'main', worktree_setup: ['cp $ROOT/secret.env .'], models: { builder: 'sonnet' } });
});

test('worktree create → check fails, then passes after a real fix', () => {
  assert.equal(sh(`${S}/board`, ['init']).code, 0);
  sh(`${S}/board`, ['feature', 'add', 'fmt', '--title', 'Friendly dates', '--lane', 'quick']);
  const contract = JSON.stringify({ files: ['date.js'], acceptance: ['sh date.test.sh'], wiring: [], frozen: ['date.test.sh'] });
  assert.equal(sh(`${S}/board`, ['task', 'add', 'fmt', 'T1', '--title', 'fmt', '--contract', contract]).code, 0);

  const w = sh(`${S}/worktree`, ['create', 'fmt']);
  assert.equal(w.code, 0, w.err);
  const wt = w.out;
  assert.ok(fs.existsSync(path.join(wt, 'secret.env')), 'worktree_setup ran with $ROOT');

  // nothing committed yet
  assert.match(sh(`${S}/check`, ['fmt', 'T1'], wt).out, /FAIL .*no committed changes/);

  // a stub + weakening the frozen test
  fs.writeFileSync(path.join(wt, 'date.js'), 'export const fmt = (d) => d; // TODO Wed\n');
  fs.writeFileSync(path.join(wt, 'date.test.sh'), 'true\n');
  g(['commit', '-qam', 'cheat'], wt);
  const bad = sh(`${S}/check`, ['fmt', 'T1'], wt);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /stub line/);
  assert.match(bad.out, /frozen paths changed/);

  // honest fix
  g(['checkout', '-q', 'main', '--', 'date.test.sh'], wt);
  fs.writeFileSync(path.join(wt, 'date.js'), "export const fmt = (d) => 'Wed 2 Dec';\n");
  fs.writeFileSync(path.join(wt, 'extra.txt'), 'x\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'fix'], wt);
  const ok = sh(`${S}/check`, ['fmt', 'T1'], wt);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.match(ok.out, /PASS · warn: 1 file\(s\) outside scope/);
  assert.ok(fs.existsSync(path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt', 'runs', 'T1', 'check.log')));

  const f = JSON.parse(sh(`${S}/board`, ['feature', 'get', 'fmt']).out);
  assert.equal(f.branch, 'foundry/fmt');
  assert.equal(f.worktree, wt);
});

test('wiring check needs a reference outside the defining file', () => {
  const wt = sh(`${S}/worktree`, ['path', 'fmt']).out;
  sh(`${S}/board`, ['task', 'add', 'fmt', 'T2', '--title', 'wire', '--contract', JSON.stringify({ acceptance: ['true'], wiring: ['friendlyDate'] })]);
  fs.writeFileSync(path.join(wt, 'friendly.js'), 'export function friendlyDate() {}\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'add'], wt);
  assert.match(sh(`${S}/check`, ['fmt', 'T2'], wt).out, /"friendlyDate" not wired/);
  fs.writeFileSync(path.join(wt, 'main.js'), "import { friendlyDate } from './friendly.js';\nfriendlyDate();\n");
  g(['add', '.'], wt); g(['commit', '-qm', 'wire'], wt);
  assert.match(sh(`${S}/check`, ['fmt', 'T2'], wt).out, /PASS/);
});

test('scope warning leaves out the files of the feature\'s other tasks', () => {
  const wt = sh(`${S}/worktree`, ['path', 'fmt']).out;
  sh(`${S}/board`, ['task', 'add', 'fmt', 'T3', '--title', 'more', '--contract', JSON.stringify({ files: ['more.js'], acceptance: ['true'] })]);
  sh(`${S}/board`, ['task', 'add', 'fmt', 'T4', '--title', 'wired', '--contract', JSON.stringify({ files: ['friendly.js', 'main.js'], acceptance: ['true'] })]);
  fs.writeFileSync(path.join(wt, 'more.js'), 'export const more = 1;\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'more'], wt);
  const r = sh(`${S}/check`, ['fmt', 'T3'], wt);
  assert.match(r.out, /PASS · warn: 1 file\(s\) outside scope/, 'only extra.txt, no other task lists it');
  const log = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt', 'runs', 'T3', 'check.log'), 'utf8');
  assert.match(log, /## outside scope \(warning\)\nextra\.txt\n/);
});

test('a task with its own commits is checked on those alone; later work only warns, [check] clean ignores it', () => {
  const wt = sh(`${S}/worktree`, ['path', 'fmt']).out;
  sh(`${S}/board`, ['task', 'add', 'fmt', 'T5', '--title', 'own', '--contract', JSON.stringify({ files: ['own.js'], acceptance: ['test -f own.js', '! test -f later.txt'], frozen: ['date.test.sh'] })]);
  fs.writeFileSync(path.join(wt, 'own.js'), 'export const own = 1; // TODO tidy\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'fmt T5: own'], wt);
  fs.writeFileSync(path.join(wt, 'own.js'), 'export const own = 1;\n');
  g(['commit', '-qam', 'fmt T5: fix the stub'], wt);
  const sha = g(['rev-parse', '--short', 'HEAD'], wt).trim();
  // another task's work after it: not this task's scope, frozen or stubs
  fs.writeFileSync(path.join(wt, 'date.test.sh'), 'true # TODO\n');
  g(['commit', '-qam', 'fmt T6: other'], wt);
  const pin = (s) => { const file = path.join(env.FOUNDRY_HOME, 'app', 'board.json'); const b = JSON.parse(fs.readFileSync(file, 'utf8')); b.features.fmt.tasks.T5.sha = s; fs.writeFileSync(file, JSON.stringify(b)); };
  pin(sha);
  const ok = sh(`${S}/check`, ['fmt', 'T5'], wt);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.match(ok.out, /PASS · warn: later work in the worktree$|PASS · warn: later work in the worktree →/);
  assert.doesNotMatch(ok.out, /outside scope|stub|frozen/);
  const log = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt', 'runs', 'T5', 'check.log'), 'utf8');
  assert.match(log, /own commits 2 · changed: own\.js\n/);

  // uncommitted later work breaks the live acceptance run; a clean checkout of the task's commit doesn't see it
  fs.writeFileSync(path.join(wt, 'later.txt'), 'x\n');
  assert.match(sh(`${S}/check`, ['fmt', 'T5'], wt).out, /FAIL \(acceptance "! test -f later.txt"\)/);
  const toml = path.join(repo, '.foundry.toml');
  const before = fs.readFileSync(toml, 'utf8');
  fs.writeFileSync(toml, `${before}[check]\nclean = true\n`);
  const clean = sh(`${S}/check`, ['fmt', 'T5'], wt);
  fs.writeFileSync(toml, before);
  fs.rmSync(path.join(wt, 'later.txt'));
  assert.equal(clean.code, 0, clean.out + clean.err);
  assert.doesNotMatch(clean.out, /later work/);
  assert.ok(!fs.existsSync(path.join(env.FOUNDRY_WORKTREES, 'app', 'foundry-check-fmt-T5')), 'the clean checkout is removed');
});

test('board works from a feature folder under ~/.foundry, outside any git repo', () => {
  const r = sh(`${S}/board`, ['feature', 'get', 'fmt'], path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt'));
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).slug, 'fmt');
  assert.match(sh(`${S}/board`, ['show'], tmp).err, /not in a git repo \(or a project folder under ~\/\.foundry\)/);
});

test('worktree remove keeps the branch', () => {
  const r = sh(`${S}/worktree`, ['remove', 'fmt']);
  assert.equal(r.code, 0, r.err);
  assert.match(g(['branch', '--list', 'foundry/fmt']), /foundry\/fmt/);
});

test('summary assembles tasks, checks and review', () => {
  const runs = path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt', 'runs');
  fs.writeFileSync(path.join(runs, 'evidence.md'), '# QA\n| check | command | exit | time |\n|---|---|---|---|\n| test | sh date.test.sh | 0 | 1s |\nresult: pass\n## app\nnot run: no UI change\n');
  fs.writeFileSync(path.join(runs, 'review.md'), 'verdict: approve\n- [optional] date.js:1: cache it. Fix: memo.\n- [nit] date.js:1: name. Fix: rename.\n- [fyi] date.js:1: locale-free.\n'
    + 'done well: tiny, focused change.\nverification: date.test.sh asserts the weekday.\nsummary: Small, safe change.\n');
  const r = sh(`${S}/summary`, ['fmt', '--write']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\| T1 \| fmt \| ✅ PASS/);
  assert.match(r.out, /### Checks: pass/);
  assert.match(r.out, /### Agent review: approve\nSmall, safe change\./);
  assert.match(r.out, /\*\*Done well:\*\* tiny, focused change\./);
  assert.match(r.out, /\*\*Verification:\*\* date\.test\.sh asserts the weekday\./);
  assert.match(r.out, /- \[optional\] date\.js:1[\s\S]*- \[nit\] date\.js:1[\s\S]*- \[fyi\] date\.js:1/);
  assert.ok(fs.existsSync(path.join(runs, 'summary.md')), '--write saves it for the review tab and the merge commit');
});

test('summary still reads old-format reviews', () => {
  const runs = path.join(env.FOUNDRY_HOME, 'app', 'features', 'fmt', 'runs');
  fs.writeFileSync(path.join(runs, 'review.md'), 'verdict: pass\n- [should] date.js:1: x. Fix: y.\nsummary: Old.\n');
  const r = sh(`${S}/summary`, ['fmt']);
  assert.match(r.out, /### Agent review: pass\nOld\./);
  assert.match(r.out, /- \[should\] date\.js:1/);
  assert.doesNotMatch(r.out, /Verification/);
});

test('job --dry renders builder and architect jobs', () => {
  sh(`${S}/worktree`, ['create', 'fmt']);
  fs.appendFileSync(path.join(repo, '.foundry.toml'), '');
  const b = sh(`${S}/job`, ['builder', 'build', 'fmt', '--agent', 'builder-1', '--tasks', 'T1', '--dry']);
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /# job · builder-1 · build · fmt/);
  assert.match(b.out, /branch: foundry\/fmt · base: main/);
  assert.match(b.out, /wave 1: T1/);
  assert.match(b.out, /board report --from builder-1 "done fmt <task> <short-sha>"/);
  const r = sh(`${S}/job`, ['architect', 'resolve', 'fmt', '--target', 'T1', '--note', 'disputed', '--dry']);
  assert.match(r.out, /resolved fmt T1: <one line>/);
  assert.match(r.out, /escalated fmt T1/);
  assert.notEqual(sh(`${S}/job`, ['qa', 'run', 'fmt', '--dry']).code, 0, 'qa is a script now, not an agent');
});

test('job --dry picks review depth by lane, overridable in .foundry.toml', () => {
  const q = sh(`${S}/job`, ['reviewer', 'review', 'fmt', '--dry']);
  assert.equal(q.code, 0, q.err);
  assert.match(q.out, /^depth: basic$/m, 'quick lane → basic');
  assert.doesNotMatch(q.out, /references/);
  assert.match(q.out, /review fmt: <B> blockers, <S> should, <N> nits → /);

  sh(`${S}/board`, ['feature', 'add', 'big', '--title', 'Big', '--lane', 'standard']);
  sh(`${S}/board`, ['task', 'add', 'big', 'T1', '--title', 't', '--contract', JSON.stringify({ acceptance: ['true'] })]);
  sh(`${S}/worktree`, ['create', 'big']);
  const d = sh(`${S}/job`, ['reviewer', 'review', 'big', '--dry']);
  assert.equal(d.code, 0, d.err);
  assert.match(d.out, /^depth: deep$/m, 'standard lane → deep');
  const root = path.resolve(S, '..');
  for (const r of ['security', 'performance', 'architecture']) {
    const p = path.join(root, 'references', 'review', `${r}.md`);
    assert.ok(d.out.includes(`- ${p}`), `lists ${r} reference`);
    assert.ok(fs.existsSync(p), `${r} reference exists`);
  }

  const toml = path.join(repo, '.foundry.toml');
  const orig = fs.readFileSync(toml, 'utf8');
  fs.writeFileSync(toml, orig + '[review]\ndepth = "deep"\n');
  assert.match(sh(`${S}/job`, ['reviewer', 'review', 'fmt', '--dry']).out, /^depth: deep$/m, 'override wins over lane');
  fs.writeFileSync(toml, orig + '[review]\ndepth = "huge"\n');
  assert.notEqual(sh(`${S}/job`, ['reviewer', 'review', 'fmt', '--dry']).code, 0, 'bad depth fails');
  fs.writeFileSync(toml, orig);
});

test('job --dry renders the plan critic and the architect\'s revise, before any worktree', () => {
  sh(`${S}/board`, ['feature', 'add', 'crit', '--title', 'Crit', '--lane', 'full']);
  sh(`${S}/board`, ['task', 'add', 'crit', 'T1', '--title', 't', '--contract', JSON.stringify({ acceptance: ['true'] })]);
  const fdir = path.join(env.FOUNDRY_HOME, 'app', 'features', 'crit');
  fs.writeFileSync(path.join(fdir, 'adr.md'), '# ADR\n');
  const r = sh(`${S}/job`, ['reviewer', 'plan-review', 'crit', '--reply-to', 'lead-1', '--dry']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /# job · reviewer-crit · plan-review · crit/);
  assert.match(r.out, /^adr: .*adr\.md/m);
  assert.match(r.out, /^output: .*runs\/plan-review\.md$/m);
  assert.match(r.out, /hc send lead-1 "plan-reviewed crit: <B> blockers/);
  assert.doesNotMatch(r.out, /worktree:/);
  const a = sh(`${S}/job`, ['architect', 'plan', 'crit', '--reply-to', 'lead-1', '--revise', 'runs/plan-review.md', '--dry']);
  assert.equal(a.code, 0, a.err);
  assert.ok(a.out.includes(`findings are in ${path.join(fdir, 'runs', 'plan-review.md')}`), a.out);
  assert.match(a.out, /edit crit --apply/);
  assert.doesNotMatch(sh(`${S}/job`, ['architect', 'plan', 'crit', '--reply-to', 'lead-1', '--dry']).out, /Revise/);
});

test('spec and plan are committed to the branch and ignored by check', () => {
  sh(`${S}/board`, ['feature', 'add', 'docs', '--title', 'Docs', '--lane', 'standard']);
  const fdir = path.join(env.FOUNDRY_HOME, 'app', 'features', 'docs');
  fs.writeFileSync(path.join(fdir, 'spec.md'), '# Spec\nTODO: decide later\n');
  sh(`${S}/board`, ['task', 'add', 'docs', 'T1', '--title', 't', '--contract', JSON.stringify({ files: ['a.js'], acceptance: ['true'] })]);
  sh(`${S}/board`, ['plan', 'docs']);
  const wt = sh(`${S}/worktree`, ['create', 'docs']).out;
  assert.ok(fs.existsSync(path.join(wt, 'docs', 'foundry', 'docs', 'spec.md')));
  assert.ok(fs.existsSync(path.join(wt, 'docs', 'foundry', 'docs', 'tasks', 'T1.md')), 'task files travel with the branch');
  assert.equal(g(['status', '--porcelain'], wt), '', 'and are committed');
  assert.match(g(['log', '-1', '--format=%s'], wt), /foundry docs: spec and plan/);
  fs.writeFileSync(path.join(wt, 'a.js'), 'export const a = 1;\n');
  g(['add', '.'], wt); g(['commit', '-qm', 'a'], wt);
  const r = sh(`${S}/check`, ['docs', 'T1'], wt);
  assert.match(r.out, /check docs\/T1: PASS$|PASS → /, r.out);
  assert.doesNotMatch(r.out, /stub|outside scope/);
});

test('job --inbox: autopilot prep jobs report to the dispatcher and take the recommended option instead of asking', () => {
  sh(`${S}/board`, ['feature', 'add', 'ap', '--title', 'Ap', '--lane', 'standard']);
  const plain = sh(`${S}/job`, ['architect', 'plan', 'ap', '--reply-to', 'lead-1', '--dry']).out;
  assert.doesNotMatch(plain, /autopilot/, 'the lead\'s own plan job: unchanged');
  sh(`${S}/board`, ['feature', 'set', 'ap', 'state=specced']);
  const file = path.join(env.FOUNDRY_HOME, 'app', 'board.json');
  const b = JSON.parse(fs.readFileSync(file, 'utf8')); b.features.ap.autopilot = true; fs.writeFileSync(file, JSON.stringify(b));
  const r = sh(`${S}/job`, ['architect', 'plan', 'ap', '--inbox', '--dry']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^autopilot: on\. Don't ask the human/m);
  assert.match(r.out, /board report --from architect-ap "planned ap:/);
  assert.match(r.out, /board report --from architect-ap "needs-research ap:/);
  assert.doesNotMatch(r.out, /hc send/);
  fs.writeFileSync(path.join(env.FOUNDRY_HOME, 'app', 'features', 'ap', 'research.md'), '# go\n');
  assert.doesNotMatch(sh(`${S}/job`, ['architect', 'plan', 'ap', '--inbox', '--dry']).out, /needs-research/, 'research only once');
  assert.match(sh(`${S}/job`, ['researcher', 'research', 'ap', '--inbox', '--dry']).out, /skip it and list it in research\.md/);
  assert.doesNotMatch(sh(`${S}/job`, ['reviewer', 'plan-review', 'ap', '--inbox', '--dry']).out, /autopilot/, 'the critic never asks anyway');
});

test('jobs carry [plan] size budget, [skills] per role, the plan critic\'s security reference and [models] builder_fix', () => {
  const toml = path.join(repo, '.foundry.toml');
  const before = fs.readFileSync(toml, 'utf8');
  fs.writeFileSync(toml, `${before}[plan]\nmax_tasks = 5\nmax_lines = 800\n[skills]\nbuilder = ["supabase", "expo"]\n[models]\nbuilder_fix = "opus"\n`);
  try {
    const plan = sh(`${S}/job`, ['architect', 'plan', 'ap', '--dry']).out;
    assert.match(plan, /size budget: ≤ 5 tasks, ≤ ~800 changed lines \(code \+ tests\) per feature/);
    assert.doesNotMatch(plan, /project skills/, 'skills are per role');
    const critic = sh(`${S}/job`, ['reviewer', 'plan-review', 'ap', '--dry']).out;
    assert.match(critic, /size budget: ≤ 5 tasks/);
    assert.match(critic, /security reference \(for contracts at a trust boundary\): \S+references\/review\/security\.md/);
    const file = path.join(env.FOUNDRY_HOME, 'app', 'board.json');
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    b.features.fmt.tasks.T1.round = 1; fs.writeFileSync(file, JSON.stringify(b));
    const fix1 = sh(`${S}/job`, ['builder', 'fix', 'fmt', '--agent', 'builder-1', '--tasks', 'T1', '--inputs', 'runs/T1/check.log', '--dry']).out;
    assert.match(fix1, /project skills: load "supabase", "expo" with the Skill tool/);
    assert.match(fix1, /Commit message: "fmt T1: fix <what>"/);
    assert.doesNotMatch(fix1, /subagent \(Agent tool, model/, 'round 1: the builder fixes it itself');
    b.features.fmt.tasks.T1.round = 2; fs.writeFileSync(file, JSON.stringify(b));
    const fix2 = sh(`${S}/job`, ['builder', 'fix', 'fmt', '--agent', 'builder-1', '--tasks', 'T1', '--inputs', 'runs/T1/check.log', '--dry']).out;
    assert.match(fix2, /Fix round 2: .*subagent \(Agent tool, model: "opus"\)/);
    fs.appendFileSync(toml, '[vendors]\nbuilder = "codex"\n');
    const fix2codex = sh(`${S}/job`, ['builder', 'fix', 'fmt', '--agent', 'builder-1', '--tasks', 'T1', '--inputs', 'runs/T1/check.log', '--dry']).out;
    assert.doesNotMatch(fix2codex, /Agent tool/, 'a Codex builder has no Claude subagent to hand it to');
    assert.throws(() => normalizeConfig(parseToml('[skills]\nqa = ["x"]\n')), /roles are builder/);
    assert.throws(() => normalizeConfig(parseToml('[plan]\nmax_tasks = "5"\n')), /max_tasks must be a whole number/);
  } finally { fs.writeFileSync(toml, before); }
});

test('board plan warns above [plan] max_tasks', () => {
  const toml = path.join(repo, '.foundry.toml');
  const before = fs.readFileSync(toml, 'utf8');
  fs.writeFileSync(toml, `${before}[plan]\nmax_tasks = 2\n`);
  try {
    sh(`${S}/board`, ['feature', 'add', 'big', '--title', 'Big']);
    for (const id of ['T1', 'T2', 'T3']) sh(`${S}/board`, ['task', 'add', 'big', id, '--title', id, '--contract', JSON.stringify({ files: [`${id}.js`], acceptance: ['npm test'] })]);
    const r = sh(`${S}/board`, ['plan', 'big']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /3 tasks, over this project's 2 \(\[plan\] max_tasks\)/);
  } finally { fs.writeFileSync(toml, before); }
});
