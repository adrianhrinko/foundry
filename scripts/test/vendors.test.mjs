import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-vendors-'));
process.env.FOUNDRY_HOME = path.join(tmp, 'home');
process.env.FOUNDRY_WORKTREES = path.join(tmp, 'wt');
process.env.CODEX_HOME = path.join(tmp, 'codex');
process.env.CLAUDE_PROJECTS_DIR = path.join(tmp, 'claude-projects');
delete process.env.FOUNDRY_CREW_CMD;
fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), '{}');

const { normalizeConfig, parseToml } = await import('../lib/common.mjs');
const { agentArgv, codexHome, roleInstructions, vendorOf, ROOT } = await import('../lib/agents.mjs');
const { effort } = await import('../lib/usage.mjs');
const repo = path.join(tmp, 'demo');

test('[vendors]: claude by default; only roles and known CLIs; [codex] writable takes absolute or ~/ paths', () => {
  const cfg = normalizeConfig({});
  assert.equal(vendorOf(cfg, 'builder'), 'claude');
  assert.equal(vendorOf(normalizeConfig(parseToml('[vendors]\nbuilder = "codex"\n')), 'builder'), 'codex');
  assert.throws(() => normalizeConfig(parseToml('[vendors]\nbuilder = "gemini"\n')), /\[vendors\] builder/);
  assert.throws(() => normalizeConfig(parseToml('[vendors]\nlead = "codex"\n')), /\[vendors\] lead: roles/);
  assert.deepEqual(normalizeConfig({}).codex.writable, []);
  assert.throws(() => normalizeConfig(parseToml('[codex]\nwritable = ["rel/path"]\n')), /\[codex\] writable/);
});

test('agentArgv: claude unchanged; codex gets its own CODEX_HOME, role instructions, model, author and first message', () => {
  const claude = agentArgv({ agent: 'builder-x', project: 'demo', repo, cfg: normalizeConfig({}) });
  assert.ok(claude.includes('claude') && claude.includes('fy:builder') && !claude.includes('codex'));
  const cfg = normalizeConfig(parseToml('[vendors]\nbuilder = "codex"\n[models]\nbuilder = "gpt-x"\n'));
  const a = agentArgv({ agent: 'builder-x', project: 'demo', repo, cfg, first: 'job /f.md', env: { FOUNDRY_SLOT: '1' } });
  const i = a.indexOf('codex');
  assert.deepEqual(a.slice(i, i + 2), ['codex', '--no-daemon']);
  assert.ok(a.includes(`CODEX_HOME=${path.join(process.env.FOUNDRY_HOME, 'demo', 'codex-home')}`));
  assert.ok(a.includes('FOUNDRY_SLOT=1') && a.includes('FOUNDRY_AGENT=builder-x'));
  assert.ok(a.indexOf('GIT_AUTHOR_NAME=Codex') > a.indexOf('GIT_AUTHOR_NAME=Claude'), 'Codex author set after the crew default, so it wins');
  assert.deepEqual(a.slice(a.indexOf('-m'), a.indexOf('-m') + 2), ['-m', 'gpt-x']);
  assert.equal(a.at(-1), 'job /f.md');
  const di = a[a.indexOf('-c') + 1];
  assert.match(di, /^developer_instructions="/);
  const text = JSON.parse(di.slice('developer_instructions='.length));
  assert.match(text, /^You are a \*\*builder\*\*/, 'frontmatter stripped');
  assert.match(text, /rules for every role/);
  assert.match(text, /when you run in Codex/);
  // the reviewer stays on Claude
  assert.ok(agentArgv({ agent: 'reviewer-x', project: 'demo', repo, cfg }).includes('fy:reviewer'));
});

test('codexHome: rendered config and rules, login linked, extra writable folders; no login → clear error', () => {
  const home = codexHome('demo', repo, normalizeConfig(parseToml('[codex]\nwritable = ["~/.gradle"]\n')));
  const conf = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  const rules = fs.readFileSync(path.join(home, 'rules', 'default.rules'), 'utf8');
  assert.doesNotMatch(conf + rules, /\{\{/);
  assert.match(conf, new RegExp(`"${path.join(process.env.FOUNDRY_WORKTREES, 'demo')}" = "write"`));
  assert.match(conf, /"~\/.gradle" = "write"/);
  assert.match(conf, new RegExp(`\\[projects\\."${repo}"\\]`));
  assert.match(conf, new RegExp(`"${repo}/.git" = "write"`), 'worktree commits write the main repo\'s .git');
  assert.match(rules, new RegExp(`"${path.join(ROOT, 'scripts', 'deploy')}"\\], decision="prompt"`));
  assert.equal(fs.readlinkSync(path.join(home, 'auth.json')), path.join(process.env.CODEX_HOME, 'auth.json'));
  codexHome('demo', repo, normalizeConfig({})); // again: the link stays
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(tmp, 'nowhere');
  try { assert.throws(() => codexHome('other', repo, normalizeConfig({})), /codex login/); } finally { process.env.CODEX_HOME = saved; }
});

const codex = spawnSync('codex', ['--version']).status === 0;
test('codex rules: guarded commands ask, the rest is the sandbox\'s', { skip: !codex && 'codex not installed' }, () => {
  const file = path.join(codexHome('demo', repo, normalizeConfig({})), 'rules', 'default.rules');
  const decision = (...cmd) => JSON.parse(spawnSync('codex', ['execpolicy', 'check', '-r', file, '--', ...cmd], { encoding: 'utf8' }).stdout).decision ?? 'none';
  assert.equal(decision('git', 'push', 'origin', 'main'), 'prompt');
  assert.equal(decision('git', 'branch', '-D', 'x'), 'prompt');
  assert.equal(decision('gh', 'pr', 'merge', '1'), 'prompt');
  assert.equal(decision('npm', 'publish'), 'prompt');
  assert.equal(decision('kill', '123'), 'prompt');
  assert.equal(decision(path.join(ROOT, 'scripts', 'deploy'), 'prod'), 'prompt');
  assert.equal(decision('git', 'commit', '-m', 'x'), 'none');
  assert.equal(decision('ls'), 'none');
});

test('codex loads the rendered config (e.g. globs only take "none")', { skip: !codex && 'codex not installed' }, () => {
  const home = codexHome('demo', repo, normalizeConfig(parseToml('[codex]\nwritable = ["~/.gradle"]\n')));
  const r = spawnSync('codex', ['features', 'list'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.doesNotMatch(r.stderr, /configuration/i); // "failed to load configuration", "Error loading configuration"
});

test('roleInstructions: every role has its own opener (usage.mjs finds Codex sessions by it)', () => {
  for (const role of ['builder', 'reviewer', 'architect', 'researcher']) {
    assert.match(roleInstructions(role), new RegExp(`^You are (a|an|the) \\*\\*${role}\\*\\* in a foundry crew`));
  }
});

test('effort counts Codex crew sessions by cwd and role, cached input apart', () => {
  const wt = path.join(process.env.FOUNDRY_WORKTREES, 'demo', 'feat');
  const dir = path.join(process.env.FOUNDRY_HOME, 'demo', 'codex-home', 'sessions', '2026', '12', '22');
  fs.mkdirSync(dir, { recursive: true });
  const line = (o) => JSON.stringify(o);
  const session = (cwd, role, input, cached, output) => [
    line({ timestamp: '2026-12-22T10:00:00Z', type: 'session_meta', payload: { cwd } }),
    line({ timestamp: '2026-12-22T10:00:00Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `You are the **${role}** in a foundry crew.` }] } }),
    line({ timestamp: '2026-12-22T10:00:05Z', type: 'token_usage_record', payload: { usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } }),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'rollout-a.jsonl'), session(wt, 'reviewer', 1000, 800, 50));
  fs.writeFileSync(path.join(dir, 'rollout-b.jsonl'), session(path.join(tmp, 'elsewhere'), 'reviewer', 9, 0, 9));
  const e = effort(repo, { worktree: wt, jobs: [] });
  assert.deepEqual(e.tokens, { reviewer: { input: 200, output: 50, cache_write: 0, cache_read: 800 } });
});

// Vendor failover ([vendors] failover). Messages below are real (Claude Code 2.1.330 transcripts, 2026-12).
const V = await import('../lib/vendors.mjs');
const vendorsFile = () => path.join(process.env.FOUNDRY_HOME, 'vendors.json');

test('failover config: off by default, boolean only, not a role', () => {
  assert.equal(normalizeConfig({}).vendors.failover, false);
  assert.equal(normalizeConfig(parseToml('[vendors]\nfailover = true\nbuilder = "codex"\n')).vendors.failover, true);
  assert.throws(() => normalizeConfig(parseToml('[vendors]\nfailover = "yes"\n')), /failover must be true or false/);
});

test('parseClaudeLimit: 5-hour and weekly limits with the reset time in its zone; 429 without "hit your" is not a quota', () => {
  const now = Date.parse('2026-12-21T14:34:05Z'); // 15:34 in Warsaw
  assert.deepEqual(V.parseClaudeLimit("You've hit your weekly limit · resets 10pm (Europe/Warsaw) · out of usage credits", now), { kind: 'weekly', until: '2026-12-21T21:00:00.000Z' });
  assert.deepEqual(V.parseClaudeLimit("You've hit your 5-hour limit · resets 12:20am (Europe/Warsaw) · out of usage credits", now), { kind: '5-hour', until: '2026-12-21T23:20:00.000Z' }, 'past midnight: the next day');
  assert.equal(V.parseClaudeLimit("You've hit your 5-hour limit · resets 12am (Europe/Warsaw)", now).until, '2026-12-21T23:00:00.000Z');
  assert.equal(V.parseClaudeLimit("You've hit your weekly limit · resets Dec 28, 10pm (Europe/Warsaw)", now).until, '2026-12-28T21:00:00.000Z');
  assert.deepEqual(V.parseClaudeLimit("You've hit your 5-hour limit · out of usage credits", now), { kind: '5-hour', until: null });
  assert.equal(V.parseClaudeLimit('API Error: 429 rate_limit_error: too many requests', now), null);
  assert.equal(V.parseClaudeLimit('API Error: Overloaded', now), null);
});

test('parseCodexLimit: rate_limits snapshot or error event; resets_at is epoch seconds', () => {
  const snap = (o) => ({ type: 'token_count', rate_limits: { primary: { used_percent: 3, window_minutes: 43200, resets_at: 1800474974 }, secondary: null, rate_limit_reached_type: null, ...o } });
  assert.equal(V.parseCodexLimit(snap()), null, 'a normal snapshot (real, 3 %)');
  assert.deepEqual(V.parseCodexLimit(snap({ rate_limit_reached_type: 'rate_limit_reached' })), { kind: 'rate_limit_reached', until: new Date(1800474974e3).toISOString() });
  assert.equal(V.parseCodexLimit(snap({ primary: { used_percent: 100, resets_at: 1800000000 } })).until, new Date(1800000000e3).toISOString());
  assert.deepEqual(V.parseCodexLimit({ type: 'error', message: "You've hit your usage limit. Try again at 3:05 PM." }), { kind: 'usage', until: null });
  assert.equal(V.parseCodexLimit({ type: 'error', message: 'stream disconnected' }), null);
});

test('detectLimit: the agent\'s own Claude transcript or Codex rollout, recent entries only', () => {
  const now = Date.parse('2026-12-21T14:34:06Z');
  const cwd = path.join(tmp, 'wt', 'demo', 'feat');
  const dir = path.join(process.env.CLAUDE_PROJECTS_DIR, cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const entry = (ts, text, error = 'rate_limit') => JSON.stringify({ type: 'assistant', timestamp: ts, error, apiErrorStatus: 429, isApiErrorMessage: true, message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } });
  fs.writeFileSync(path.join(dir, 's.jsonl'), `${entry('2026-12-21T09:00:00Z', "You've hit your 5-hour limit · resets 10am (Europe/Warsaw)")}\n`);
  assert.equal(V.detectLimit('claude', { cwd, project: 'demo', since: now, now }), null, 'an old limit is not this error');
  fs.appendFileSync(path.join(dir, 's.jsonl'), `${entry('2026-12-21T14:34:05.535Z', "You've hit your weekly limit · resets 10pm (Europe/Warsaw) · out of usage credits")}\n`);
  assert.deepEqual(V.detectLimit('claude', { cwd, project: 'demo', since: now, now }), { vendor: 'claude', kind: 'weekly', until: '2026-12-21T21:00:00.000Z' });

  const sessions = path.join(process.env.FOUNDRY_HOME, 'demo', 'codex-home', 'sessions', '2026', '12', '21');
  fs.mkdirSync(sessions, { recursive: true });
  const rl = (o) => JSON.stringify({ timestamp: '2026-12-21T14:34:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 100, resets_at: 1800000000 }, rate_limit_reached_type: 'rate_limit_reached', ...o } } });
  fs.writeFileSync(path.join(sessions, 'rollout-other.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { cwd: '/elsewhere' } })}\n${rl()}\n`);
  assert.equal(V.detectLimit('codex', { cwd, project: 'demo', since: now, now }), null, 'another agent\'s session');
  fs.writeFileSync(path.join(sessions, 'rollout-mine.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { cwd } })}\n${rl()}\n`);
  assert.deepEqual(V.detectLimit('codex', { cwd, project: 'demo', since: now, now }), { vendor: 'codex', kind: 'rate_limit_reached', until: new Date(1800000000e3).toISOString() });
});

test('vendorOf with failover: the other vendor while one is out, the configured one when both are out or failover is off; fallback model', () => {
  fs.rmSync(vendorsFile(), { force: true });
  const on = normalizeConfig(parseToml('[vendors]\nfailover = true\n[models]\nbuilder = "opus"\ncodex = "gpt-x"\n'));
  const off = normalizeConfig(parseToml('[models]\nbuilder = "opus"\n'));
  assert.equal(vendorOf(on, 'builder'), 'claude');
  V.markOut('claude', { until: new Date(Date.now() + 3600e3).toISOString(), kind: '5-hour' });
  assert.equal(vendorOf(on, 'builder'), 'codex');
  assert.equal(vendorOf(off, 'builder'), 'claude', 'failover off: unchanged');
  const a = agentArgv({ agent: 'builder-x', project: 'demo', repo, cfg: on });
  assert.ok(a.includes('codex') && a[a.indexOf('-m') + 1] === 'gpt-x' && !a.includes('opus'), 'the role model stays with its vendor');
  V.markOut('codex', { until: null, kind: 'usage' });
  assert.equal(vendorOf(on, 'builder'), 'claude', 'both out: the configured one (the dispatcher holds new work)');
  V.markBack('codex');
  V.markOut('claude', { until: new Date(Date.now() - 1000).toISOString() });
  assert.equal(V.isOut('claude'), false, 'past its reset time');
  assert.equal(vendorOf(on, 'builder'), 'claude');
  V.markBack('claude');
  assert.deepEqual(V.readVendors(), {});
});
