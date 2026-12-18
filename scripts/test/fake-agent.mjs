#!/usr/bin/env node
// A fake crew agent for dispatcher tests: reads "job <file>" lines and answers the way a real agent would.
// Behaviour from env FAKE_MODE, a comma list: "die-once" (each builder crashes once mid-build), "review-blocker-once"
// (the first review in the whole run finds one blocker), "needs-research-once" (autopilot plan asks for a spike first).
// Default: everything passes.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execSync } from 'node:child_process';

const mode = (process.env.FAKE_MODE || '').split(',');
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
  if (mode.includes('die-once') && kind === 'build' && !fs.existsSync(`${fdir}/.died`)) {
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
      fs.writeFileSync(`${wt}/${slug}.${t}.txt`, `${t}\n`); // a change of its own, also when the base already has T<n>.txt
      sh(`git add -A && git commit -qm "${slug} ${t}"`);
      report(`done ${slug} ${t} ${sh('git rev-parse --short HEAD')}`);
    }
  } else if (kind === 'review') {
    const once = path.join(process.env.FOUNDRY_HOME || '/tmp', '.review-blocked');
    const blockers = mode.includes('review-blocker-once') && !fs.existsSync(once) ? 1 : 0;
    if (blockers) fs.writeFileSync(once, slug);
    fs.writeFileSync(`${fdir}/runs/review.md`, `verdict: ${blockers ? 'request-changes' : 'approve'}\n${blockers ? '- [required] x:1: bad. Fix: good.\n' : ''}verification: fake checks\nsummary: fake review\n`);
    report(`review ${slug}: ${blockers} blockers, 0 should, 0 nits → ${fdir}/runs/review.md`);
  } else if (kind === 'run') {
    fs.writeFileSync(`${fdir}/runs/evidence.md`, '| check | command | exit | time |\n|---|---|---|---|\n| test | true | 0 | 0s |\nresult: pass\n');
    report(`qa ${slug}: pass (test ✓) → ${fdir}/runs/evidence.md`);
  } else if (kind === 'plan') { // autopilot: the first plan of a feature asks for research when the job offers it ("needs-research-once")
    if (mode.includes('needs-research-once') && job.includes('needs-research') && !fs.existsSync(`${fdir}/research.md`)) return report(`needs-research ${slug}: fake untried API`);
    execSync(`${board} task add ${slug} T1 --title t1 --contract '{"files":["T1.txt"],"acceptance":["true"]}'`);
    report(`planned ${slug}: 1 tasks, 1 waves`);
  } else if (kind === 'plan-review') {
    fs.writeFileSync(`${fdir}/runs/plan-review.md`, 'verdict: approve\n');
    report(`plan-reviewed ${slug}: 0 blockers, 0 should, 0 nits → ${fdir}/runs/plan-review.md`);
  } else if (kind === 'research') {
    fs.writeFileSync(`${fdir}/research.md`, 'verdict: go\n');
    report(`researched ${slug}: go → ${fdir}/research.md`);
  } else if (kind === 'sync') {
    report(`done ${slug} sync ${sh('git rev-parse --short HEAD')}`);
  }
};
readline.createInterface({ input: process.stdin }).on('line', onLine);
if (process.argv[2]?.startsWith('job ')) onLine(process.argv[2]); // job as the first message
