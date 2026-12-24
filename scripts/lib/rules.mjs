// Dispatcher rules. Pure: they mutate the board passed in and return actions; the dispatcher executes them.
//   applyEvent(b, ev, ctx) → actions     one report or internal event
//   reconcile(b, ctx)      → actions     level-triggered: start whatever the board says is due
// ctx: { maxRounds, maxParallel, autoStart, autopilot, autopilotPlans (autopilot also plans specced features; [autopilot] from), now (ms, default Date.now()), head(slug) → sha, mergePolicy (cfg.merge), diffStat(slug) → {lines, files} | null }
// The crew is per feature and started on demand: builder-<slug>, reviewer-<slug>, architect-<slug> (a job sent to an
// agent that isn't running starts it, with the job as its first message).
// Actions: {do:'start', slug, agent} (worktree + own Herdr space + builder with its build job) · {do:'job', agent, role, kind, slug, args}
//          {do:'check', slug, task} · {do:'verify', slug} · {do:'summary', slug} · {do:'automerge', slug} · {do:'restart', agent, slug}
//          {do:'cleanup', slug, agent} · {do:'stop', agent} · {do:'notify', text} · {do:'log', text}
//          {do:'send', agent, slug, text} (one line typed into a running agent's session, e.g. a reminder to report)
//          {do:'approve', slug} (autopilot: write the plan, mark it Ready)
// Vendor failover ([vendors] failover; ctx.isOut(vendor), ctx.onFallback(agent), ctx.crewAgents, ctx.paused):
//   limit <agent> <vendor> <until|-> <kind> [handoff file]   the agent's vendor is out of credits → restart it on the
//                                             other one; it reads the handoff (lib/handoff.mjs) first
//   restored <vendor>                         back: idle agents on the fallback stop (their next job starts them on
//                                             the configured vendor); agents that waited for a vendor get their job again
//   b.failover = { out: {vendor: {until}}, waiting: {agent: slug}, handoff: {agent: file} } (out mirrored from ~/.foundry/vendors.json)
// Autopilot ([autopilot] on): specced features are prepared without the lead; f.prep says where they are:
//   plan → (needs-research → research → back to specced) → planned → critic → approve, or critic → revise → critic → approve.
//   Reports for prep come to the inbox only for features the dispatcher picked (f.prep set); others go to the lead.
import { mergeDecision } from './policy.mjs';
import { overlapsInProgress, overlapText, blockers, blockerText, freeSlot, rank } from './store.mjs';

const ACTIVE = ['building', 'review'];
const ERROR_MS = 5 * 60_000; // an agent in error this long with a job in flight is restarted

export function parseReport(line) {
  const s = line.trim();
  let m;
  if ((m = s.match(/^done (\S+) (\S+) (\S+)/))) return { kind: 'done', slug: m[1], task: m[2], sha: m[3] };
  if ((m = s.match(/^review (\S+): (\d+) blockers?/))) return { kind: 'review', slug: m[1], blockers: Number(m[2]) };
  if ((m = s.match(/^qa (\S+): (pass|fail)/))) {
    const list = (k) => s.match(new RegExp(`${k}: (\\S+)`))?.[1].split(',') || [];
    return { kind: 'qa', slug: m[1], pass: m[2] === 'pass', flaky: list('flaky'), base_red: list('base red') };
  }
  if ((m = s.match(/^(blocked|disputed|resolved|escalated) (\S+?)(?: (\S+?))?:\s*(.*)$/))) return { kind: m[1], slug: m[2], task: m[3] || null, why: m[4] };
  // agents sometimes drop the colon (`blocked <slug> T1 /path/blocked-T1.md`): still route it, or the feature sits forever
  if ((m = s.match(/^(blocked|disputed|resolved|escalated) (\S+) (T\d+)(?: (.*))?$/))) return { kind: m[1], slug: m[2], task: m[3], why: m[4] || '' };
  if ((m = s.match(/^(blocked|disputed|resolved|escalated) (\S+)(?: (.*))?$/))) return { kind: m[1], slug: m[2], task: null, why: m[3] || '' };
  if ((m = s.match(/^feedback (\S+) (\S+)/))) return { kind: 'feedback', slug: m[1], file: m[2] };
  if ((m = s.match(/^(merged|closed) (\S+)/))) return { kind: m[1], slug: m[2] };
  if ((m = s.match(/^checked (\S+) (\S+) (pass|fail) (\S+)/))) return { kind: 'checked', slug: m[1], task: m[2], pass: m[3] === 'pass', log: m[4] };
  if ((m = s.match(/^agent (\S+) (\S+)/))) return { kind: 'agent', agent: m[1], status: m[2] };
  if ((m = s.match(/^conflict (\S+)/))) return { kind: 'conflict', slug: m[1] };
  if ((m = s.match(/^mergefail (\S+)(?: (\S+))?/))) return { kind: 'mergefail', slug: m[1], file: m[2] || null };
  if ((m = s.match(/^mergefix (\S+) (\S+)/))) return { kind: 'mergefix', slug: m[1], file: m[2] };
  if ((m = s.match(/^learned ([^\s:]+)/))) return { kind: 'learned', slug: m[1] };
  if ((m = s.match(/^limit (\S+) (claude|codex) (\S+) (\S+)(?: (\S+))?/))) return { kind: 'limit', agent: m[1], vendor: m[2], until: m[3] === '-' ? null : m[3], what: m[4], handoff: m[5] || null };
  if ((m = s.match(/^restored (claude|codex)$/))) return { kind: 'restored', vendor: m[1] };
  if ((m = s.match(/^ready (\S+)$/))) return { kind: 'ready', slug: m[1] }; // from the board: reconcile now
  if ((m = s.match(/^needs-research ([^\s:]+):?\s*(.*)$/))) return { kind: 'needs-research', slug: m[1], why: m[2] };
  if ((m = s.match(/^researched ([^\s:]+): (go|caveats|blocked)\b/))) return { kind: 'researched', slug: m[1], verdict: m[2] };
  if ((m = s.match(/^plan-reviewed ([^\s:]+): (\d+) blockers?/))) return { kind: 'plan-reviewed', slug: m[1], blockers: Number(m[2]) };
  if ((m = s.match(/^(planned|researched|plan-reviewed) ([^\s:]+)/))) return { kind: m[1], slug: m[2] }; // the lead's, unless autopilot prepares it
  return null;
}

// What `board report` accepts, shown to an agent whose line didn't parse.
export const REPORT_FORMATS = [
  'done <slug> <task|fix|sync> <sha>',
  'review <slug>: <n> blockers, … → <file>',
  'qa <slug>: pass|fail [flaky: a,b] [base red: c]',
  'blocked|disputed|resolved|escalated <slug> [<task>]: <why, one line>',
  'feedback <slug> <file>',
  'mergefix <slug> <evidence>',
  'merged|closed <slug>',
  'checked <slug> <task> pass|fail <log>',
  'conflict <slug>',
  'learned <slug>: …',
  'planned <slug>: …',
  'researched <slug>: go|caveats|blocked → <file>',
  'plan-reviewed <slug>: <n> blockers, … → <file>',
  'needs-research <slug>: <what is untried>',
];

// Why a parsed report can't be routed against this board, or null. Task-like targets that aren't tasks: fix, sync, verify.
export function reportProblem(b, ev) {
  if (!ev.slug) return null;
  const f = b.features[ev.slug];
  if (!f) return `no feature "${ev.slug}" on the board`;
  if (ev.task && !['fix', 'sync', 'verify'].includes(ev.task) && !f.tasks[ev.task]) return `${ev.slug} has no task "${ev.task}" (tasks: ${Object.keys(f.tasks).join(', ') || 'none'})`;
  if (ev.kind === 'done' && !/^[0-9a-f]{4,40}$/i.test(ev.sha)) return `"${ev.sha}" is not a commit sha: use git rev-parse --short HEAD`;
  return null;
}

export const reviewerOf = (f) => `reviewer-${f.slug}`;
export const architectOf = (f) => `architect-${f.slug}`;
export const researcherOf = (f) => `researcher-${f.slug}`;
const note = (f, from, text) => f.notes.push({ at: new Date().toISOString(), from, text });
const inflight = (f) => (f.inflight ||= { builder: null, reviewer: false, qa: false, architect: null });

// What an agent is doing right now, from the board: {slug, kind, round} or null.
function inFlight(b, agent) {
  for (const f of Object.values(b.features)) {
    const fl = f.inflight || {};
    if (agent === f.builder && fl.builder && ['building', 'review', 'needs-you'].includes(f.state)) return { slug: f.slug, kind: fl.builder, round: f.round };
    if (agent === reviewerOf(f) && fl.reviewer) return { slug: f.slug, kind: 'review', round: f.round };
    if (agent === architectOf(f) && fl.architect) return { slug: f.slug, kind: `resolve ${fl.architect}`, round: f.round };
    if (agent === architectOf(f) && f.learn === 'running') return { slug: f.slug, kind: 'learn', round: 0 };
    // autopilot prep (a stop the dispatcher asked for clears f.prep first, so it isn't taken for a crash)
    if (agent === architectOf(f) && ['plan', 'revise'].includes(f.prep)) return { slug: f.slug, kind: f.prep, round: f.critics || 0 };
    if (agent === reviewerOf(f) && f.prep === 'critic') return { slug: f.slug, kind: 'plan-review', round: f.critics || 0 };
    if (agent === researcherOf(f) && f.prep === 'research') return { slug: f.slug, kind: 'research', round: 0 };
  }
  return null;
}

function needsYou(f, why, actions) {
  f.state = 'needs-you';
  f.stopped = null;
  f.attention = why;
  note(f, 'dispatcher', `needs you: ${why}`);
  actions.push({ do: 'notify', text: `${f.slug} needs you: ${why}` });
}

// The feature's architect first; on a repeat escalation straight to you.
function escalate(b, f, target, why, ctx, actions) {
  const t = target === 'verify' ? null : f.tasks[target];
  const count = t ? (t.escalations = (t.escalations || 0) + 1) : (f.escalations = (f.escalations || 0) + 1);
  if (count > 2) return needsYou(f, `${target}: ${why}`, actions);
  if (t) t.state = 'escalated';
  (f.escalate ||= []).push({ target, why });
  actions.push({ do: 'log', text: `${f.slug} ${target} → architect: ${why}` });
}

const VENDOR = { claude: 'Claude', codex: 'Codex' };
const otherVendor = (v) => (v === 'claude' ? 'codex' : 'claude');
const hhmm = (iso) => new Date(iso).toTimeString().slice(0, 5);
const failover = (b) => { b.failover ||= { out: {}, waiting: {} }; b.failover.handoff ||= {}; return b.failover; };
// The first line the restarted agent gets after its job: what happened, and the handoff to read first.
const resumeNote = (why, agent, file) => `Continuing after ${why}: ${file ? `read ${file} first (what ${agent} did on this job before it stopped), then ` : ''}check git status / git log and the task progress before you continue. Don't redo finished work.`;

// An agent on the fallback vendor whose configured vendor is back, with nothing in flight and no job in this batch:
// stop it, so its next job starts it on the configured vendor (switch back between jobs, never mid-job).
export function switchBack(b, agent, actions, ctx) {
  if (!agent || !ctx.onFallback?.(agent) || inFlight(b, agent) || actions.some((a) => a.agent === agent)) return [];
  return [{ do: 'stop', agent }, { do: 'log', text: `${agent}: its vendor is back; it starts there with its next job` }];
}

function vendorEvent(b, ev, ctx) {
  const fo = failover(b);
  if (ev.kind === 'restored') {
    if (!fo.out[ev.vendor]) return [];
    delete fo.out[ev.vendor];
    const actions = [{ do: 'log', text: `${VENDOR[ev.vendor]} has credits again: the crew goes back to the configured vendors` }];
    for (const [agent, slug] of Object.entries(fo.waiting)) {
      delete fo.waiting[agent];
      if (inFlight(b, agent)) actions.push({ do: 'restart', agent, slug, fresh: true, note: resumeNote('both vendors ran out of credits', agent, fo.handoff[agent]) });
      delete fo.handoff[agent];
    }
    for (const agent of ctx.crewAgents || []) actions.push(...switchBack(b, agent, actions, ctx));
    return actions;
  }
  // limit: the error-state restart (reconcile) would only hit the same limit again
  delete (b.errored || {})[ev.agent];
  delete (b.attention || {})[ev.agent];
  const actions = [];
  const until = ev.until ? ` until ${hhmm(ev.until)}` : '';
  if (!fo.out[ev.vendor]) actions.push({ do: 'notify', text: `${VENDOR[ev.vendor]} is out of credits (${ev.what})${until}` });
  fo.out[ev.vendor] = { until: ev.until };
  const work = inFlight(b, ev.agent);
  if (!work) return actions;
  const fallback = otherVendor(ev.vendor);
  if (ev.handoff) fo.handoff[ev.agent] = ev.handoff;
  if (ctx.isOut?.(fallback)) {
    fo.waiting[ev.agent] = work.slug;
    actions.push({ do: 'log', text: `${ev.agent} waits: ${VENDOR[ev.vendor]} and ${VENDOR[fallback]} are both out of credits` });
    return actions;
  }
  actions.push({ do: 'restart', agent: ev.agent, slug: work.slug, fresh: true, note: resumeNote(`${VENDOR[ev.vendor]} ran out of credits`, ev.agent, ev.handoff) },
    { do: 'log', text: `${ev.agent}: ${VENDOR[ev.vendor]} out of credits${until}; restarting it on ${VENDOR[fallback]} with the same ${work.kind} job` });
  return actions;
}

export function applyEvent(b, ev, ctx) {
  const actions = [];
  if (ev.kind === 'limit' || ev.kind === 'restored') return vendorEvent(b, ev, ctx);
  if (ev.kind === 'agent') {
    b.attention ||= {};
    // When an agent stopped after working (its turn ended): reconcile resumes a builder that left tasks unfinished.
    b.idle ||= {}; b.worked ||= {}; b.errored ||= {};
    if (ev.status === 'error') b.errored[ev.agent] ||= new Date(ctx.now ?? Date.now()).toISOString();
    else delete b.errored[ev.agent];
    if (ev.status === 'working') { b.worked[ev.agent] = true; delete b.idle[ev.agent]; }
    else if (['idle', 'done'].includes(ev.status)) {
      if (b.worked[ev.agent]) b.idle[ev.agent] = new Date(ctx.now ?? Date.now()).toISOString();
      delete b.worked[ev.agent];
    } else { delete b.idle[ev.agent]; delete b.worked[ev.agent]; }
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
  f.last_event = new Date(ctx.now ?? Date.now()).toISOString(); // progress: the watchdog starts over
  if (f.attention?.startsWith('no progress')) f.attention = null;
  f.stalled = null; f.stall_count = 0;

  switch (ev.kind) {
    case 'done': {
      // A task fix reported as `done <slug> fix` mid-build (seen from Codex): its fixing tasks get checked, and the
      // build goes on. Without this, the feature jumped to review with tasks still unbuilt.
      if (ev.task === 'fix' && f.phase === 'build' && f.state === 'building') {
        const fixing = Object.entries(f.tasks).filter(([, t]) => t.state === 'fixing');
        for (const [id, t] of fixing) { t.state = 'checking'; t.sha = ev.sha; actions.push({ do: 'check', slug: f.slug, task: id }); }
        if (!Object.values(f.tasks).some((x) => ['building', 'fixing', 'queued'].includes(x.state))) fl.builder = null;
        actions.push({ do: 'log', text: `${f.slug}: "done fix" during the build: ${fixing.length ? `checking ${fixing.map(([id]) => id).join(', ')}` : 'no task was fixing'}; the build goes on` });
        break;
      }
      if (ev.task === 'fix' || ev.task === 'sync') {
        // Features built on top of this one's branch pick up its new commits.
        for (const o of Object.values(b.features)) if (o.stacked_on === f.slug && ACTIVE.includes(o.state) && o.builder) o.needs_sync = true;
        fl.builder = null;
        // A fix sent straight to a feature in review (the lead's `job builder fix`) goes back through review and verify.
        if (f.state === 'review') { f.state = 'building'; f.attention = null; }
        f.phase = 'verify';
        if (ev.task === 'fix') f.review = null;
        f.qa = null;
        break;
      }
      const t = f.tasks[ev.task];
      if (!t) return [{ do: 'log', text: `${f.slug}: done for unknown task ${ev.task}` }];
      // Asked because the builder seemed stopped, but it reports again: it wasn't stopped.
      if (f.state === 'needs-you' && f.stopped) { f.state = 'building'; f.attention = null; f.stopped = null; }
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
      fl.reviewer = false; // the feature's reviewer stays (with its context) for re-reviews until the feature is done
      break;
    case 'ready': break;
    case 'qa': // from scripts/verify, run by the dispatcher
      f.qa = { status: ev.pass ? 'pass' : 'fail' };
      fl.qa = false;
      // [verify] triage: checks that only failed once, or fail on the base branch too, aren't this feature's to fix.
      if (ev.flaky?.length) { f.qa.flaky = ev.flaky; note(f, 'dispatcher', `verify: ${ev.flaky.join(', ')} failed once and passed on a rerun (flaky)`); }
      if (ev.base_red?.length) {
        f.qa.base_red = ev.base_red;
        const text = `${ev.base_red.join(', ')} fail${ev.base_red.length > 1 ? '' : 's'} on the base branch too: not this feature's to fix; fix the base (runs/evidence.md)`;
        note(f, 'dispatcher', `verify: ${text}`);
        actions.push({ do: 'notify', text: `${f.slug}: ${text}` });
      }
      break;
    case 'conflict': // from scripts/merge: the branch no longer merges cleanly into the base
      if (ACTIVE.includes(f.state) && !f.needs_sync && f.phase !== 'sync') {
        f.needs_sync = true; f.attention = null;
        actions.push({ do: 'notify', text: `${f.slug} conflicts with the base branch; ${f.builder} merges it in, then it comes back for review` });
      }
      break;
    case 'mergefail': // from scripts/merge ([merge] verify): the merged result fails its checks; nothing was merged
      if (f.state === 'review') {
        f.attention = `merge check failed: the merged result fails its checks${ev.file ? ` (${ev.file})` : ''}`;
        note(f, 'dispatcher', f.attention);
        actions.push({ do: 'notify', text: `${f.slug}: ${f.attention}; it stays in review` });
      }
      break;
    case 'blocked':
      if (f.builder && fl.builder) fl.builder = null;
      f.prep = null;
      needsYou(f, ev.why, actions);
      break;
    case 'disputed': {
      const t = f.tasks[ev.task];
      if (!t) return [{ do: 'log', text: `${f.slug}: dispute for unknown task ${ev.task}` }];
      t.state = 'disputed';
      fl.builder = null; f.lessons = true; f.disputed = true;
      escalate(b, f, ev.task, `disputed: ${ev.why}`, ctx, actions);
      break;
    }
    case 'resolved': {
      fl.architect = null;
      actions.push({ do: 'stop', agent: architectOf(f) });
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
      fl.architect = null;
      actions.push({ do: 'stop', agent: architectOf(f) });
      needsYou(f, `${ev.task || 'verify'}: ${ev.why}`, actions);
      break;
    case 'mergefix': // you sent a failed merge check to the builder (board "Send to builder"): fix round, then review + verify again
      if (f.state !== 'review') return [{ do: 'log', text: `${f.slug}: mergefix ignored, it is ${f.state}` }];
      f.state = 'building'; f.phase = 'fixing'; f.round = 0; fl.builder = 'fix'; f.attention = null;
      f.verify_since = ctx.head(f.slug);
      note(f, 'human', `merge check failure sent to ${f.builder} (${ev.file})`);
      actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', ev.file, '--note', `the merge check failed: the checks fail on the base branch merged with this branch. Merge the base branch into your branch first, then make every failing check in the evidence pass`, '--report', `done ${f.slug} fix <sha>`] });
      break;
    case 'feedback': // your review, sent from the annotator (the builder saves it and reports it)
      f.lessons = true;
      f.state = 'building'; f.phase = 'fixing'; f.round = 0; fl.builder = 'fix'; f.attention = null;
      f.verify_since = ctx.head(f.slug);
      actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'fix', slug: f.slug, args: ['--inputs', ev.file, '--note', 'the human\'s review (sent from the annotator): handle every comment and answer each in runs/feedback-<n>-reply.md', '--report', `done ${f.slug} fix <sha>`] });
      break;
    // Autopilot prep: only for features the dispatcher is preparing (f.prep); otherwise the lead's.
    case 'needs-research':
      if (f.prep !== 'plan') break;
      if (f.research) { f.prep = null; actions.push({ do: 'stop', agent: architectOf(f) }); needsYou(f, `the architect wants research again: ${ev.why}`, actions); break; }
      f.state = 'researching'; f.prep = 'research';
      note(f, 'dispatcher', `autopilot: research first (${ev.why})`);
      actions.push({ do: 'stop', agent: architectOf(f) }, { do: 'job', agent: researcherOf(f), role: 'researcher', kind: 'research', slug: f.slug, args: ['--inbox'] });
      break;
    case 'researched':
      if (f.prep !== 'research') break;
      f.prep = null;
      actions.push({ do: 'stop', agent: researcherOf(f) });
      if (ev.verdict === 'blocked' || !ev.verdict) { needsYou(f, `research: ${ev.verdict || 'no verdict'} → research.md`, actions); break; }
      f.research = ev.verdict; f.state = 'specced'; // planned next, on the research
      note(f, 'dispatcher', `autopilot: research ${ev.verdict}`);
      break;
    case 'planned':
      if (!['plan', 'revise'].includes(f.prep)) break;
      f.critics = (f.critics || 0) + 1; f.prep = 'critic';
      actions.push({ do: 'job', agent: reviewerOf(f), role: 'reviewer', kind: 'plan-review', slug: f.slug, args: ['--inbox'] });
      break;
    case 'plan-reviewed':
      if (f.prep !== 'critic') break;
      f.prep = null;
      actions.push({ do: 'stop', agent: reviewerOf(f) });
      if (!ev.blockers) { f.prep = 'approve'; actions.push({ do: 'approve', slug: f.slug }); }
      else if ((f.critics || 0) < 2) {
        f.prep = 'revise';
        actions.push({ do: 'job', agent: architectOf(f), role: 'architect', kind: 'plan', slug: f.slug, args: ['--inbox', '--revise', 'runs/plan-review.md'] });
      } else {
        actions.push({ do: 'stop', agent: architectOf(f) });
        needsYou(f, `plan critic: ${ev.blockers} required finding${ev.blockers > 1 ? 's' : ''} left after one revision → runs/plan-review.md`, actions);
      }
      break;
    case 'learned':
      f.learn = 'done';
      actions.push({ do: 'stop', agent: architectOf(f) });
      break;
    case 'merged':
    case 'closed': {
      const agent = f.builder;
      f.state = ev.kind === 'merged' ? 'done' : 'dropped';
      f.phase = null; f.builder = null; f.slot = null; f.attention = null;
      actions.push({ do: 'cleanup', slug: f.slug, agent });
      actions.push({ do: 'notify', text: `${f.slug} ${ev.kind === 'merged' ? 'merged' : 'dropped'}; its crew stopped, space closed` });
      if (ev.kind === 'merged') for (const o of Object.values(b.features)) if (o !== f && ACTIVE.includes(o.state) && o.builder) o.needs_sync = true;
      if (ev.kind === 'merged' && (f.lessons || f.decisions.length)) f.learn = 'pending'; // an architect distils it (one at a time)
      break;
    }
  }
  return actions;
}

export function reconcile(b, ctx) {
  const actions = [];
  // Both vendors out of credits ([vendors] failover): nothing new starts until one is back (restored).
  if (ctx.paused) return actions;
  const live = Object.values(b.features);
  let running = live.filter((f) => (ACTIVE.includes(f.state) || f.state === 'needs-you') && f.builder).length;

  // Dependencies (f.after): a ready or queued feature whose predecessors aren't merged waits, and says for what.
  // Building on one in review (stacked_on) is only ever your choice (scripts/start), never automatic.
  const waitsFor = (f) => { const bl = blockers(b, f); return bl.hard.length || (bl.soft && f.stacked_on !== bl.soft) ? blockerText(bl) : null; };
  for (const f of live.filter((x) => ['ready', 'queued'].includes(x.state))) {
    const why = waitsFor(f);
    if (why && f.held !== why) { f.held = why; actions.push({ do: 'log', text: `${f.slug} waits: ${why}` }); }
    else if (!why && f.held?.startsWith('after ')) f.held = null;
  }

  // Work is picked by priority first (rank: high, normal, low; a predecessor gets its successors' priority), then age.
  const prio = {}, byPrio = (x, y) => rank(b, x, prio) - rank(b, y, prio);

  // Autopilot: approved specs (specced, not on hold) go to the architect without the lead, by priority then oldest; as many
  // prepare at once as builders may run. Not with [autopilot] from = "ready": specced features are yours to plan.
  if (ctx.autopilot && (ctx.autopilotPlans ?? true)) {
    let prepping = live.filter((x) => x.prep && ['planning', 'researching'].includes(x.state)).length;
    for (const f of live.filter((x) => x.state === 'specced' && !x.on_hold).sort((x, y) => byPrio(x, y) || (x.created || '').localeCompare(y.created || ''))) {
      if (prepping >= ctx.maxParallel) break;
      prepping += 1;
      Object.assign(f, { state: 'planning', prep: 'plan', autopilot: true, critics: 0 });
      note(f, 'dispatcher', 'autopilot: planning');
      actions.push({ do: 'job', agent: architectOf(f), role: 'architect', kind: 'plan', slug: f.slug, args: ['--inbox'] });
    }
  }

  // Auto-start ([run] auto_start, or autopilot): Ready features (not on hold) queue themselves by priority, then in the order they became ready, unless they share
  // files with work in progress; then they wait (f.held says why) and you can start them anyway.
  if (ctx.autoStart || ctx.autopilot) {
    for (const f of live.filter((x) => x.state === 'ready' && !x.on_hold && Object.keys(x.tasks).length).sort((x, y) => byPrio(x, y) || (x.ready_since || x.created || '').localeCompare(y.ready_since || y.created || ''))) {
      if (waitsFor(f)) continue;
      const ov = overlapsInProgress(b, f);
      if (ov.length) {
        const held = `waits for ${overlapText(ov)}: shared files`;
        if (f.held !== held) { f.held = held; actions.push({ do: 'log', text: `${f.slug} ${held}` }); }
        continue;
      }
      Object.assign(f, { state: 'queued', queued_at: new Date().toISOString(), held: null });
      actions.push({ do: 'log', text: `${f.slug} queued (auto-start)` });
    }
  }

  // Start queued features, by priority then oldest, while fewer than maxParallel are in progress; ones on hold (f.on_hold) wait.
  // Each gets its own builder (builder-<slug>) in its own Herdr space; it stays until the feature is merged.
  for (const f of live.filter((x) => x.state === 'queued' && !x.on_hold).sort((x, y) => byPrio(x, y) || (x.queued_at || '').localeCompare(y.queued_at || ''))) {
    if (running >= ctx.maxParallel) break;
    if (waitsFor(f)) continue;
    running += 1;
    const agent = `builder-${f.slug}`;
    Object.assign(f, { builder: agent, state: 'building', phase: 'build', round: 0, review: null, qa: null, last_event: new Date(ctx.now ?? Date.now()).toISOString(), stalled: null });
    if (f.slot == null) f.slot = freeSlot(b); // its own ports while in progress ([ports])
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
      if (f.review.status === 'pass' && f.qa.status === 'pass' && f.needs_sync) {
        // The base moved meanwhile (another feature merged): sync first (below), then verify again, then ask you.
      } else if (f.review.status === 'pass' && f.qa.status === 'pass') {
        // Ready for you: the dispatcher writes the summary (no agent needed), you review and merge locally.
        f.phase = 'shipped'; f.state = 'review'; f.ready_at = new Date().toISOString();
        actions.push({ do: 'summary', slug: f.slug });
        const m = ctx.mergePolicy ? mergeDecision(f, ctx.mergePolicy, ctx.diffStat?.(f.slug) ?? null) : { auto: false };
        if (m.auto) actions.push({ do: 'automerge', slug: f.slug, why: m.why });
        else actions.push({ do: 'notify', text: `${f.slug} ready for your review: ${f.title}${m.why ? ` · not auto-merged: ${m.why}` : ''}` });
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

  // Each feature has its own reviewer and verify runs are scripts: all features in verify are checked at once.
  for (const f of building.filter((x) => x.phase === 'verify')) {
    const fl = inflight(f);
    if (!f.review && !fl.reviewer) {
      fl.reviewer = true;
      actions.push({ do: 'job', agent: reviewerOf(f), role: 'reviewer', kind: 'review', slug: f.slug, args: f.round && f.verify_since ? ['--since', f.verify_since] : [] });
    }
    if (!f.qa && !fl.qa) {
      fl.qa = true;
      actions.push({ do: 'verify', slug: f.slug });
    }
  }

  // Escalations: the feature's own architect, one target at a time.
  for (const f of live) {
    const fl = inflight(f);
    if (!(f.escalate || []).length || fl.architect) continue;
    const e = f.escalate.shift();
    fl.architect = e.target;
    actions.push({ do: 'job', agent: architectOf(f), role: 'architect', kind: 'resolve', slug: f.slug, args: ['--target', e.target, '--note', e.why] });
  }

  // Learnings from merged features: one at a time, since they all edit learnings.md.
  for (const f of live.filter((x) => x.learn === 'pending')) {
    if (live.some((x) => x.learn === 'running')) break;
    f.learn = 'running';
    actions.push({ do: 'job', agent: architectOf(f), role: 'architect', kind: 'learn', slug: f.slug, args: [] });
  }

  // Sync after another feature merged, once the builder is idle.
  for (const f of live.filter((x) => x.needs_sync && ACTIVE.includes(x.state))) {
    const fl = inflight(f);
    if (fl.builder || !['verify', 'shipped'].includes(f.phase) || fl.reviewer || fl.qa) continue;
    f.needs_sync = false; fl.builder = 'sync'; f.phase = 'sync';
    if (f.state === 'review') f.state = 'building';
    actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'sync', slug: f.slug, args: ['--report', `done ${f.slug} sync <sha>`] });
  }

  // A builder that stopped (idle ≥ 10 s after working) with tasks it never finished, while nothing is being checked,
  // fixed or resolved: e.g. a fix job arrived mid-build and it took that as the whole job. It gets those tasks again,
  // once; if it stops again with the same tasks left, you're asked.
  const now = ctx.now ?? Date.now();
  for (const f of live.filter((x) => x.state === 'building' && x.phase === 'build' && x.builder)) {
    const since = b.idle?.[f.builder];
    if (!since) continue;
    const fl = inflight(f);
    const tasks = Object.entries(f.tasks);
    // fixing counts too: a builder that went on with later tasks after a failed check and never came back to it
    const left = tasks.filter(([, t]) => ['building', 'fixing'].includes(t.state)).map(([id]) => id);
    const failed = tasks.filter(([, t]) => t.state === 'fixing').map(([id]) => id);
    if (!left.length || fl.architect || (f.escalate || []).length
      || tasks.some(([, t]) => ['checking', 'escalated', 'disputed'].includes(t.state))) continue;
    const key = left.join(',');
    // A second stop asks you only after 10 min idle: a builder waiting on its background subagents looks idle too.
    if (now - Date.parse(since) < (f.resumed === key ? 600_000 : 10_000)) continue;
    delete b.idle[f.builder];
    if (f.resumed === key) { needsYou(f, `${f.builder} stopped twice with ${key} unfinished`, actions); f.stopped = true; continue; }
    f.resumed = key; fl.builder = 'build';
    actions.push({ do: 'log', text: `${f.slug}: ${f.builder} stopped with ${key} unfinished; sending them again` });
    actions.push({ do: 'job', agent: f.builder, role: 'builder', kind: 'build', slug: f.slug, args: ['--tasks', key, '--note', `Continue the build: ${key} are not done yet.${failed.length ? ` ${failed.join(', ')} failed their check: fix them first (runs/<task>/check.log) and report each done again.` : ''}`] });
  }

  // An agent that ended its turn with a job in flight and no report since that job was sent (seen with Codex after
  // a failover: "I'm reporting the existing commit", then no report; or "not submitted because the check still
  // fails"): reminded once after a minute; ending that job silently again (idle 10 min, as background subagents
  // look idle too) → you. f.jobs comes from the dispatcher.
  for (const [agent, since] of Object.entries(b.idle || {})) {
    const work = inFlight(b, agent);
    const f = work && b.features[work.slug];
    const job = f && (f.jobs || []).findLast((j) => j.agent === agent);
    // idle from before this job was sent (it reported its last one, then got a new job) isn't ending this job
    if (!job || job.done || f.state === 'needs-you' || Date.parse(since) < Date.parse(job.sent)) continue;
    b.nudged ||= {};
    const key = `${f.slug}:${job.kind}:${job.sent}`;
    if (now - Date.parse(since) < (b.nudged[agent] === key ? 600_000 : 60_000)) continue;
    delete b.idle[agent];
    if (b.nudged[agent] === key) { needsYou(f, `${agent} ended its ${job.kind} job twice without a report`, actions); continue; }
    b.nudged[agent] = key;
    actions.push({ do: 'log', text: `${agent} ended its ${job.kind} job of ${f.slug} without a report; reminding it` });
    actions.push({ do: 'send', agent, slug: f.slug, text: `You ended your turn without the report your ${job.kind} job asks for (${f.slug}). Report now, as the job file says: its done line if the work is finished (also when it was already committed earlier), or "blocked ${f.slug} [<task>]: <why>" if you can't finish it (a check that still fails, a conflict with a decision, a question). Still working in the background? Carry on and report when done.` });
  }

  // Watchdog ([dispatch] stall_minutes, 0 = off): a building feature with no report for that long while none of its
  // agents is working is flagged (note + notify), then again after 2×, 4×, … that long while nothing moves. From the
  // second flag on it also shows on its card and in the Needs-you strip (f.attention). Any report for it starts over.
  // "Working" only counts for agents still in the crew: a stopped agent never sends its idle event, and its stale
  // flag kept the watchdog quiet for 4 h.
  if (ctx.crewAgents) for (const a of Object.keys(b.worked || {})) if (!ctx.crewAgents.includes(a)) delete b.worked[a];
  const stallMs = (ctx.stallMinutes ?? 45) * 60_000;
  if (stallMs > 0) {
    for (const f of live.filter((x) => x.state === 'building')) {
      if (!f.last_event) { f.last_event = new Date(now).toISOString(); continue; } // boards from before the watchdog
      const since = Date.parse(f.last_event);
      const n = f.stalled ? (f.stall_count || 1) : 0;
      // first flag: stall_minutes after the last report; flag n+1: stall_minutes × 2^n after flag n
      if (n ? now - Date.parse(f.stalled) < stallMs * 2 ** n : now - since < stallMs) continue;
      if ([f.builder, reviewerOf(f), architectOf(f)].some((a) => a && b.worked?.[a])) continue;
      const mins = Math.round((now - since) / 60_000);
      const span = mins >= 120 ? `${Math.round(mins / 60)} h` : `${mins} min`;
      f.stalled = new Date(now).toISOString(); f.stall_count = n + 1;
      note(f, 'dispatcher', `no progress for ${span}`);
      if (n) f.attention = `no progress for ${span} (${f.phase || 'build'}): check ${f.builder || 'its crew'}`;
      actions.push({ do: 'notify', text: `${f.slug}: no progress for ${span} (${f.phase || 'build'}); check ${f.builder || 'its crew'}` });
    }
  }

  // An agent stuck in Herdr's error state (an API or tool error ended its turn) with a job in flight: after
  // ERROR_MS it is restarted with its last job, like a crash (once per job; again → you).
  for (const [agent, at] of Object.entries(b.errored || {})) {
    if (now - Date.parse(at) < ERROR_MS) continue;
    delete b.errored[agent];
    const work = inFlight(b, agent);
    if (!work) continue;
    b.restarts ||= {};
    const key = `${work.slug}:${work.kind}:${work.round}`;
    if (b.restarts[agent] === key) { needsYou(b.features[work.slug], `${agent} failed twice during ${work.kind} (error state)`, actions); continue; }
    b.restarts[agent] = key;
    delete (b.attention || {})[agent];
    actions.push({ do: 'restart', agent, slug: work.slug, fresh: true }, { do: 'log', text: `${agent} has been in error for ${Math.round((now - Date.parse(at)) / 60_000)} min during ${work.kind} of ${work.slug}; restarting it with the same job` });
  }
  return actions;
}

// One word for Herdr: what the dispatcher shows as its own agent status.
export function attentionState(b) {
  if (Object.keys(b.failover?.out || {}).length >= 2) return 'blocked';
  if (Object.keys(b.attention || {}).length || Object.values(b.features).some((f) => f.state === 'needs-you' || (f.state === 'review' && f.attention) || (f.state === 'building' && f.attention?.startsWith('no progress')))) return 'blocked';
  const working = Object.values(b.features).some((f) => f.state === 'building');
  return working ? 'working' : 'idle';
}
