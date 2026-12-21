import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn, execFileSync } from 'node:child_process';
import { normalizeConfig, parseToml, appTarget, expandEnv } from '../lib/common.mjs';

const S = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foundry-verify-'));
const repo = path.join(tmp, 'svc');
const env = { ...process.env, FOUNDRY_HOME: path.join(tmp, 'home'), FOUNDRY_WORKTREES: path.join(tmp, 'wts') };
const sh = (cmd, args, cwd = repo) => { const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }; };
const g = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });

test('config: generic [checks]/[app]/[lock], and the old flat keys still work', () => {
  const c = normalizeConfig(parseToml('[checks]\nlint = "ruff ."\ntest = "pytest"\nbuild = "uv build"\n[app]\nrun = "uvicorn app:app"\n[lock]\nname = "pg"\nchecks = ["test"]\n'));
  assert.deepEqual(Object.keys(c.checks), ['lint', 'test', 'build'], 'file order kept');
  assert.deepEqual([c.app.run, c.lock.name, c.lock.checks], ['uvicorn app:app', 'pg', ['test']]);
  const old = normalizeConfig(parseToml('build = "pnpm build"\nlint = "pnpm lint"\nrun_app = "pnpm dev"\napp_ready = "ready"\n'));
  assert.deepEqual(Object.keys(old.checks), ['lint', 'build']);
  assert.deepEqual(old.app, { run: 'pnpm dev', ready: 'ready' });
  assert.equal(old.lock.name, null);
});

fs.mkdirSync(repo);
g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
fs.writeFileSync(path.join(repo, '.foundry.toml'), '[checks]\nlint = "echo lint-ok"\ntest = "test -f ok.txt || (echo missing ok.txt; exit 3)"\nbuild = "echo built"\n[lock]\nname = "ports-test"\nchecks = ["test"]\n');
g(['add', '.']); g(['commit', '-qm', 'init']);
sh(`${S}/board`, ['init']);
sh(`${S}/board`, ['feature', 'add', 'v', '--title', 'V']);
const wt = () => sh(`${S}/worktree`, ['path', 'v']).out;

test('verify runs every check (even after a failure) and writes evidence', () => {
  assert.equal(sh(`${S}/worktree`, ['create', 'v']).code, 0);
  const r = sh(`${S}/verify`, ['v'], wt());
  assert.equal(r.code, 1);
  assert.match(r.out, /verify v: fail \(lint ✓ test ✗ build ✓\)/);
  const ev = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'svc', 'features', 'v', 'runs', 'evidence.md'), 'utf8');
  assert.match(ev, /\| test \| `test -f ok\.txt.*` \| 3 \|/);
  assert.match(ev, /## test failed[\s\S]*missing ok\.txt/);
  assert.match(ev, /result: fail/);
  fs.writeFileSync(path.join(wt(), 'ok.txt'), 'x');
  g(['add', '.'], wt()); g(['commit', '-qm', 'ok'], wt());
  assert.match(sh(`${S}/verify`, ['v'], wt()).out, /verify v: pass \(lint ✓ test ✓ build ✓\)/);
});

test('a locked check waits for the lock holder (e.g. a running app), then runs', async () => {
  // simulate an app holding the lock from another project
  const holderScript = `import { tryLock } from ${JSON.stringify(path.join(S, 'lib', 'lock.mjs'))}; tryLock('ports-test', { project: 'other', what: 'app main' }); console.log('held'); setTimeout(() => process.exit(0), 3000);`;
  const h = spawn(process.execPath, ['--input-type=module', '-e', holderScript], { env });
  await new Promise((r) => h.stdout.once('data', r));
  const t0 = Date.now();
  const r = await new Promise((resolve) => {
    const p = spawn(`${S}/verify`, ['v'], { cwd: wt(), env });
    let err = '', out = '';
    p.stderr.on('data', (d) => (err += d)); p.stdout.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, err, out }));
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /waiting for lock "ports-test" held by other \(app main\)/);
  assert.ok(Date.now() - t0 >= 2000, 'it waited for the holder');
});

test('try without an [app] fails clearly; --status works', () => {
  assert.match(sh(`${S}/try`, ['--status']).out, /no app running/);
  const r = sh(`${S}/try`, ['main']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /no \[app\]/);
});

test('config: [app.targets.<name>] inherit from [app], first is the default, bad ones refused', () => {
  const c = normalizeConfig(parseToml('[app]   # comment\nrun = "pnpm dev"\nports = [8081]\nprepare = "sim-build"\n[app.targets.sim]  # default\nlabel = "iOS Simulator"\n[app.targets.device]\nlabel = "iPhone"\nprepare = "device-build"\nenv = ["HOST=$HOST_IP", "URL=http://${HOST_IP}:8081"]\n'));
  assert.deepEqual(Object.keys(c).filter((k) => k.startsWith('app.')), [], 'no flat section keys left over');
  assert.deepEqual(c.app.targets.map((x) => x.name), ['sim', 'device']);
  assert.deepEqual(appTarget(c), { run: 'pnpm dev', ports: [8081], prepare: 'sim-build', name: 'sim', label: 'iOS Simulator' });
  const d = appTarget(c, 'device');
  assert.deepEqual([d.run, d.prepare, d.ports], ['pnpm dev', 'device-build', [8081]]);
  assert.deepEqual(expandEnv(d.env, { HOST_IP: '10.0.0.5' }), { HOST: '10.0.0.5', URL: 'http://10.0.0.5:8081' });
  assert.throws(() => appTarget(c, 'web'), /no target "web" \(targets: sim, device\)/);
  const plain = normalizeConfig(parseToml('[app]\nrun = "pnpm dev"\n'));
  assert.deepEqual(appTarget(plain), { name: null, label: 'app', run: 'pnpm dev' }, 'no targets: [app] as today');
  assert.throws(() => appTarget(plain, 'sim'), /no targets defined/);
  assert.throws(() => normalizeConfig(parseToml('[app]\nrun = "x"\n[app.targets.a]\nenv = ["no equals"]\n')), /env must be a list/);
  const only = normalizeConfig(parseToml('[app.targets.web]\nrun = "vite"\n'));
  assert.equal(appTarget(only).run, 'vite', 'targets alone, without [app]');
});

test('try --targets lists them; app-run runs the chosen target with its env, ROOT and HOST_IP', () => {
  const r2 = path.join(tmp, 'multi');
  fs.mkdirSync(r2);
  g(['init', '-q', '-b', 'main'], r2);
  fs.writeFileSync(path.join(r2, '.foundry.toml'), '[app]\nrun = "echo run MODE=$MODE HOST=$HOST ROOT=$ROOT"\nprepare = "echo prep-base"\n[lock]\nname = "targets-test"\n[app.targets.sim]\nlabel = "Simulator"\nenv = ["MODE=sim"]\n[app.targets.device]\nlabel = "Phone"\nprepare = "echo prep-device"\nenv = ["MODE=device", "HOST=$HOST_IP"]\n');
  sh(`${S}/board`, ['init'], r2);
  assert.deepEqual(JSON.parse(sh(`${S}/try`, ['--targets'], r2).out), [{ name: 'sim', label: 'Simulator' }, { name: 'device', label: 'Phone' }]);
  const dev = sh('node', [`${S}/app-run`, 'main', r2, 'device'], r2);
  assert.equal(dev.code, 0, dev.err);
  assert.match(dev.out, /main · Phone/);
  assert.match(dev.out, /prep-device/);
  assert.match(dev.out, new RegExp(`run MODE=device HOST=\\d+\\.\\d+\\.\\d+\\.\\d+ ROOT=${fs.realpathSync(r2)}`));
  const sim = sh('node', [`${S}/app-run`, 'main', r2], r2);
  assert.match(sim.out, /main · Simulator/);
  assert.match(sim.out, /prep-base/, 'inherits prepare from [app]');
  assert.match(sim.out, /run MODE=sim HOST= /);
  assert.notEqual(sh('node', [`${S}/app-run`, 'main', r2, 'web'], r2).code, 0);
});

test('check: an acceptance command matching [lock] acceptance takes the lock for the whole acceptance run', async () => {
  const r3 = path.join(tmp, 'emu');
  fs.mkdirSync(r3);
  g(['init', '-q', '-b', 'main'], r3); g(['config', 'user.email', 't@t'], r3); g(['config', 'user.name', 't'], r3);
  fs.writeFileSync(path.join(r3, '.foundry.toml'), '[lock]\nname = "emu-test"\nacceptance = ["emulators:exec"]\n');
  g(['add', '.'], r3); g(['commit', '-qm', 'init'], r3);
  sh(`${S}/board`, ['init'], r3);
  sh(`${S}/board`, ['feature', 'add', 'e', '--title', 'E'], r3);
  const contract = JSON.stringify({ files: ['a.txt'], acceptance: ['cat "$FOUNDRY_HOME/locks/emu-test/owner.json"', 'echo emulators:exec run'] });
  assert.equal(sh(`${S}/board`, ['task', 'add', 'e', 'T1', '--title', 't', '--contract', contract], r3).code, 0);
  assert.equal(sh(`${S}/worktree`, ['create', 'e'], r3).code, 0);
  const w = sh(`${S}/worktree`, ['path', 'e'], r3).out;
  fs.writeFileSync(path.join(w, 'a.txt'), 'x'); g(['add', '.'], w); g(['commit', '-qm', 'a'], w);

  const holderScript = `import { tryLock } from ${JSON.stringify(path.join(S, 'lib', 'lock.mjs'))}; tryLock('emu-test', { project: 'other', what: 'check x T9' }); console.log('held'); setTimeout(() => process.exit(0), 3000);`;
  const h = spawn(process.execPath, ['--input-type=module', '-e', holderScript], { env });
  await new Promise((r) => h.stdout.once('data', r));
  const t0 = Date.now();
  const r = await new Promise((resolve) => {
    const p = spawn(`${S}/check`, ['e', 'T1'], { cwd: r3, env });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /check e\/T1: PASS/);
  assert.ok(Date.now() - t0 >= 2000, 'it waited for the holder');
  const log = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'emu', 'features', 'e', 'runs', 'T1', 'check.log'), 'utf8');
  assert.match(log, /acceptance: cat .* → exit 0\nwaited for lock "emu-test" held by other \(check x T9\)\n.*"what":"check e T1"/, 'the first command already runs under the lock');
  assert.doesNotMatch(log, /acceptance: echo emulators:exec run → exit 0\nwaited/, 'taken once, not per command');
  assert.equal(fs.existsSync(path.join(env.FOUNDRY_HOME, 'locks', 'emu-test')), false, 'lock released');
  assert.throws(() => normalizeConfig(parseToml('[lock]\nacceptance = "emulators:exec"\n')), /acceptance must be a list/);
});

test('locked: a builder\'s acceptance command waits for the lock; anything else is refused', async () => {
  const r3 = path.join(tmp, 'emu');
  const holderScript = `import { tryLock } from ${JSON.stringify(path.join(S, 'lib', 'lock.mjs'))}; tryLock('emu-test', { project: 'other', what: 'check x T9' }); console.log('held'); setTimeout(() => process.exit(0), 2500);`;
  const h = spawn(process.execPath, ['--input-type=module', '-e', holderScript], { env });
  await new Promise((r) => h.stdout.once('data', r));
  const t0 = Date.now();
  const r = await new Promise((resolve) => {
    const p = spawn(`${S}/locked`, ['echo emulators:exec run'], { cwd: r3, env });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /waiting for lock "emu-test" held by other[\s\S]*emulators:exec run/);
  assert.ok(Date.now() - t0 >= 1500, 'it waited for the holder');
  assert.equal(fs.existsSync(path.join(env.FOUNDRY_HOME, 'locks', 'emu-test')), false, 'lock released');
  const bad = sh(`${S}/locked`, ['echo emulators:exec run && echo sneaky'], r3);
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /only task acceptance commands; not one: echo sneaky/);
  const job = sh(`${S}/job`, ['builder', 'build', 'e', '--agent', 'b-1', '--dry'], r3);
  assert.match(job.out, /shared stack: run acceptance commands containing "emulators:exec" as .*\/locked "<command>"/);
});

test('[verify] artifacts: what the checks leave behind is kept, listed in the evidence and the summary', () => {
  const toml = path.join(repo, '.foundry.toml');
  const orig = fs.readFileSync(toml, 'utf8');
  fs.writeFileSync(toml, '[checks]\ne2e = "mkdir -p shots/a && echo p > shots/a/one.png && echo t > shots/a/skip.txt && echo r > report.txt"\n[verify]\nartifacts = ["shots/**/*.png", "./report.txt", "missing/**"]\n');
  try {
    const r = sh(`${S}/verify`, ['v'], wt());
    assert.equal(r.code, 0, r.err);
    const runs = path.join(env.FOUNDRY_HOME, 'svc', 'features', 'v', 'runs');
    const dest = path.join(runs, 'verify', 'artifacts');
    assert.ok(fs.existsSync(path.join(dest, 'shots', 'a', 'one.png')));
    assert.ok(fs.existsSync(path.join(dest, 'report.txt')));
    assert.ok(!fs.existsSync(path.join(dest, 'shots', 'a', 'skip.txt')), 'only what the globs match');
    const ev = fs.readFileSync(path.join(runs, 'evidence.md'), 'utf8');
    assert.match(ev, /## artifacts\n2 file\(s\) in [^\n]+:\n- [^\n]+one\.png\n- [^\n]+report\.txt/);
    assert.match(sh(`${S}/summary`, ['v']).out, /Artifacts \(2\):\n- \S+one\.png\n- \S+report\.txt/);
    fs.rmSync(path.join(wt(), 'shots'), { recursive: true });
    fs.writeFileSync(toml, '[checks]\nlint = "true"\n[verify]\nartifacts = ["shots/**"]\n');
    sh(`${S}/verify`, ['v'], wt());
    assert.ok(!fs.existsSync(path.join(dest, 'shots')), 'a new run drops the last one\'s artifacts');
    assert.match(fs.readFileSync(path.join(runs, 'evidence.md'), 'utf8'), /none matched shots\/\*\*/);
  } finally { fs.writeFileSync(toml, orig); }
  assert.throws(() => normalizeConfig(parseToml('[verify]\nartifacts = "shots"\n')), /artifacts must be a list/);
});

test('a rerun keeps the last run\'s evidence in runs/history/', () => {
  const runs = path.join(env.FOUNDRY_HOME, 'svc', 'features', 'v', 'runs');
  const before = fs.readFileSync(path.join(runs, 'evidence.md'), 'utf8');
  sh(`${S}/verify`, ['v'], wt());
  const hist = fs.readdirSync(path.join(runs, 'history')).filter((n) => n.startsWith('verify-'));
  assert.ok(hist.length >= 1);
  assert.equal(fs.readFileSync(path.join(runs, 'history', hist.at(-1), 'evidence.md'), 'utf8'), before);
});

test('[verify] triage: a check that passes on a rerun is flaky, one that fails on the base too is base red; a real failure still fails', () => {
  const toml = path.join(repo, '.foundry.toml');
  const orig = fs.readFileSync(toml, 'utf8');
  // flaky: fails the first time only (a marker outside the worktree) · basered: fails everywhere · ok
  const mark = path.join(tmp, 'flaky-once');
  const cfg = (extra) => `[checks]\nflaky = "test -f ${mark} || (touch ${mark}; exit 1)"\nbasered = "exit 2"\n${extra}[verify]\ntriage = true\n`;
  try {
    fs.writeFileSync(toml, cfg(''));
    const r = sh(`${S}/verify`, ['v'], wt());
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /verify v: pass \(flaky ~ basered base✗\) · flaky: flaky · base red: basered/);
    const ev = fs.readFileSync(path.join(env.FOUNDRY_HOME, 'svc', 'features', 'v', 'runs', 'evidence.md'), 'utf8');
    assert.match(ev, /## triage[\s\S]*basered: on main → exit 2 \(fails there too/);
    assert.ok(!fs.existsSync(path.join(env.FOUNDRY_WORKTREES, 'svc', 'foundry-verify-base-v')), 'base worktree removed');
    // a check that passes on main but not here is the feature's
    fs.writeFileSync(toml, cfg('mine = "test ! -f ok.txt"\n'));
    const bad = sh(`${S}/verify`, ['v'], wt());
    assert.equal(bad.code, 1);
    assert.match(bad.out, /mine ✗/);
  } finally { fs.writeFileSync(toml, orig); }
});
