// Vendor failover ([vendors] failover = true): which agent CLI is out of credits, machine-wide.
// State: ~/.foundry/vendors.json  {"claude": {"out_since": ISO, "until": ISO|null, "kind": "5-hour"|"weekly"|…, "seen_by": "<project>/<agent>", "probe_at": ISO}}
// One subscription covers every project, so every project's dispatcher reads and writes the same file.
// Detection reads the agent's own session log (docs/spikes.md, "Vendor failover spike"):
//   Claude: transcript entry isApiErrorMessage, error "rate_limit", text "You've hit your 5-hour limit · resets 12:20am (Europe/Warsaw) · …"
//   Codex:  rollout token_count rate_limits (rate_limit_reached_type, primary/secondary used_percent + resets_at), or an error event
import fs from 'node:fs';
import path from 'node:path';
import { foundryHome } from './common.mjs';
import { transcriptDir } from './usage.mjs';

export const VENDORS = ['claude', 'codex'];
export const other = (v) => (v === 'claude' ? 'codex' : 'claude');
export const vendorName = (v) => (v === 'claude' ? 'Claude' : 'Codex');

const file = () => path.join(foundryHome(), 'vendors.json');
export function readVendors() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } }
function write(state) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(tmp, file()); // atomic: other projects never read half a file
}
const change = (fn) => { const s = readVendors(); fn(s); write(s); };

// Out now: marked, and its reset time (if known) hasn't passed.
export function isOut(v, now = Date.now()) {
  const e = readVendors()[v];
  return Boolean(e) && !(e.until && Date.parse(e.until) <= now);
}
export const markOut = (v, entry) => change((s) => { s[v] = { out_since: new Date().toISOString(), ...s[v], ...entry }; });
export const markBack = (v) => change((s) => { delete s[v]; });
export const setProbe = (v, at) => change((s) => { if (s[v]) s[v].probe_at = at; });

// Wall-clock time in an IANA zone → epoch ms.
function offset(tz, t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
}
const zoned = (y, mo, d, h, mi, tz) => { const g = Date.UTC(y, mo, d, h, mi); return g - offset(tz, g - offset(tz, g)); };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "resets 12:20am (Europe/Warsaw)" / "resets Dec 28, 10pm (…)" → the next such moment after now, ISO; null if unreadable.
export function parseReset(text, now = Date.now()) {
  const m = text.match(/resets (?:([A-Za-z]{3})[a-z]* (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?: \(([^)]+)\))?/i);
  if (!m) return null;
  let tz = m[6] || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try { offset(tz, now); } catch { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; }
  const h = (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), mi = Number(m[4] || 0);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(now)).map((x) => [x.type, Number(x.value)]));
  let t;
  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    if (mo < 0) return null;
    t = zoned(p.year, mo, Number(m[2]), h, mi, tz);
    if (t < now - 86400e3) t = zoned(p.year + 1, mo, Number(m[2]), h, mi, tz);
  } else {
    t = zoned(p.year, p.month - 1, p.day, h, mi, tz);
    if (t <= now) t = zoned(p.year, p.month - 1, p.day + 1, h, mi, tz);
  }
  return new Date(t).toISOString();
}

// Claude's limit message → {kind, until} or null. Only "hit your … limit": a plain 429 / overload is not a quota.
export function parseClaudeLimit(text, now = Date.now()) {
  const m = text.match(/hit your ([\w-]+) limit/i) || (/credit balance is too low/i.test(text) && [null, 'credits']);
  return m ? { kind: m[1], until: parseReset(text, now) } : null;
}

// Codex: a token_count rate_limits snapshot or an error event → {kind, until} or null.
export function parseCodexLimit(payload) {
  if (payload?.type === 'error' && /usage limit|credits|quota/i.test(payload.message || '')) return { kind: 'usage', until: null };
  const r = payload?.type === 'token_count' && payload.rate_limits;
  if (!r) return null;
  const full = [r.primary, r.secondary].filter((w) => w && w.used_percent >= 100);
  if (!r.rate_limit_reached_type && !full.length) return null;
  const resets = (full.length ? full : [r.primary, r.secondary]).filter((w) => w?.resets_at).map((w) => w.resets_at * 1000);
  return { kind: r.rate_limit_reached_type || 'usage', until: resets.length ? new Date(Math.max(...resets)).toISOString() : null };
}

const tail = (f, bytes = 256 * 1024) => {
  const fd = fs.openSync(f, 'r');
  try {
    const size = fs.fstatSync(fd).size, start = Math.max(0, size - bytes), buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8').split('\n');
  } finally { fs.closeSync(fd); }
};
const recent = (dir, re, since) => {
  try { return fs.readdirSync(dir, { recursive: true }).filter((n) => re.test(n)).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).mtimeMs >= since); } catch { return []; }
};

// Did this agent just hit its vendor's limit? Reads its session logs written since `since` (ms) − 5 min.
// Returns {vendor, kind, until} or null.
export function detectLimit(vendor, { cwd, project, since = Date.now(), now = Date.now() }) {
  const from = since - 5 * 60_000;
  if (vendor === 'claude') {
    for (const f of recent(transcriptDir(cwd), /\.jsonl$/, from)) {
      for (const line of tail(f).reverse()) {
        if (!line.includes('"isApiErrorMessage":true') || !line.includes('rate_limit')) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (Date.parse(e.timestamp) < from) break;
        const text = (e.message?.content || []).map((c) => c?.text || '').join(' ');
        const hit = parseClaudeLimit(text, now);
        if (hit) return { vendor, ...hit };
      }
    }
    return null;
  }
  for (const f of recent(path.join(foundryHome(), project, 'codex-home', 'sessions'), /rollout-.*\.jsonl$/, from)) {
    let lines; try { lines = tail(f); } catch { continue; }
    const meta = fs.readFileSync(f, 'utf8').slice(0, 64 * 1024).split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === 'session_meta');
    if (meta?.payload?.cwd !== cwd) continue;
    let snapshot = null;
    for (const line of lines) {
      if (!line.includes('rate_limit') && !line.includes('"error"')) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (Date.parse(e.timestamp) < from) continue;
      if (e.payload?.rate_limits) snapshot = e.payload;
      const hit = parseCodexLimit(e.payload);
      if (hit) return { vendor, ...hit, until: hit.until || (snapshot && parseCodexLimit({ ...snapshot, rate_limits: { ...snapshot.rate_limits, rate_limit_reached_type: 'x' } })?.until) || null };
    }
  }
  return null;
}
