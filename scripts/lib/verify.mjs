// Run every configured check ([checks], in order) in a directory. No LLM. Used by scripts/verify (a feature's
// worktree) and scripts/merge ([merge] verify: the merged result, before the base branch moves).
// Checks listed in [lock].checks run under the machine-wide lock [lock].name. All checks run even after a failure.
// Writes <evidence> (markdown) and <logDir>/<check>.log; returns { pass, rows, line }.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git } from './common.mjs';
import { waitLock, unlock } from './lock.mjs';

export async function runChecks({ cfg, project, dir, evidence, logDir, title, what, env = {} }) {
  const checks = Object.entries(cfg.checks);
  fs.mkdirSync(logDir, { recursive: true });
  const timeout = (cfg.check_timeout_minutes || 30) * 60 * 1000;
  const head = git(['rev-parse', '--short', 'HEAD'], dir);
  const dirty = git(['status', '--porcelain'], dir);

  const rows = [], failures = [];
  for (const [name, cmd] of checks) {
    const locked = cfg.lock.checks.includes(name);
    if (locked) {
      const ok = await waitLock(cfg.lock.name, { project, what: `${what} ${name}` }, {
        timeoutMs: timeout,
        onWait: (h) => process.stderr.write(`${what}: waiting for lock "${cfg.lock.name}" held by ${h?.project ?? '?'} (${h?.what ?? '?'})\n`),
      });
      if (!ok) { rows.push([name, cmd, 'lock timeout', '-']); failures.push([name, cmd, `lock "${cfg.lock.name}" stayed busy`]); continue; }
    }
    const t0 = Date.now();
    const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: '1', ...env } });
    if (locked) unlock(cfg.lock.name);
    const secs = Math.round((Date.now() - t0) / 1000);
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    fs.writeFileSync(path.join(logDir, `${name}.log`), out);
    const code = r.error?.code === 'ETIMEDOUT' ? 'timeout' : r.status ?? r.signal;
    rows.push([name, cmd, code, `${secs}s`]);
    if (code !== 0) failures.push([name, cmd, out.split('\n').filter((l) => l.trim()).slice(-60).join('\n')]);
  }

  const result = failures.length ? 'fail' : 'pass';
  const md = [
    `# ${title} @ ${head}`, '',
    '| check | command | exit | time |', '|---|---|---|---|',
    ...rows.map(([n, c, e, t]) => `| ${n} | \`${c}\` | ${e} | ${t} |`), '',
    `result: ${result}`,
  ];
  if (dirty) md.push('', `warning: uncommitted changes in the worktree:\n${dirty}`);
  for (const [n, c, tail] of failures) md.push('', `## ${n} failed: \`${c}\``, '```', tail, '```', `full log: ${path.join(logDir, `${n}.log`)}`);
  fs.mkdirSync(path.dirname(evidence), { recursive: true });
  fs.writeFileSync(evidence, md.join('\n') + '\n');
  return { pass: !failures.length, rows, line: `${result} (${rows.map(([n, , e]) => `${n} ${e === 0 ? '✓' : '✗'}`).join(' ')}) → ${evidence}` };
}
