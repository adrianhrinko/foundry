// Merge policy: may a feature that is ready merge without your review? Pure; the dispatcher supplies the diff facts.
// Everything must hold; anything unusual goes to you. Agents never decide this: you set the policy, a script applies it.

// Minimal glob: ** = any path segments, * = within a segment.
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// f: board feature · policy: cfg.merge · diff: { lines, files: [paths] } or null when unknown.
// Returns { auto: boolean, why: string } (why: the first reason it needs you, or what made it eligible).
export function mergeDecision(f, policy, diff) {
  // You asked for it (f.auto_merge "yes", or autopilot on → policy.autopilot): anything approved and green merges,
  // except review_paths. Only the blanket policy (auto quick|always) keeps the extra guardrails below.
  const asked = f.auto_merge === 'yes' || (policy.autopilot && f.auto_merge !== 'no');
  const wanted = f.auto_merge === 'no' ? false
    : asked || policy.auto === 'always' || (policy.auto === 'quick' && f.lane === 'quick');
  if (!wanted) return { auto: false, why: 'your review (merge policy)' };
  if (f.review?.status !== 'pass') return { auto: false, why: 'the agent review did not approve' };
  if (f.qa?.status !== 'pass') return { auto: false, why: 'checks did not pass' };
  if (f.qa.base_red?.length) return { auto: false, why: `${f.qa.base_red.join(', ')} fail on the base branch too` };
  if (asked) {
    if (!diff) return { auto: false, why: 'diff size unknown' };
    const hit = diff.files.find((p) => (policy.review_paths || []).map(globToRegExp).some((re) => re.test(p)));
    const by = f.auto_merge === 'yes' ? 'auto-merge on' : 'autopilot';
    return hit ? { auto: false, why: `it touches ${hit}` } : { auto: true, why: `${by}: ${diff.lines} lines, approved, checks green` };
  }
  if ((f.decisions || []).length) return { auto: false, why: 'agents made decisions you should see' };
  if (f.disputed || Object.values(f.tasks || {}).some((t) => t.escalations)) return { auto: false, why: 'it had a dispute or escalation' };
  const rounds = (f.round || 0) + Object.values(f.tasks || {}).reduce((n, t) => n + (t.round || 0), 0);
  if (rounds > 1) return { auto: false, why: `it needed ${rounds} fix rounds` };
  if (!diff) return { auto: false, why: 'diff size unknown' };
  if (diff.lines > policy.max_lines) return { auto: false, why: `${diff.lines} changed lines (limit ${policy.max_lines})` };
  const res = (policy.review_paths || []).map(globToRegExp);
  const hit = diff.files.find((p) => res.some((re) => re.test(p)));
  if (hit) return { auto: false, why: `it touches ${hit}` };
  return { auto: true, why: `${diff.lines} lines, approved, checks green` };
}
