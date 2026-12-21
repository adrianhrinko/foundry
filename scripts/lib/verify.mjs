// Run every configured check ([checks], in order) in a directory. No LLM. Used by scripts/verify (a feature's
// worktree) and scripts/merge ([merge] verify: the merged result, before the base branch moves).
// Checks listed in [lock].checks run under the machine-wide lock [lock].name. All checks run even after a failure.
// Writes <evidence> (markdown) and <logDir>/<check>.log; returns { pass, rows, line }.
// artifacts: { globs, dest } copies what the checks left behind (screenshots, reports) to dest, listed in the evidence.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git } from './common.mjs';
import { waitLock, unlock } from './lock.mjs';
import { globToRegExp } from './policy.mjs';

const MAX_ARTIFACTS = 200;

// Files under dir matching any glob (relative to dir; a plain path = that file, or everything under that folder).
// Walks only each glob's fixed leading folder, so node_modules and the like are never scanned.
export function findArtifacts(dir, globs) {
  const found = new Set();
  for (const glob of globs) {
    const parts = glob.replace(/^\.\//, '').split('/');
    const wild = parts.findIndex((p) => p.includes('*'));
    const fixed = (wild < 0 ? parts : parts.slice(0, wild)).join('/');
    const re = glob.includes('*') ? globToRegExp(glob.replace(/^\.\//, '')) : null;
    const root = path.join(dir, fixed);
    if (!fs.existsSync(root)) continue;
    const walk = (abs) => {
      if (found.size >= MAX_ARTIFACTS) return;
      const st = fs.lstatSync(abs); // symlinks skipped: no loops, nothing outside the worktree
      const rel = path.relative(dir, abs);
      if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) walk(path.join(abs, n)); return; }
      if (st.isFile() && (!re || re.test(rel))) found.add(rel);
    };
    walk(root);
  }
  return [...found].slice(0, MAX_ARTIFACTS);
}

// One check in dir, under the [lock] when it is listed there: { code (0 | exit | signal | 'timeout' | 'lock timeout'), secs, out }.
export async function runCheck({ cfg, project, dir, name, cmd, what, env = {} }) {
  const timeout = (cfg.check_timeout_minutes || 30) * 60 * 1000;
  const locked = cfg.lock.checks.includes(name);
  if (locked) {
    const ok = await waitLock(cfg.lock.name, { project, what: `${what} ${name}` }, {
      timeoutMs: timeout,
      onWait: (h) => process.stderr.write(`${what}: waiting for lock "${cfg.lock.name}" held by ${h?.project ?? '?'} (${h?.what ?? '?'})\n`),
    });
    if (!ok) return { code: 'lock timeout', secs: 0, out: `lock "${cfg.lock.name}" stayed busy` };
  }
  const t0 = Date.now();
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: '1', ...env } });
  if (locked) unlock(cfg.lock.name);
  return { code: r.error?.code === 'ETIMEDOUT' ? 'timeout' : r.status ?? r.signal, secs: Math.round((Date.now() - t0) / 1000), out: `${r.stdout || ''}${r.stderr || ''}` };
}

// A rerun must not erase why the last run failed: the previous evidence and logs move to history/<kind>-<time>/
// next to the evidence (the newest KEEP per kind are kept).
const KEEP = 20;
export function archive(evidence, logDir) {
  if (!fs.existsSync(evidence)) return null;
  const kind = path.basename(logDir);
  const hist = path.join(path.dirname(evidence), 'history');
  const dest = path.join(hist, `${kind}-${fs.statSync(evidence).mtime.toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(evidence, path.join(dest, path.basename(evidence)));
  if (fs.existsSync(logDir)) for (const n of fs.readdirSync(logDir).filter((x) => x.endsWith('.log'))) fs.copyFileSync(path.join(logDir, n), path.join(dest, n));
  const old = fs.readdirSync(hist).filter((n) => n.startsWith(`${kind}-`)).sort();
  for (const n of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(hist, n), { recursive: true, force: true });
  return dest;
}

// onCheck({name}) before each check and onCheck({name, code, secs}) after it (scripts/merge shows its progress with it).
export async function runChecks({ cfg, project, dir, evidence, logDir, title, what, artifacts, env = {}, onCheck = () => {} }) {
  const checks = Object.entries(cfg.checks);
  archive(evidence, logDir);
  fs.mkdirSync(logDir, { recursive: true });
  const head = git(['rev-parse', '--short', 'HEAD'], dir);
  const dirty = git(['status', '--porcelain'], dir);

  const rows = [], failures = [];
  for (const [name, cmd] of checks) {
    onCheck({ name });
    const r = await runCheck({ cfg, project, dir, name, cmd, what, env });
    if (r.code === 'lock timeout') { rows.push([name, cmd, 'lock timeout', '-']); failures.push([name, cmd, r.out]); onCheck({ name, code: r.code, secs: 0 }); continue; }
    fs.writeFileSync(path.join(logDir, `${name}.log`), r.out);
    rows.push([name, cmd, r.code, `${r.secs}s`]);
    onCheck({ name, code: r.code, secs: r.secs });
    if (r.code !== 0) failures.push([name, cmd, r.out.split('\n').filter((l) => l.trim()).slice(-60).join('\n')]);
  }

  const result = failures.length ? 'fail' : 'pass';
  const md = [
    `# ${title} @ ${head}`, '',
    '| check | command | exit | time |', '|---|---|---|---|',
    ...rows.map(([n, c, e, t]) => `| ${n} | \`${c}\` | ${e} | ${t} |`), '',
    `result: ${result}`,
  ];
  if (dirty) md.push('', `warning: uncommitted changes in the worktree:\n${dirty}`);
  if (artifacts?.globs.length) {
    fs.rmSync(artifacts.dest, { recursive: true, force: true }); // only this run's
    const files = findArtifacts(dir, artifacts.globs);
    for (const rel of files) { fs.mkdirSync(path.dirname(path.join(artifacts.dest, rel)), { recursive: true }); fs.copyFileSync(path.join(dir, rel), path.join(artifacts.dest, rel)); }
    md.push('', '## artifacts', files.length ? `${files.length} file(s) in ${artifacts.dest}:` : `none matched ${artifacts.globs.join(', ')}`,
      ...files.map((rel) => `- ${path.join(artifacts.dest, rel)}`));
  }
  for (const [n, c, tail] of failures) md.push('', `## ${n} failed: \`${c}\``, '```', tail, '```', `full log: ${path.join(logDir, `${n}.log`)}`);
  fs.mkdirSync(path.dirname(evidence), { recursive: true });
  fs.writeFileSync(evidence, md.join('\n') + '\n');
  return { pass: !failures.length, rows, line: `${result} (${rows.map(([n, , e]) => `${n} ${e === 0 ? '✓' : '✗'}`).join(' ')}) → ${evidence}` };
}
