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
