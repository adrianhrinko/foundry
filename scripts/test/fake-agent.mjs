#!/usr/bin/env node
// A fake crew agent for dispatcher tests: reads "job <file>" lines and answers the way a real agent would.
// Behaviour per agent comes from env FAKE_MODE: "ok" (default), "review-blocker-once" or "die-once" (builders).
import fs from 'node:fs';
import readline from 'node:readline';
import { execSync } from 'node:child_process';

const mode = process.env.FAKE_MODE || 'ok';
let reviews = 0;
console.log('ready');
const onLine = (line) => {
  const m = line.match(/^job (\S+)/);
  if (!m) return;
  const job = fs.readFileSync(m[1], 'utf8');
  const [, agent, kind, slug] = job.match(/^# job · (\S+) · (\S+) · (\S+)/m);
  const wt = job.match(/^worktree: (.+)$/m)?.[1];
  const fdir = job.match(/^feature dir: (.+)$/m)[1];
  const board = job.match(/^board: (\S+)/m)[1];
  const report = (l) => execSync(`${board} report --from ${agent} ${JSON.stringify(l)}`, { cwd: wt || process.cwd() });
  const sh = (c) => execSync(c, { cwd: wt, encoding: 'utf8' }).trim();
  console.log(`got ${kind} ${slug}`);
  if (mode === 'die-once' && kind === 'build' && !fs.existsSync(`${fdir}/.died`)) {
    fs.writeFileSync(`${fdir}/.died`, '');
    process.exit(1); // crash mid-job: the dispatcher should restart us with the same job
  }

  if (kind === 'build' || kind === 'fix') {
    const tasks = job.match(/^tasks: (.+)$/m)[1].split(', ');
    if (kind === 'fix' && !/--tasks|check\.log/.test(job) && !/runs\/T\d+\//.test(job)) {
      fs.appendFileSync(`${wt}/fix.txt`, 'fixed\n');
      sh('git add -A && git commit -qm fix');
      return report(`done ${slug} fix ${sh('git rev-parse --short HEAD')}`);
    }
    for (const t of tasks) {
      fs.writeFileSync(`${wt}/${t}.txt`, `${t}\n`);
      sh(`git add -A && git commit -qm "${slug} ${t}"`);
      if (kind === 'build') execSync(`${board} feature set ${slug} pr=99`, { cwd: wt });
      report(`done ${slug} ${t} ${sh('git rev-parse --short HEAD')}`);
    }
  } else if (kind === 'review') {
    reviews += 1;
    const blockers = mode === 'review-blocker-once' && reviews === 1 ? 1 : 0;
    fs.writeFileSync(`${fdir}/runs/review.md`, `verdict: ${blockers ? 'changes-needed' : 'pass'}\n${blockers ? '- [blocker] x:1: bad. Fix: good.\n' : ''}summary: fake review\n`);
    report(`review ${slug}: ${blockers} blockers, 0 should, 0 nits → ${fdir}/runs/review.md`);
  } else if (kind === 'run') {
    fs.writeFileSync(`${fdir}/runs/evidence.md`, '| check | command | exit | time |\n|---|---|---|---|\n| test | true | 0 | 0s |\nresult: pass\n');
    report(`qa ${slug}: pass (test ✓) → ${fdir}/runs/evidence.md`);
  } else if (kind === 'ship') {
    report(`pr ${slug} #99 ready`);
  } else if (kind === 'sync') {
    report(`done ${slug} sync ${sh('git rev-parse --short HEAD')}`);
  }
};
readline.createInterface({ input: process.stdin }).on('line', onLine);
if (process.argv[2]?.startsWith('job ')) onLine(process.argv[2]); // job as the first message
