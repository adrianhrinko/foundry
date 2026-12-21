import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { normalizeConfig, parseToml, slotEnv, slotPort } from '../lib/common.mjs';
import { newBoard, newFeature, newTask, freeSlot, slotOf } from '../lib/store.mjs';
import { applyEvent, parseReport, reconcile } from '../lib/rules.mjs';

test('[ports]: optional; env per slot, main = 0; invalid values refused', () => {
  assert.equal(normalizeConfig({}).ports, null);
  assert.deepEqual(slotEnv(normalizeConfig({}), 2), {}, 'no [ports]: nothing changes');
  const cfg = normalizeConfig(parseToml('[ports]\nFIRESTORE_PORT = 8080\nAUTH_PORT = 9099\n'));
  assert.deepEqual(cfg.ports, { stride: 100, vars: { FIRESTORE_PORT: 8080, AUTH_PORT: 9099 } });
  assert.deepEqual(slotEnv(cfg, 0), { FOUNDRY_SLOT: '0', FIRESTORE_PORT: '8080', AUTH_PORT: '9099' });
  assert.deepEqual(slotEnv(cfg, 2), { FOUNDRY_SLOT: '2', FIRESTORE_PORT: '8280', AUTH_PORT: '9299' });
  assert.deepEqual(slotEnv(cfg, null), {}, 'a feature started without a slot keeps the fixed ports');
  assert.deepEqual(slotEnv(normalizeConfig(parseToml('[ports]\nstride = 10\nP = 3000\n')), 1), { FOUNDRY_SLOT: '1', P: '3010' });
  assert.equal(slotPort(cfg, 2, 8080), 8280, 'a [ports] base port moves with the slot');
  assert.equal(slotPort(cfg, 2, 5173), 5173, 'any other port stays');
  assert.equal(slotPort(cfg, 0, 8080), 8080);
  for (const bad of ['[ports]\nstride = 0\n', '[ports]\nP = "x"\n', '[ports]\nP = 70000\n']) {
    assert.throws(() => normalizeConfig(parseToml(bad)), /\[ports\]/);
  }
  assert.throws(() => slotEnv(normalizeConfig(parseToml('[ports]\nP = 65000\n')), 6), /above 65535/);
});

test('slots: lowest free ≥ 1 at start, kept while in progress, freed on merge or drop', () => {
  const b = newBoard('demo', '/repo');
  for (const [i, s] of ['a', 'b', 'c'].entries()) {
    const f = newFeature(s, s, 'quick', 'queued');
    f.queued_at = `2026-12-02T10:0${i}:00Z`; f.tasks.T1 = newTask('T1');
    b.features[s] = f;
  }
  const ctx = { maxRounds: 2, maxParallel: 2, head: () => 'h0' };
  reconcile(b, ctx);
  assert.deepEqual([b.features.a.slot, b.features.b.slot, b.features.c.slot], [1, 2, undefined]);
  applyEvent(b, parseReport('merged a'), ctx);
  assert.equal(b.features.a.slot, null);
  assert.equal(freeSlot(b), 1);
  reconcile(b, ctx);
  assert.equal(b.features.c.slot, 1, 'c reuses the freed slot');
  applyEvent(b, parseReport('closed b'), ctx);
  assert.equal(freeSlot(b), 2);
  assert.equal(slotOf(b, 'main'), 0);
  assert.equal(slotOf(b, 'c'), 1);
  assert.equal(slotOf(b, 'b'), null);
});

test('worktree_setup, check and verify get the feature slot env', () => {
  const S = path.join(import.meta.dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-ports-'));
  const repo = path.join(tmp, 'svc');
  const home = path.join(tmp, 'home');
  const env = { ...process.env, FOUNDRY_HOME: home, FOUNDRY_WORKTREES: path.join(tmp, 'wts') };
  const sh = (cmd, args, cwd = repo) => { const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  fs.mkdirSync(repo);
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(repo, '.foundry.toml'),
    'worktree_setup = ["echo $FOUNDRY_SLOT:$DB_PORT > setup-port.txt"]\n[checks]\nports = "test \\"$DB_PORT\\" = 5632"\n[ports]\nDB_PORT = 5432\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'setup-port.txt\n');
  g(['add', '.']); g(['commit', '-qm', 'init']);
  sh(`${S}/board`, ['init']);
  sh(`${S}/board`, ['feature', 'add', 'v', '--title', 'V']);
  sh(`${S}/board`, ['task', 'add', 'v', 'T1', '--title', 't', '--contract', JSON.stringify({ acceptance: ['test "$FOUNDRY_SLOT:$DB_PORT" = 2:5632'] })]);
  const file = path.join(home, 'svc', 'board.json');
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  b.features.v.slot = 2;
  fs.writeFileSync(file, JSON.stringify(b));

  const w = sh(`${S}/worktree`, ['create', 'v']);
  assert.equal(w.code, 0, w.out);
  const wt = sh(`${S}/worktree`, ['path', 'v']).out.trim();
  assert.equal(fs.readFileSync(path.join(wt, 'setup-port.txt'), 'utf8').trim(), '2:5632');
  fs.writeFileSync(path.join(wt, 'x.txt'), 'x'); g(['add', 'x.txt'], wt); g(['commit', '-qm', 'x'], wt);
  const c = sh(`${S}/check`, ['v', 'T1'], wt);
  assert.equal(c.code, 0, c.out);
  const v = sh(`${S}/verify`, ['v'], wt);
  assert.equal(v.code, 0, v.out);
});

test('a feature agent gets its slot env', async () => {
  const { agentArgv } = await import('../lib/agents.mjs');
  process.env.FOUNDRY_CREW_CMD = '["fake"]';
  try {
    const argv = agentArgv({ agent: 'builder-v', project: 'p', repo: '/r', cfg: {}, env: { FOUNDRY_SLOT: '2', DB_PORT: '5632' } });
    assert.ok(argv.includes('FOUNDRY_SLOT=2') && argv.includes('DB_PORT=5632'));
    assert.ok(argv.indexOf('DB_PORT=5632') < argv.indexOf('fake'), 'env comes before the command');
  } finally { delete process.env.FOUNDRY_CREW_CMD; }
});

test('every crew agent gets the shared crew rules appended to its system prompt', async () => {
  const { agentArgv, ROOT } = await import('../lib/agents.mjs');
  const argv = agentArgv({ agent: 'reviewer-v', project: 'p', repo: '/r', cfg: {}, env: {} });
  const i = argv.indexOf('--append-system-prompt-file');
  assert.ok(i > 0);
  assert.equal(argv[i + 1], path.join(ROOT, 'references', 'crew-rules.md'));
  assert.match(fs.readFileSync(argv[i + 1], 'utf8'), /foundry crew: rules for every role/);
});
