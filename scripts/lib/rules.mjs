// Dispatcher rules. Pure: they mutate the board passed in and return actions; the dispatcher executes them.
//   applyEvent(b, ev, ctx) → actions     one report or internal event
//   reconcile(b, ctx)      → actions     level-triggered: start whatever the board says is due
// ctx: { maxRounds, maxParallel, shared: {reviewer, architect} (bool: running), head(slug) → sha }
// Actions: {do:'start', slug, agent} (worktree + own Herdr space + builder with its build job) · {do:'job', agent, role, kind, slug, args}
//          {do:'check', slug, task} · {do:'verify', slug} · {do:'ready', slug, pr} · {do:'restart', agent, slug}
//          {do:'cleanup', slug, agent} · {do:'clear', agent} · {do:'notify', text} · {do:'log', text}

const ACTIVE = ['building', 'review'];

export function parseReport(line) {
  const s = line.trim();
  let m;
  if ((m = s.match(/^done (\S+) (\S+) (\S+)/))) return { kind: 'done', slug: m[1], task: m[2], sha: m[3] };
  if ((m = s.match(/^review (\S+): (\d+) blockers?/))) return { kind: 'review', slug: m[1], blockers: Number(m[2]) };
  if ((m = s.match(/^qa (\S+): (pass|fail)/))) return { kind: 'qa', slug: m[1], pass: m[2] === 'pass' };
  if ((m = s.match(/^pr (\S+) #(\d+) ready/))) return { kind: 'pr', slug: m[1], pr: Number(m[2]) };
  if ((m = s.match(/^(blocked|disputed|resolved|escalated) (\S+?)(?: (\S+?))?:\s*(.*)$/))) return { kind: m[1], slug: m[2], task: m[3] || null, why: m[4] };
  if ((m = s.match(/^address (\S+) (\S+)/))) return { kind: 'address', slug: m[1], file: m[2] };
  if ((m = s.match(/^(merged|closed) (\S+)/))) return { kind: m[1], slug: m[2] };
  if ((m = s.match(/^checked (\S+) (\S+) (pass|fail) (\S+)/))) return { kind: 'checked', slug: m[1], task: m[2], pass: m[3] === 'pass', log: m[4] };
  if ((m = s.match(/^agent (\S+) (\S+)/))) return { kind: 'agent', agent: m[1], status: m[2] };
  if ((m = s.match(/^ci (\S+) (pass|fail|none)(?: (\S+))?/))) return { kind: 'ci', slug: m[1], result: m[2], log: m[3] || null };
  if ((m = s.match(/^conflict (\S+)/))) return { kind: 'conflict', slug: m[1] };
  if ((m = s.match(/^learned ([^\s:]+)/))) return { kind: 'learned', slug: m[1] };
  return null;
}

const busy = (b, agent) => b.agents[agent]?.busy || null;
const take = (b, agent, slug) => { b.agents[agent] = { busy: slug, since: new Date().toISOString() }; };
const free = (b, agent) => { if (b.agents[agent]) b.agents[agent].busy = null; };
const note = (f, from, text) => f.notes.push({ at: new Date().toISOString(), from, text });
const inflight = (f) => (f.inflight ||= { builder: null, reviewer: false, qa: false, architect: null });

// What an agent is doing right now, from the board: {slug, kind, round} or null.
function inFlight(b, agent) {
  for (const f of Object.values(b.features)) {
    const fl = f.inflight || {};
    if (agent === f.builder && fl.builder && ['building', 'review', 'needs-you'].includes(f.state)) return { slug: f.slug, kind: fl.builder, round: f.round };
    if (agent === 'reviewer' && fl.reviewer) return { slug: f.slug, kind: 'review', round: f.round };
    if (agent === 'architect' && fl.architect) return { slug: f.slug, kind: `resolve ${fl.architect}`, round: f.round };
  }
  return null;
}

function needsYou(f, why, actions) {
  f.state = 'needs-you';
  f.attention = why;
  note(f, 'dispatcher', `needs you: ${why}`);
  actions.push({ do: 'notify', text: `${f.slug} needs you: ${why}` });
}

// Architect first; without an architect (or on a repeat escalation) straight to you.
function escalate(b, f, target, why, ctx, actions) {
  const t = target === 'verify' ? null : f.tasks[target];
  const count = t ? (t.escalations = (t.escalations || 0) + 1) : (f.escalations = (f.escalations || 0) + 1);
  if (!ctx.shared.architect || count > 2) return needsYou(f, `${target}: ${why}`, actions);
  if (t) t.state = 'escalated';
  (f.escalate ||= []).push({ target, why });
  actions.push({ do: 'log', text: `${f.slug} ${target} → architect: ${why}` });
}

export function applyEvent(b, ev, ctx) {
  const actions = [];
  if (ev.kind === 'agent') {
    b.attention ||= {};
    if (ev.status === 'exited') {
      // Crash recovery: an agent that dies with a job in flight is restarted and gets its last job again, once.
      const work = inFlight(b, ev.agent);
      if (work) {
        b.restarts ||= {};
        const key = `${work.slug}:${work.kind}:${work.round}`;
        if (b.restarts[ev.agent] !== key) {
          b.restarts[ev.agent] = key;
          delete b.attention[ev.agent];
          return [{ do: 'restart', agent: ev.agent, slug: work.slug }, { do: 'log', text: `${ev.agent} exited during ${work.kind} of ${work.slug}; restarting it with the same job` }];
        }
        needsYou(b.features[work.slug], `${ev.agent} crashed twice during ${work.kind}`, actions);
      }
    }
    if (['blocked', 'error', 'exited'].includes(ev.status)) {
      b.attention[ev.agent] = ev.status;
      actions.push({ do: 'notify', text: ev.status === 'blocked' ? `${ev.agent} is waiting for you (permission or question)` : `${ev.agent} ${ev.status}` });
    } else delete b.attention[ev.agent];
    return actions;
  }
  const f = b.features[ev.slug];
  if (!f) return [{ do: 'log', text: `ignored report for unknown feature: ${ev.slug}` }];
  const fl = inflight(f);

  switch (ev.kind) {
    case 'done': {
      if (ev.task === 'fix' || ev.task === 'sync') {
        fl.builder = null;
        f.phase = 'verify';
        if (ev.task === 'fix') f.review = null;
        f.qa = null;
        break;
      }
      const t = f.tasks[ev.task];
      if (!t) return [{ do: 'log', text: `${f.slug}: done for unknown task ${ev.task}` }];
      t.state = 'checking';
      t.sha = ev.sha;
      if (!Object.values(f.tasks).some((x) => x.state === 'building' || x.state === 'fixing' || x.state === 'queued')) fl.builder = null;
      actions.push({ do: 'check', slug: f.slug, task: ev.task });
      break;
    }
    case 'checked': {
      const t = f.tasks[ev.task];
      if (ev.pass) { t.state = 'done'; break; }
      f.lessons = true;
      if (t.round < ctx.maxRounds) {
        t.round += 1;
        t.state = 'fixing';
        fl.builder = 'fix';
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--tasks', ev.task, '--inputs', ev.log, '--report', `done ${f.slug} ${ev.task} <sha>`] });
      } else escalate(b, f, ev.task, `check still failing after ${t.round} fix rounds (${ev.log})`, ctx, actions);
      break;
    }
    case 'review':
      f.review = { status: ev.blockers ? 'changes' : 'pass', blockers: ev.blockers };
      fl.reviewer = false; free(b, 'reviewer');
      actions.push({ do: 'clear', agent: 'reviewer' });
      break;
    case 'qa': // from scripts/verify, run by the dispatcher
      f.qa = { status: ev.pass ? 'pass' : 'fail' };
      fl.qa = false;
      break;
    case 'pr': // the builder updated the PR body; now CI decides
      f.pr = ev.pr; f.phase = 'ci'; fl.builder = null; f.ci_started = new Date().toISOString();
      actions.push({ do: 'log', text: `${f.slug}: waiting for CI on #${ev.pr}` });
      break;
    case 'ci': {
      if (f.phase !== 'ci') break;
      if (ev.result !== 'fail') {
        f.phase = 'shipped'; f.state = 'review'; f.ready_at = new Date().toISOString();
        f.comments_since ||= new Date().toISOString(); f.comments_seen = 0; // kept across rounds: comments made during a fix round still count
        actions.push({ do: 'ready', slug: f.slug, pr: f.pr });
        actions.push({ do: 'notify', text: `PR #${f.pr} ready for your review: ${f.title}${ev.result === 'none' ? ' (no CI)' : ' (CI green)'}` });
      } else if (f.round < ctx.maxRounds) {
        f.lessons = true;
        f.round += 1; f.phase = 'fixing'; fl.builder = 'fix'; f.verify_since = ctx.head(f.slug);
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', ev.log || 'runs/ci.log', '--note', 'CI failed on the PR', '--report', `done ${f.slug} fix <sha>`] });
      } else escalate(b, f, 'verify', `CI still failing after ${f.round} fix rounds`, ctx, actions);
      break;
    }
    case 'conflict':
      if (ACTIVE.includes(f.state) && !f.needs_sync && f.phase !== 'sync') {
        f.needs_sync = true;
        actions.push({ do: 'log', text: `${f.slug}: #${f.pr} conflicts with the base branch; syncing when the builder is free` });
      }
      break;
    case 'blocked':
      if (f.builder && fl.builder) fl.builder = null;
      needsYou(f, ev.why, actions);
      break;
    case 'disputed': {
      const t = f.tasks[ev.task];
      if (!t) return [{ do: 'log', text: `${f.slug}: dispute for unknown task ${ev.task}` }];
      t.state = 'disputed';
      fl.builder = null; f.lessons = true;
      escalate(b, f, ev.task, `disputed: ${ev.why}`, ctx, actions);
      break;
    }
    case 'resolved': {
      fl.architect = null; free(b, 'architect');
      if (f.state === 'needs-you') { f.state = 'building'; f.attention = null; }
      const target = ev.task || 'verify';
      const resolution = `runs/${target}/resolution.md`;
      note(f, 'dispatcher', `resolved ${target}: ${ev.why}`);
      if (target === 'verify') {
        f.phase = 'fixing'; fl.builder = 'fix';
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', resolution, '--report', `done ${f.slug} fix <sha>`] });
      } else {
        const t = f.tasks[target];
        t.state = 'fixing'; t.round = 0; fl.builder = 'fix';
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--tasks', target, '--inputs', resolution, '--report', `done ${f.slug} ${target} <sha>`] });
      }
      break;
    }
    case 'escalated':
      fl.architect = null; free(b, 'architect');
      needsYou(f, `${ev.task || 'verify'}: ${ev.why}`, actions);
      break;
    case 'address':
      f.lessons = true;
      f.state = 'building'; f.phase = 'fixing'; f.round = 0; fl.builder = 'fix';
      f.comments_since = new Date().toISOString(); f.comments_seen = 0; // these comments are handled
      f.verify_since = ctx.head(f.slug);
      actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', ev.file, '--note', 'PR review round: reply on each PR comment', '--report', `done ${f.slug} fix <sha>`] });
      break;
    case 'learned':
      f.learn = 'done'; free(b, 'architect');
      actions.push({ do: 'clear', agent: 'architect' });
      break;
    case 'merged':
    case 'closed': {
      const agent = f.builder;
      f.state = ev.kind === 'merged' ? 'done' : 'dropped';
      f.phase = null; f.builder = null;
      actions.push({ do: 'cleanup', slug: f.slug, agent });
      actions.push({ do: 'notify', text: `${f.slug} ${ev.kind}; ${agent || 'builder'} is free` });
      if (ev.kind === 'merged') for (const o of Object.values(b.features)) if (o !== f && ACTIVE.includes(o.state) && o.builder) o.needs_sync = true;
      if (ev.kind === 'merged' && (f.lessons || f.decisions.length)) f.learn = 'pending'; // the architect distils it when free
      break;
    }
  }
  return actions;
}

export function reconcile(b, ctx) {
  const actions = [];
  const live = Object.values(b.features);
  let running = live.filter((f) => (ACTIVE.includes(f.state) || f.state === 'needs-you') && f.builder).length;

  // Start queued features, oldest first, while fewer than maxParallel are in progress.
  // Each gets its own builder (builder-<slug>) in its own Herdr space; it stays until the PR is merged.
  for (const f of live.filter((x) => x.state === 'queued').sort((x, y) => (x.queued_at || '').localeCompare(y.queued_at || ''))) {
    if (running >= ctx.maxParallel) break;
    running += 1;
    const agent = `builder-${f.slug}`;
    Object.assign(f, { builder: agent, state: 'building', phase: 'build', round: 0, review: null, qa: null });
    const fl = inflight(f); fl.builder = 'build';
    for (const t of Object.values(f.tasks)) if (t.state === 'queued') t.state = 'building';
    actions.push({ do: 'start', slug: f.slug, agent });
  }

  const building = live.filter((f) => f.state === 'building');
  for (const f of building) {
    const fl = inflight(f);
    const tasks = Object.values(f.tasks);
    if (f.phase === 'build' && tasks.length && tasks.every((t) => t.state === 'done')) {
      f.phase = 'verify'; f.review = null; f.qa = null;
    }
    if (f.phase === 'verify' && f.review && f.qa && !fl.reviewer && !fl.qa) {
      if (f.review.status === 'pass' && f.qa.status === 'pass') {
        f.phase = 'ship'; fl.builder = 'ship';
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'ship', slug: f.slug, args: [] });
      } else if (f.round < ctx.maxRounds) {
        f.lessons = true;
        f.round += 1; f.phase = 'fixing'; fl.builder = 'fix';
        f.verify_since = ctx.head(f.slug);
        const inputs = [f.review.status !== 'pass' && 'runs/review.md', f.qa.status !== 'pass' && 'runs/evidence.md'].filter(Boolean);
        actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', inputs.join(','), '--report', `done ${f.slug} fix <sha>`] });
      } else if (fl.architect !== 'verify' && !(f.escalate || []).some((e) => e.target === 'verify')) {
        escalate(b, f, 'verify', `review/QA still failing after ${f.round} fix rounds`, ctx, actions);
      }
    }
  }

  // Reviewer is shared: fix-round re-checks first, then oldest feature. Verify is a script: runs for all at once.
  const order = building.filter((f) => f.phase === 'verify').sort((x, y) => (y.round - x.round) || (x.queued_at || '').localeCompare(y.queued_at || ''));
  for (const f of order) {
    const fl = inflight(f);
    if (!f.review && !fl.reviewer && ctx.shared.reviewer && !busy(b, 'reviewer')) {
      fl.reviewer = true; take(b, 'reviewer', f.slug);
      actions.push({ do: 'job', agent: 'reviewer', role: 'reviewer', kind: 'review', slug: f.slug, args: f.round && f.verify_since ? ['--since', f.verify_since] : [] });
    }
    if (!f.qa && !fl.qa) {
      fl.qa = true;
      actions.push({ do: 'verify', slug: f.slug });
    }
  }

  // Escalations wait for a free architect.
  for (const f of live) {
    const fl = inflight(f);
    if (!(f.escalate || []).length || fl.architect || busy(b, 'architect') || !ctx.shared.architect) continue;
    const e = f.escalate.shift();
    fl.architect = e.target; take(b, 'architect', f.slug);
    actions.push({ do: 'job', agent: 'architect', role: 'architect', kind: 'resolve', slug: f.slug, args: ['--target', e.target, '--note', e.why] });
  }

  // Learnings from merged features, when the architect has nothing more urgent.
  for (const f of live.filter((x) => x.learn === 'pending')) {
    if (!ctx.shared.architect || busy(b, 'architect') || live.some((x) => (x.escalate || []).length)) break;
    f.learn = 'running'; take(b, 'architect', f.slug);
    actions.push({ do: 'job', agent: 'architect', role: 'architect', kind: 'learn', slug: f.slug, args: [] });
  }

  // Sync after another feature merged, once the builder is idle.
  for (const f of live.filter((x) => x.needs_sync && ACTIVE.includes(x.state))) {
    const fl = inflight(f);
    if (fl.builder || !['verify', 'shipped', 'ci'].includes(f.phase) || fl.reviewer || fl.qa) continue;
    f.needs_sync = false; fl.builder = 'sync'; f.phase = 'sync';
    if (f.state === 'review') f.state = 'building';
    actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'sync', slug: f.slug, args: ['--report', `done ${f.slug} sync <sha>`] });
  }
  return actions;
}

// One word for Herdr: what the dispatcher shows as its own agent status.
export function attentionState(b) {
  if (Object.keys(b.attention || {}).length || Object.values(b.features).some((f) => f.state === 'needs-you')) return 'blocked';
  const working = Object.values(b.features).some((f) => f.state === 'building');
  return working ? 'working' : 'idle';
}
