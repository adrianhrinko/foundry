// Deploy history (~/.foundry/<project>/deploys.jsonl, outside git) and what each target hasn't got yet.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git } from './common.mjs';
import { projectDir } from './store.mjs';

export const deploysFile = (project) => path.join(projectDir(project), 'deploys.jsonl');
export const deployLock = (project) => `deploy-${project}`;
const key = (name) => name ?? 'default';

export function readDeploys(project) {
  try { return fs.readFileSync(deploysFile(project), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}

export function recordDeploy(project, rec) {
  fs.mkdirSync(projectDir(project), { recursive: true });
  fs.appendFileSync(deploysFile(project), `${JSON.stringify({ ...rec, target: key(rec.target) })}\n`);
}

const isAncestor = (a, b, repo) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo }).status === 0;

// Commits on the base branch (first parent: merges of features, direct commits) not yet deployed to this target,
// newest first. Never deployed (or the deployed commit is no longer on base): the latest 15.
export function targetState(repo, project, base, name, deploys = readDeploys(project)) {
  const mine = deploys.filter((d) => d.target === key(name));
  const live = mine.filter((d) => d.ok).at(-1) || null;
  const since = live && isAncestor(live.sha, base, repo) ? live.sha : null;
  const out = git(['log', '--first-parent', '--format=%H%x1f%h%x1f%s%x1f%cI', ...(since ? [`${since}..${base}`] : ['-15', base])], repo);
  const commits = out ? out.split('\n').slice(0, 30).map((l) => {
    const [sha, short, subject, at] = l.split('\x1f');
    return { sha, short, subject, at, feature: subject.match(/\(foundry: ([^)]+)\)$/)?.[1] ?? null };
  }) : [];
  return { live, last: mine.at(-1) || null, commits };
}
