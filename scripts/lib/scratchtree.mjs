// A throwaway detached worktree at a commit, with worktree_setup run in it (env ROOT = main checkout).
// Used by check ([check] clean: acceptance on the task's own commit) and verify ([verify] triage: a failing check
// rerun on the base branch). Always removed afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, worktreesHome } from './common.mjs';

// fn(dir) → result; returns { result } or { error } when the worktree or its setup failed.
export async function withScratchTree({ repo, project, name, ref, setup = [], env = {} }, fn) {
  const dir = path.join(worktreesHome(), project, `foundry-${name}`);
  const drop = () => { spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: repo }); fs.rmSync(dir, { recursive: true, force: true }); };
  drop();
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    try { git(['worktree', 'add', '--detach', dir, ref], repo); } catch (e) { return { error: `git worktree add ${ref}: ${(e.stderr || e.message).toString().trim().split('\n')[0]}` }; }
    for (const s of setup) {
      const r = spawnSync(s, { cwd: dir, shell: true, encoding: 'utf8', env: { ...process.env, ROOT: repo, ...env } });
      if (r.status !== 0) return { error: `worktree_setup failed: ${s}` };
    }
    return { result: await fn(dir) };
  } finally { drop(); }
}
