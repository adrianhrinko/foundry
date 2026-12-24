// foundry board: kanban of ~/.foundry/<project>/board.json, live; click a ticket for its full page
// (Brief · Tasks · Overview · Activity); Graph shows the dependencies between features. Review happens in herdr-annotator (Review button → its tab in the feature's space).
// Opened by /fy:board:
//   herdr-app do tab.new --name board --mod foundry-board --props '{"project":"<p>","scripts":"<plugin>/scripts","repo":"<repo>"}'
import { View, div, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState, Popover, Scrollbar } from "gpui-base";
import { props, readTextFile, writeTextFile, watchFolder, exec, run, theme, home, settings } from "herdr";

// Task state → [icon in the task menu, words on its page].
const TASK_STATE = { done: ["✓", "✓ done"], building: ["⟳", "⟳ building"], checking: ["…", "… checking"], fixing: ["↺", "↺ fixing"],
  queued: ["○", "queued"], escalated: ["⚠", "⚠ with the architect"], disputed: ["⚠", "⚠ disputed"] };

// A third entry `true`: the column shows only while a feature is in it (work going on right now).
const COLUMNS = [
  ["Ideas", ["idea"]],
  ["Specifying", ["specifying"], true],
  ["Specced", ["specced"]],
  ["Planning", ["researching", "planning", "planned"], true],
  ["Ready", ["ready"], true], // waits for you to start it (no auto-start, or held)
  ["Queued", ["queued"]], // started, waits for a free builder
  ["Building", ["building", "needs-you"], true],
  ["In review", ["review"]],
  ["Done", ["done"]],
];
// States a feature can be deleted in (no code yet); the same list as scripts/board's.
// Columns share the width equally while it lasts; when it gets tight, empty ones give theirs up first (down to a
// sliver), and a column with cards keeps at least CARD_COL_W.
const CARD_COL_W = 150, EMPTY_COL_W = 36;
const DELETABLE = ["idea", "specifying", "specced", "researching", "planning", "planned", "ready"];
// Dependencies (f.after, f.epic): the same rules as blockers()/depth() in scripts/lib/store.mjs.
const PRE = ["idea", "specifying", "specced", "researching", "planning", "planned", "ready", "queued"]; // not started yet
// On hold (f.on_hold = why): parked in its column, dashed and faded; the dispatcher never starts or builds it.
// Not while a builder is at work (building, review). Hold offers these reasons.
const HOLDABLE = [...PRE, "needs-you"];
const VENDOR = { claude: "Claude", codex: "Codex" };
const HOLD_REASONS = ["Blocker", "Needs a spike", "Waits on other tickets", "Needs a decision"];
const holdColor = (t) => t.warning ?? t.ansi3 ?? t.blocked;
const since = (iso) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
// What is happening to a feature that hasn't started building, in words: [text, colour], or null.
function stateLine(f, t, free) {
  if (f.on_hold) return null;
  if (f.state === "specifying") return [`⟳ spec being written${f.specifying_since ? ` · ${since(f.specifying_since)}` : ""}`, t.working];
  if (f.state === "researching") return ["⟳ researcher checking", t.working];
  if (f.state === "planning") return ["⟳ architect planning", t.working];
  if (f.state === "planned") return ["plan waits for your OK →", t.blocked];
  if (f.state === "queued" && free) return ["⟳ started · waits for a builder", t.working];
  return null;
}
function blockers(b, f) {
  const hard = [], review = [];
  for (const s of f.after || []) {
    const p = b.features[s];
    if (!p) hard.push(`${s} (unknown)`);
    else if (p.state === "done") continue;
    else if (p.state === "review") review.push(s);
    else hard.push(`${s} (${p.state})`);
  }
  if (!hard.length && review.length > 1) return { hard: review.map((s) => `${s} (review)`), soft: null };
  return { hard, soft: hard.length ? null : review[0] || null };
}
function depth(b, f, memo) {
  if (f.slug in memo) return memo[f.slug];
  const open = (f.after || []).map((s) => b.features[s]).filter((p) => p && p.state !== "done");
  return (memo[f.slug] = open.length ? 1 + Math.max(...open.map((p) => depth(b, p, memo))) : 0);
}
// Priority (f.priority high|normal|low): the same rule as rank() in scripts/lib/store.mjs, the highest of its own and
// that of every open feature after it. → 0 high, 1 normal, 2 low.
const PRIORITY = [["high", "▲ high"], ["normal", "normal"], ["low", "▼ low"]];
function rank(b, f, memo) {
  if (f.slug in memo) return memo[f.slug];
  memo[f.slug] = 1;
  const own = f.priority ? PRIORITY.findIndex(([p]) => p === f.priority) : 1;
  const after = Object.values(b.features).filter((o) => (o.after || []).includes(f.slug) && !["done", "dropped"].includes(o.state));
  return (memo[f.slug] = Math.min(own === -1 ? 1 : own, ...after.map((o) => rank(b, o, memo))));
}
// An epic's colour: one of the theme's ANSI colours, by the index the board keeps for it (board.epics, set when the
// epic is first used: a colour no other epic has); epics not in it get one the same way (epicColors in
// scripts/lib/store.mjs). epicIndex is refreshed on every reload.
const EPIC_COLORS = ["ansi4", "ansi5", "ansi6", "ansi2", "ansi3", "ansi1", "ansi12", "ansi13", "ansi14", "ansi10", "ansi11", "ansi9"];
let epicIndex = {};
function epicColors(b) {
  const live = Object.values(b.features).filter((f) => f.epic && f.state !== "dropped")
    .sort((x, y) => (x.created || "").localeCompare(y.created || "") || x.slug.localeCompare(y.slug));
  const names = [...new Set(live.map((f) => f.epic))];
  const out = {};
  for (const n of names) if (Number.isInteger(b.epics?.[n])) out[n] = b.epics[n];
  for (const n of names.filter((x) => !(x in out))) {
    const used = Array(EPIC_COLORS.length).fill(0);
    for (const i of Object.values(out)) used[i % EPIC_COLORS.length]++;
    out[n] = used.indexOf(Math.min(...used));
  }
  return out;
}
// The theme's ANSI colours, distinct ones only (many themes make the bright ones equal to the normal ones, and a
// missing one fell back to the accent, so epics shared a colour); filled up to EPIC_COLORS.length from fixed hues.
const EPIC_HUES = ["#61afef", "#c678dd", "#56b6c2", "#98c379", "#e5c07b", "#e06c75", "#d19a66", "#f78fb3", "#7fdbca", "#82aaff", "#b5bd68", "#ff9e64"];
function epicPalette(t) {
  const out = [];
  for (const c of [...EPIC_COLORS.map((k) => t[k]), ...EPIC_HUES]) {
    const v = typeof c === "string" ? c.toLowerCase() : null;
    if (v && !out.includes(v) && out.length < EPIC_COLORS.length) out.push(v);
  }
  return out;
}
const epicColor = (t, name) => epicPalette(t)[(epicIndex[name] ?? 0) % EPIC_COLORS.length];

// Only the direct predecessors in a dependency list: one another entry already comes after is left out (directDeps
// in scripts/lib/store.mjs). depsOf(id) → ids.
function directDeps(list, depsOf) {
  const memo = {};
  const ancestors = (id, path = new Set()) => {
    if (memo[id]) return memo[id];
    const out = new Set();
    if (path.has(id)) return out;
    path.add(id);
    for (const d of depsOf(id)) { out.add(d); for (const a of ancestors(d, path)) out.add(a); }
    path.delete(id);
    return (memo[id] = out);
  };
  return list.filter((x) => !list.some((y) => y !== x && ancestors(y).has(x)));
}

// The dependency graph's layout. One band per epic, stacked top to bottom (by name, finished ones last, then features
// without an epic), with every shown feature in it, linked or not. Columns are shared by all bands: a feature sits one
// column right of its rightmost predecessor (direct predecessors only); one without predecessors, just left of its
// first successor, or in the first column when nothing follows it. So arrows always point right, also between epics.
// An arrow that skips columns runs through a slot of its own in each column it passes (in its target's band), so it
// never goes behind a card. In a band, columns are ordered to cross as few arrows as possible (barycenter sweeps, best
// kept), and cards sit level with what they connect to in the band. Done ones only on request.
const NODE_W = 210, NODE_H = 66, GAP_X = 90, GAP_Y = 18, PAD = 24, LANE_H = 10, BAND_GAP = 44, LABEL_H = 26;
function graphLayout(b, showDone) {
  const shown = Object.values(b.features).filter((f) => f.state !== "dropped" && (showDone || f.state !== "done"));
  const by = Object.fromEntries(shown.map((f) => [f.slug, f]));
  const all = (s) => (by[s].after || []).filter((p) => by[p]);
  const preds = Object.fromEntries(shown.map((f) => [f.slug, directDeps(all(f.slug), all)]));
  const succs = Object.fromEntries(shown.map((f) => [f.slug, []]));
  for (const f of shown) for (const p of preds[f.slug]) succs[p].push(f.slug);
  const layer = {};
  const layerOf = (s) => (s in layer ? layer[s] : (layer[s] = preds[s].length ? 1 + Math.max(...preds[s].map(layerOf)) : 0));
  shown.forEach((f) => layerOf(f.slug));
  for (const f of shown) if (!preds[f.slug].length && succs[f.slug].length) layer[f.slug] = Math.min(...succs[f.slug].map((o) => layer[o])) - 1;
  const ncols = shown.length ? 1 + Math.max(...shown.map((f) => layer[f.slug])) : 0;
  // Bands.
  const open = (n) => shown.some((f) => (f.epic || null) === n && f.state !== "done");
  const names = [...new Set(shown.filter((f) => f.epic).map((f) => f.epic))].sort((a, c) => open(c) - open(a) || a.localeCompare(c));
  const epics = [...names, ...(shown.some((f) => !f.epic) ? [null] : [])];
  // Items per band and column: cards, and a lane slot for each arrow in each column it skips.
  const cols = epics.map(() => Array.from({ length: ncols }, () => [])), band = {}, up = {}, down = {}, h = {}, chains = [];
  const put = (id, bi, l, height) => { cols[bi][l].push(id); band[id] = bi; h[id] = height; up[id] = []; down[id] = []; };
  for (const f of shown) put(f.slug, epics.indexOf(f.epic || null), layer[f.slug], NODE_H);
  for (const f of shown) for (const p of preds[f.slug]) {
    const s = f.slug;
    let prev = p; const chain = [p];
    for (let l = layer[p] + 1; l < layer[s]; l++) { const id = `${p}>${s}@${l}`; put(id, band[s], l, LANE_H); down[prev].push(id); up[id].push(prev); chain.push(id); prev = id; }
    down[prev].push(s); up[s].push(prev); chain.push(s);
    chains.push({ chain, met: by[p].state === "done" });
  }
  const age = (a, c) => (by[a].created || "").localeCompare(by[c].created || "");
  const y = {}, bands = [];
  let top = PAD;
  epics.forEach((epic, bi) => {
    const cs = cols[bi], near = (nb, id) => nb[id].filter((o) => band[o] === bi); // links inside this band only
    // Order: start by age, then sweep down and up by the mean position of neighbours; keep the order with the
    // fewest crossings.
    const rank = {};
    const setRanks = () => cs.forEach((c) => c.forEach((id, i) => { rank[id] = i; }));
    const sortBy = (c, nb) => {
      const key = Object.fromEntries(c.map((id) => { const xs = near(nb, id).map((o) => rank[o]); return [id, xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : rank[id]]; }));
      c.sort((a, x) => key[a] - key[x] || rank[a] - rank[x]);
      c.forEach((id, i) => { rank[id] = i; });
    };
    const crossings = () => {
      let n = 0;
      for (const c of cs) {
        const es = c.flatMap((id) => near(down, id).map((o) => [rank[id], rank[o]]));
        for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) if ((es[i][0] - es[j][0]) * (es[i][1] - es[j][1]) < 0) n++;
      }
      return n;
    };
    cs.forEach((c) => c.sort((a, x) => (by[a] && by[x] ? age(a, x) : by[a] ? -1 : by[x] ? 1 : 0)));
    setRanks();
    let best = cs.map((c) => [...c]), fewest = crossings();
    for (let i = 0; i < 8 && fewest; i++) {
      if (i % 2 === 0) for (let l = 1; l < cs.length; l++) sortBy(cs[l], up);
      else for (let l = cs.length - 2; l >= 0; l--) sortBy(cs[l], down);
      const n = crossings();
      if (n < fewest) { fewest = n; best = cs.map((c) => [...c]); }
    }
    best.forEach((c, l) => { cs[l] = c; });
    // Heights: stack each column, then pull items level with their neighbours (left to right, then back), never
    // overlapping and keeping the order.
    cs.forEach((c) => { let at = 0; for (const id of c) { y[id] = at; at += h[id] + GAP_Y; } });
    const mid = (id) => y[id] + h[id] / 2;
    const level = (c, nb) => {
      let floor = -Infinity;
      for (const id of c) {
        const xs = near(nb, id).map(mid);
        const want = xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length - h[id] / 2 : y[id];
        y[id] = Math.max(want, floor);
        floor = y[id] + h[id] + GAP_Y;
      }
    };
    for (let i = 0; i < 2; i++) {
      for (let l = 1; l < cs.length; l++) level(cs[l], up);
      for (let l = cs.length - 2; l >= 0; l--) level(cs[l], down);
    }
    const ids = cs.flat(), minY = Math.min(...ids.map((id) => y[id]));
    const bottom = Math.max(...ids.map((id) => y[id] + h[id])) - minY;
    for (const id of ids) y[id] += top + LABEL_H - minY;
    const fs = shown.filter((f) => (f.epic || null) === epic);
    bands.push({ y: top, h: LABEL_H + bottom, epic, done: fs.filter((f) => f.state === "done").length, total: fs.length });
    top += LABEL_H + bottom + BAND_GAP;
  });
  const xOf = (id) => PAD + (by[id] ? layer[id] : Number(id.split("@").at(-1))) * (NODE_W + GAP_X);
  const at = (id) => y[id] + h[id] / 2;
  const pos = Object.fromEntries(shown.map((f) => [f.slug, { x: xOf(f.slug), y: y[f.slug] }]));
  const edges = chains.map(({ chain, met }) => {
    // Points: out of the predecessor, across each lane slot, into the successor.
    const pts = [[xOf(chain[0]) + NODE_W, at(chain[0])]];
    for (const id of chain.slice(1, -1)) pts.push([xOf(id), at(id)], [xOf(id) + NODE_W, at(id)]);
    const to = chain.at(-1);
    pts.push([xOf(to) - 7, at(to)]);
    return { to, met, pts, head: [xOf(to), at(to)] };
  });
  return { nodes: shown, pos, edges, bands, w: PAD * 2 + ncols * NODE_W + Math.max(0, ncols - 1) * GAP_X,
    h: epics.length ? top - BAND_GAP + PAD : 0 };
}
// A running merge (scripts/merge writes ~/.foundry/<p>/merge-<slug>.json): "test (4/5) · 1m40s".
const elapsed = (iso) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`; };
const mergeLine = (m) => `${m.step} (${m.steps.indexOf(m.step) + 1}/${m.steps.length}) · ${elapsed(m.since)}`;
const MERGE_FAILED = "merge check failed";
// From a merge check's evidence.md: the checks that failed and the first error-looking lines of each.
function mergeFailures(md) {
  const out = [];
  for (const sec of (md || "").split(/^## /m).slice(1)) {
    const m = sec.match(/^(\S+) failed/);
    if (!m) continue;
    const body = (sec.split("```")[1] || "").split("\n").filter((l) => l.trim());
    const errs = body.filter((l) => /error|fail|cannot|not found|✗/i.test(l));
    out.push({ name: m[1], lines: (errs.length ? errs : body.slice(-6)).slice(0, 6) });
  }
  return out;
}
const parse = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
export default class FoundryBoard extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.project = p.project;
    this.scripts = p.scripts;
    this.repo = p.repo;
    this.dir = `${home()}/.foundry/${p.project}`;
    this.board = null; this.crew = {}; this.msg = null; this.confirmMerge = null; this.merging = {}; this.evidence = ""; this.showEvidence = false; this.tryPick = null; this.targets = [];
    this.page = null; this.view = "board"; this.showDone = false; this.groupByEpic = false; this.tab = "brief"; this.summary = ""; this.spec = ""; this.editing = null;
    this.reload(cx);
    // Redraws after clicks and background actions: handlers set flags, this loop (a live context) applies them.
    this.needReload = false; this.dirty = false;
    cx.spawn(async (cx) => {
      for (let i = 1; ; i++) {
        await cx.sleep(200);
        if (this.page && i % 10 === 0) this.needReload = true; // the page's files (spec, summary) aren't watched
        if (i % 5 === 0 && Object.keys(this.merging).length) this.dirty = true; // a running merge's clock
        if (this.copied && Date.now() - this.copied.at > 1500) { this.copied = null; this.dirty = true; }
        if (this.needReload) { this.needReload = false; await this.reload(cx); }
        else if (this.dirty) { this.dirty = false; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => { for (;;) { await watchFolder(this.dir); await this.reload(cx); } });
  }

  async reload(cx) {
    // A failed read (e.g. Herdr refuses text files over 1 MiB) is shown, not thrown: a throw ends the reload loops.
    let text = null; this.loadError = null;
    try { text = await readTextFile(`${this.dir}/board.json`); } catch (e) { this.loadError = String(e?.message ?? e); }
    this.board = parse(text, null);
    epicIndex = this.board ? epicColors(this.board) : {};
    this.crew = parse(await readTextFile(`${this.dir}/crew.json`), {});
    this.app = parse(await readTextFile(`${this.dir}/app.json`), null);
    const toml = (await readTextFile(`${this.repo}/.foundry.toml`)) ?? "";
    // Autopilot ([autopilot] on = true): approved specs plan, start and build by themselves; Ready ones start too.
    const ap = toml.match(/^\s*\[autopilot\][^\n]*\n((?:(?!\s*\[)[^\n]*\n?)*)/m);
    this.autopilot = Boolean(ap && /^\s*on\s*=\s*true\b/m.test(ap[1]));
    this.autoStart = !/^\s*auto_start\s*=\s*false/m.test(toml) || this.autopilot;
    // Try main and Deploy show only when the project configures [app] / [deploy].
    this.hasApp = /^\s*\[app[\].]/m.test(toml) || /^\s*run_app\s*=/m.test(toml);
    this.hasDeploy = /^\s*\[deploy[\].]/m.test(toml);
    this.deploying = parse(await readTextFile(`${this.dir}/deploy.json`), null);
    const merging = {};
    for (const f of Object.values(this.board?.features ?? {}).filter((x) => x.state === "review")) {
      const m = parse(await readTextFile(`${this.dir}/merge-${f.slug}.json`), null);
      if (m?.steps) merging[f.slug] = m;
    }
    this.merging = merging;
    if (this.page) {
      this.summary = (await readTextFile(`${this.dir}/features/${this.page}/runs/summary.md`)) ?? "";
      this.spec = (await readTextFile(`${this.dir}/features/${this.page}/spec.md`)) ?? "";
      this.evidence = (await readTextFile(`${this.dir}/features/${this.page}/runs/merge-verify/evidence.md`)) ?? "";
      // Finished features keep their tasks in archive.json (see scripts/lib/store.mjs).
      const f = this.board?.features?.[this.page];
      if (f && ["done", "dropped"].includes(f.state) && !Object.keys(f.tasks || {}).length) f.tasks = parse(await readTextFile(`${this.dir}/features/${this.page}/archive.json`), {}).tasks ?? {};
    }
    cx.notify();
  }

  // Runs a script in the background; the redraw loop shows its last line when it's done.
  async act(label, cmd, args) {
    this.msg = `${label}…`; this.dirty = true;
    const r = await exec(cmd, args, { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }));
    const out = (r.stdout || "").trim().split("\n").at(-1);
    this.msg = r.code === 0 ? (out || `${label} ✓`) : `${label}: ${(r.stdout || r.stderr || "").trim().split("\n").at(-1).slice(0, 160)}`;
    this.needReload = true;
  }

  // Try: with several ways to run the app ([app.targets.*]) it asks which one first, in a menu over the page.
  async tryApp(f) {
    const r = await exec(`${this.scripts}/try`, ["--targets"], { cwd: this.repo }).catch(() => ({ code: 1 }));
    const targets = r.code === 0 ? parse((r.stdout || "").trim(), []) : [];
    if (targets.length > 1) { this.targets = targets; this.tryPick = f.slug; this.msg = null; this.dirty = true; return; }
    this.act("Try", `${this.scripts}/try`, [f.slug, "--replace"]);
  }

  tryMenu(f, t) {
    const running = (x) => this.app?.slug === f.slug && this.app?.target === x.name;
    const label = this.app?.slug === f.slug ? `App running${this.app.label && this.app.target ? ` · ${this.app.label}` : ""}` : f.slug === "main" ? "Try main" : "Try";
    return Popover.new(`try-${f.slug}`).anchor("top_right").open(this.tryPick === f.slug)
      .on_open_change((open, cx) => { if (open) this.tryApp(f); else this.tryPick = null; cx.notify(); })
      .trigger(this.btnLook(t, "try", label))
      .content(v_flex().mt(4).p(4).gap(1).min_w(200).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .child(div().px(8).pt(4).pb(2).text_size(11.5).text_color(t.muted).child("Try on"))
        .children(this.targets.map((x) => div().id(`try-${x.name}`).px(8).py(6).rounded(6).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().hover((h) => h.bg(t.hover)).child(running(x) ? `${x.label} · running` : x.label)
          .on_click((_e, ecx) => { this.tryPick = null; this.act("Try", `${this.scripts}/try`, [f.slug, x.name, "--replace"]); ecx.notify(); }))));
  }

  // Hold: a menu of reasons; the reason goes on the card. Resume clears it (and the dispatcher picks it up again).
  setHold(f, why) {
    this.holdPick = false;
    this.act(why ? "Hold" : "Resume", `${this.scripts}/board`, ["feature", "set", f.slug, `on_hold=${why}`, "--project", this.project]);
  }

  holdMenu(f, t) {
    return Popover.new(`hold-${f.slug}`).anchor("top_right").open(Boolean(this.holdPick))
      .on_open_change((open, cx) => { this.holdPick = open; cx.notify(); })
      .trigger(this.btnLook(t, "hold", "Hold"))
      .content(v_flex().mt(4).p(4).gap(1).min_w(200).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .child(div().px(8).pt(4).pb(2).text_size(11.5).text_color(t.muted).child("Put on hold: why?"))
        .children(HOLD_REASONS.map((why) => div().id(`hold-${why}`).px(8).py(6).rounded(6).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().hover((h) => h.bg(t.hover)).child(why)
          .on_click((_e, ecx) => { this.setHold(f, why); ecx.notify(); }))));
  }

  // Priority: high / normal / low; the dispatcher picks higher first (and a feature's predecessors with it).
  priorityMenu(f, t) {
    const own = f.priority || "normal";
    return Popover.new(`prio-${f.slug}`).anchor("top_right").open(Boolean(this.prioPick))
      .on_open_change((open, cx) => { this.prioPick = open; cx.notify(); })
      .trigger(this.btnLook(t, "prio", `Priority: ${own}`))
      .content(v_flex().mt(4).p(4).gap(1).min_w(160).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .child(div().px(8).pt(4).pb(2).text_size(11.5).text_color(t.muted).child("Picked first: high"))
        .children(PRIORITY.map(([p, label]) => div().id(`prio-${p}`).px(8).py(6).rounded(6).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().hover((h) => h.bg(t.hover)).child(p === own ? `${label} ✓` : label)
          .on_click((_e, ecx) => {
            this.prioPick = false;
            this.act("Priority", `${this.scripts}/board`, ["feature", "set", f.slug, `priority=${p}`, "--project", this.project]);
            ecx.notify();
          }))));
  }

  // Deploy: a menu of the base branch's commits not deployed yet (per target); click one to deploy it. Targets that
  // ask to confirm (the default) take a second click.
  async openDeploy() {
    const r = await exec(`${this.scripts}/deploy`, ["--list"], { cwd: this.repo }).catch(() => ({ code: 1 }));
    this.deployList = r.code === 0 ? parse((r.stdout || "").trim(), []) : [];
    if (!this.deployList.some((x) => x.name === this.deployTarget)) this.deployTarget = this.deployList[0]?.name ?? null;
    if (r.code !== 0) this.msg = `Deploy: ${(r.stderr || r.stdout || "").trim().split("\n").at(-1)}`;
    this.dirty = true;
  }

  deployMenu(t) {
    const list = this.deployList ?? [];
    const cur = list.find((x) => x.name === this.deployTarget) ?? list[0];
    const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
    const label = this.deploying ? `Deploying ${this.deploying.label}…` : "Deploy";
    const row = (c, note) => {
      const key = `${cur.name}:${c.sha}`, armed = this.confirmDeploy === key;
      return h_flex().id(`dep-${c.sha}`).gap(8).px(8).py(6).rounded(6).items_center().cursor_pointer().hover((h) => h.bg(t.hover))
        .on_click((_e, ecx) => {
          if (cur.confirm && !armed) { this.confirmDeploy = key; ecx.notify(); return; }
          this.confirmDeploy = null; this.deployPick = false;
          this.act("Deploy", `${this.scripts}/deploy`, [...(cur.name ? [cur.name] : []), "--sha", c.sha, "--yes"]); ecx.notify();
        })
        .child(div().flex_none().text_size(11.5).font_family(settings().font_family).text_color(t.dim).child(c.short ?? c.sha.slice(0, 7)))
        .child(div().flex_1().min_w(0).text_size(12.5).truncate().text_color(armed ? t.blocked : t.foreground)
          .child(armed ? `Click again: deploy ${c.sha.slice(0, 7)} to ${cur.label}` : c.subject ?? note))
        .when(Boolean(note) && !armed, (e) => e.child(div().flex_none().text_size(11).text_color(t.idle).child(note)));
    };
    return Popover.new("deploy").anchor("top_right").open(Boolean(this.deployPick))
      .on_open_change((open, cx) => { this.deployPick = open; this.confirmDeploy = null; if (open) this.openDeploy(); cx.notify(); })
      .trigger(this.btnLook(t, "deploy", label))
      .content(v_flex().mt(4).p(6).gap(2).w(440).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .when(list.length > 1, (e) => e.child(h_flex().gap(4).pb(4).children(list.map((x) => div().id(`dept-${x.name}`).px(10).py(4).rounded(6)
          .text_size(12).cursor_pointer().bg(x.name === cur?.name ? t.selected ?? t.hover : t.chrome).text_color(x.name === cur?.name ? t.foreground : t.muted)
          .on_click((_e, ecx) => { this.deployTarget = x.name; this.confirmDeploy = null; ecx.notify(); }).child(x.label)))))
        .when(!cur, (e) => e.child(div().px(8).py(6).text_size(12.5).text_color(t.muted).child("loading…")))
        .when(Boolean(cur), (e) => e
          .child(div().px(8).pt(2).text_size(11.5).text_color(t.muted).child(cur.live ? `Live: ${cur.live.sha.slice(0, 7)} · ${ago(cur.live.at)}` : "Never deployed"))
          .when(Boolean(cur.last && !cur.last.ok), (e2) => e2.child(div().px(8).text_size(11.5).text_color(t.blocked)
            .child(`Last try failed: ${cur.last.sha.slice(0, 7)} · ${ago(cur.last.at)}${cur.last.error ? ` · ${cur.last.error}` : ""}`)))
          .child(div().px(8).pt(6).pb(2).text_size(11.5).font_semibold().text_color(t.muted)
            .child(!cur.live ? "LATEST COMMITS" : cur.commits.length ? "NOT DEPLOYED YET" : "UP TO DATE"))
          .child(v_flex().id("deploy-commits").max_h(340).overflow_y_scroll().gap(1)
            .children(cur.commits.map((c) => row(c, c.feature ? "feature" : null)))
            .when(Boolean(cur.live), (e2) => e2.child(row({ sha: cur.live.sha, subject: "Redeploy what is live" }, "live"))))));
  }

  // A feature's slug: a click copies it (and doesn't open the card underneath).
  slugEl(t, f, where) {
    const copied = this.copied?.slug === f.slug;
    return div().id(`copy-${where}-${f.slug}`).min_w(0).truncate().cursor_pointer().text_color(copied ? t.idle : t.dim).hover((h) => h.text_color(t.foreground))
      .on_click((_e, ecx) => { ecx.stop_propagation(); ecx.write_to_clipboard(f.slug); this.copied = { slug: f.slug, at: Date.now() }; ecx.notify(); })
      .child(copied ? "✓ copied" : f.slug);
  }

  // Another feature, by slug: a click opens its page.
  featureLink(t, slug, label = slug) {
    const o = this.board.features[slug];
    return div().id(`link-${slug}`).when(Boolean(o), (e) => e.cursor_pointer().underline().hover((h) => h.text_color(t.foreground))
      .on_click((_e, ecx) => { ecx.stop_propagation(); this.openPage(ecx, o); })).child(label);
  }

  links(t, slugs, label) {
    return slugs.flatMap((x, i) => [...(i ? [div().child(",")] : []), this.featureLink(t, x, label ? label(x) : x)]);
  }

  openPage(ecx, f) {
    this.stopEditing();
    this.showEvidence = false; this.page = f.slug; this.tab = ["review", "done"].includes(f.state) ? "overview" : ["queued", "building", "needs-you"].includes(f.state) ? "tasks" : "brief"; this.summary = ""; this.spec = ""; this.msg = null; this.confirmMerge = null; this.confirmStart = null; this.confirmDelete = null; this.tryPick = null; this.holdPick = false; this.prioPick = false; this.taskSel = null;
    this.needReload = true; ecx.notify();
  }

  // ---------- board ----------
  // A ticket: epic stripe on the left; "⛓ after …" while it can't start yet (dimmed when nothing lets it start).
  card(f, t) {
    const tasks = Object.values(f.tasks || {});
    const done = tasks.filter((x) => x.state === "done").length;
    const merging = this.merging[f.slug];
    const inReview = f.state === "review", alert = f.state === "needs-you" || (inReview && Boolean(f.attention) && !merging); // attention in review: the merge check failed
    const out = this.board.failover?.out || {}, vendor = f.builder && this.crew[f.builder]?.vendor; // [vendors] failover
    const sub = [f.lane, f.phase, f.builder, vendor && Object.keys(out).length && !out[vendor] ? `on ${VENDOR[vendor]}` : null].filter(Boolean).join(" · ");
    const bl = PRE.includes(f.state) ? blockers(this.board, f) : { hard: [], soft: null };
    const chain = bl.hard.length ? `⛓ after ${bl.hard.join(", ")}` : bl.soft ? `⛓ after ${bl.soft} (in review: can build on it)` : null;
    const held = f.state === "ready" && f.held && !f.held.startsWith("after ") && !f.on_hold ? f.held : null; // other reasons (shared files)
    const pr = rank(this.board, f, {}); // effective priority (inherited from what comes after it)
    const status = stateLine(f, t, !chain);
    return h_flex().id(`card-${f.slug}`).flex_none().w_full().min_w(0).items_stretch().rounded(6).bg(t.raised).overflow_hidden()
      .border_1().border_color(f.on_hold ? holdColor(t) : alert ? t.blocked : inReview ? t.idle : t.border).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(Boolean(f.on_hold), (el) => el.border_dashed().opacity(0.7))
      .on_click((_e, ecx) => this.openPage(ecx, f))
      .when(Boolean(f.epic), (el) => el.child(div().w(4).flex_none().bg(epicColor(t, f.epic))))
      .child(v_flex().flex_1().min_w(0).gap(3).px(8).py(7)
        .child(div().text_size(12.5).text_color(bl.hard.length || f.on_hold ? t.muted : t.foreground).font_semibold().child(`${alert ? "⚠ " : ""}${f.title}`))
        .when(Boolean(f.on_hold), (el) => el.child(div().text_size(11.5).font_semibold().text_color(holdColor(t)).truncate().child(`⏸ On hold · ${f.on_hold}`)))
        .child(h_flex().gap(6).min_w(0)
          .when(PRE.includes(f.state) && pr !== 1, (el) => el.child(div().flex_none().text_size(11.5).font_semibold().text_color(pr === 0 ? t.blocked : t.dim).child(PRIORITY[pr][1])))
          .when(Boolean(f.epic) && !this.groupByEpic, (el) => el.child(div().flex_none().text_size(11.5).text_color(epicColor(t, f.epic)).child(f.epic)))
          .child(h_flex().flex_1().min_w(0).gap(6).text_size(11.5)
            .child(this.slugEl(t, f, "card"))
            .when(Boolean(sub), (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(sub)))))
        .when(inReview && Boolean(merging), (el) => el.child(div().text_size(11.5).text_color(t.working).truncate().child(`⟳ merging · ${merging ? mergeLine(merging) : ""}`)))
        .when(inReview && !merging, (el) => el.child(div().text_size(11.5).text_color(alert ? t.blocked : t.idle).child(alert ? "merge check failed: open it →" : "ready for your review →")))
        .when(Boolean(status), (el) => el.child(div().text_size(11.5).text_color(status?.[1]).child(status?.[0])))
        .when(Boolean(chain), (el) => el.child(div().text_size(11.5).text_color(bl.hard.length ? t.dim : t.idle).child(chain)))
        .when(Boolean(held), (el) => el.child(div().text_size(11.5).text_color(t.blocked).truncate().child(`⏸ ${held}`)))
        .when(tasks.length > 0, (el) => el.child(h_flex().gap(6).items_center()
          .child(h_flex().flex_1().h(4).rounded(2).bg(t.border)
            .child(div().h(4).rounded(2).bg(done === tasks.length ? t.idle : t.working).w(`${Math.max(3, Math.round((done / tasks.length) * 100))}%`)))
          .child(div().text_size(10.5).text_color(t.dim).child(`${done}/${tasks.length}`)))));
  }

  // A column's features in order. Not started yet: first things first (priority, dependency depth, then oldest); Queued in the
  // order the dispatcher takes them (priority, then queued first). In progress and Done: newest on top, Done by when it last moved (its merge).
  columnList(title, states, features) {
    const list = features.filter((f) => states.includes(f.state));
    const hold = (a, b) => Boolean(a.on_hold) - Boolean(b.on_hold); // on hold: at the bottom of its column
    const prio = {}, byPrio = (a, b) => rank(this.board, a, prio) - rank(this.board, b, prio);
    if (title === "Queued") return list.sort((a, b) => hold(a, b) || byPrio(a, b) || (a.queued_at || "").localeCompare(b.queued_at || ""));
    if (states.every((s) => PRE.includes(s))) {
      const memo = {};
      return list.sort((a, b) => hold(a, b) || byPrio(a, b) || depth(this.board, a, memo) - depth(this.board, b, memo) || (a.created || "").localeCompare(b.created || ""));
    }
    const when = (f) => (title === "Done" ? f.notes?.at(-1)?.at : null) || f.created || "";
    return list.sort((a, b) => when(b).localeCompare(when(a)));
  }

  shownColumns() {
    const fs = Object.values(this.board.features);
    return COLUMNS.filter(([, states, dynamic]) => !dynamic || fs.some((f) => states.includes(f.state)));
  }

  // Emptiness is per board (not per swimlane), so the lanes' columns line up.
  colWidth(el, states) {
    const empty = !Object.values(this.board.features).some((f) => states.includes(f.state));
    return el.flex_1().min_w(empty ? EMPTY_COL_W : CARD_COL_W);
  }

  boardView(t) {
    const all = Object.values(this.board.features);
    const columns = this.shownColumns().map(([title, states]) => {
      const list = this.columnList(title, states, all);
      return this.colWidth(v_flex(), states).h_full().gap(6).p(6).rounded(8).bg(t.chrome).id(`col-${title}`).overflow_y_scroll()
        .child(h_flex().gap(6).pb(2).min_w(0).child(div().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.muted).child(title.toUpperCase()))
          .child(div().text_size(11.5).text_color(t.dim).child(String(list.length))))
        .children(list.map((f) => this.card(f, t)));
    });
    // Columns share the panel's width and may get narrow (cards wrap), so the whole board fits in a small pane.
    return h_flex().flex_1().min_h(0).h_full().items_start().gap(4).p(6).children(columns);
  }

  // Grouped by epic: one swimlane per epic (by name; finished ones last), then features without one, across the columns.
  lanesView(t) {
    const all = Object.values(this.board.features).filter((f) => f.state !== "dropped");
    const open = (fs) => fs.some((f) => f.state !== "done");
    const names = [...new Set(all.filter((f) => f.epic).map((f) => f.epic))].sort();
    const lanes = [...names.map((n) => [n, all.filter((f) => f.epic === n)]), [null, all.filter((f) => !f.epic)]]
      .filter(([, fs]) => fs.length).sort(([, a], [, b]) => open(b) - open(a));
    const head = h_flex().gap(4).px(6).children(this.shownColumns().map(([title, states]) =>
      this.colWidth(div(), states).truncate().px(6).text_size(11.5).font_semibold().text_color(t.muted).child(title.toUpperCase())));
    const lane = ([name, fs]) => v_flex().gap(4).px(6)
      .child(h_flex().gap(8).items_center().px(4).pt(6)
        .child(div().w(10).h(10).rounded(5).bg(name ? epicColor(t, name) : t.dim))
        .child(div().text_size(13).font_semibold().text_color(name ? t.foreground : t.muted).child(name ?? "No epic"))
        .child(div().text_size(11.5).text_color(t.dim).child(`${fs.filter((f) => f.state === "done").length}/${fs.length} done`)))
      .child(h_flex().items_start().gap(4).children(this.shownColumns().map(([title, states]) =>
        this.colWidth(v_flex(), states).min_h(40).gap(6).p(6).rounded(8).bg(t.chrome)
          .children(this.columnList(title, states, fs).map((f) => this.card(f, t))))));
    return v_flex().id("lanes").flex_1().min_h(0).overflow_y_scroll().gap(10).pt(10).pb(16).child(head).children(lanes.map(lane));
  }

  // ---------- dependency graph ----------
  graphNode(f, t, p) {
    const bl = PRE.includes(f.state) ? blockers(this.board, f) : { hard: [], soft: null };
    const color = { done: t.idle, review: t.idle, building: t.working, queued: t.working, "needs-you": t.blocked }[f.state]
      ?? (bl.hard.length ? t.dim : t.foreground);
    return h_flex().id(`node-${f.slug}`).absolute().left(p.x).top(p.y).w(NODE_W).h(NODE_H).items_stretch().rounded(6).overflow_hidden()
      .bg(t.raised).border_1().border_color(f.on_hold ? holdColor(t) : f.state === "needs-you" ? t.blocked : f.state === "review" ? t.idle : t.border)
      .when(Boolean(f.on_hold), (el) => el.border_dashed().opacity(0.7))
      .cursor_pointer().hover((h) => h.bg(t.hover)).on_click((_e, ecx) => this.openPage(ecx, f))
      .when(Boolean(f.epic), (el) => el.child(div().w(4).flex_none().bg(epicColor(t, f.epic))))
      .child(v_flex().flex_1().min_w(0).px(10).py(8).gap(3)
        .child(div().text_size(12.5).font_semibold().truncate().text_color(bl.hard.length || f.state === "done" ? t.muted : t.foreground).child(f.title))
        .child(h_flex().gap(6).min_w(0)
          .child(div().flex_none().text_size(11).text_color(f.on_hold ? holdColor(t) : color)
            .child(f.on_hold ? "⏸ on hold" : f.state === "review" ? "in review" : bl.hard.length ? `${f.state} · waits` : bl.soft ? `${f.state} · can stack` : f.state))
          .when(Boolean(f.epic), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(epicColor(t, f.epic)).child(f.epic)))));
  }

  // Arrows from each feature to the ones that come after it (direct predecessors only): solid while it still blocks
  // them, dashed once merged. A curve between columns; straight across a lane slot it passes.
  graphEdges(g, t) {
    const open = PathBuilder.stroke(1.5), met = PathBuilder.stroke(1.2).dash_array([4, 4]), heads = PathBuilder.fill();
    const any = [false, false], headed = new Set(); // one head per target: overlapping triangles cancel out when filled
    for (const e of g.edges) {
      const b = e.met ? met : open, p = e.pts;
      b.move_to(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) {
        const [x1, y1] = p[i - 1], [x2, y2] = p[i];
        if (i % 2 === 0) b.line_to(x2, y2); // across a lane slot
        else { const mid = (x1 + x2) / 2; b.cubic_bezier_to(x2, y2, mid, y1, mid, y2); }
      }
      any[e.met ? 1 : 0] = true;
      const [hx, hy] = e.head;
      if (!headed.has(e.to)) heads.add_polygon([[hx, hy], [hx - 7, hy - 4.5], [hx - 7, hy + 4.5]], true);
      headed.add(e.to);
    }
    const layer = (b, color) => globalThis.window.paint_path(b.build(), color).absolute().top(0).left(0).size_full();
    return [any[0] && layer(open, t.muted), any[1] && layer(met, t.dim), g.edges.length && layer(heads, t.muted)].filter(Boolean);
  }

  graphView(t) {
    const g = graphLayout(this.board, this.showDone);
    if (!g.nodes.length) return v_flex().flex_1().p(24)
      .child(div().text_size(13.5).text_color(t.muted).child(`No ${this.showDone ? "" : "open "}features yet.`));
    return v_flex().flex_1().min_h(0)
      // overflow_scrollbar() loses one axis (the graph's height or width never counts), so a plain scroll area + bar.
      .child(div().flex_1().min_h(0).relative()
        .child(div().id("graph").size_full().overflow_scroll()
          .child(div().relative().w(g.w).h(g.h)
            .children(g.bands.slice(1).map((band, i) => div().id(`band-${i}`).absolute().left(PAD).top(band.y - BAND_GAP / 2).w(g.w - PAD * 2).h(1).bg(t.border)))
            .children(g.bands.map((band, i) => h_flex().id(`band-label-${i}`).absolute().left(PAD).top(band.y).gap(8).items_center()
              .child(div().w(10).h(10).rounded(5).bg(band.epic ? epicColor(t, band.epic) : t.dim))
              .child(div().text_size(13).font_semibold().text_color(band.epic ? t.foreground : t.muted).child(band.epic ?? "No epic"))
              .child(div().text_size(11.5).text_color(t.dim).child(`${band.done}/${band.total} done`))))
            .children(this.graphEdges(g, t))
            .children(g.nodes.map((f) => this.graphNode(f, t, g.pos[f.slug])))))
        .child(Scrollbar.new("graph").absolute().inset_0()));
  }

  // ---------- feature page ----------
  btnLook(t, id, label, primary = false) {
    return div().id(id).px(12).py(5).rounded(6).bg(primary ? t.solid ?? t.accent : t.raised).border_1().border_color(t.border)
      .text_size(12.5).text_color(primary ? t.solid_foreground ?? t.foreground : t.foreground).cursor_pointer()
      .hover((x) => x.bg(t.hover)).child(label);
  }

  btn(t, id, label, fn, primary = false) {
    return this.btnLook(t, id, label, primary).on_click(fn);
  }

  header(f, t) {
    const s = this.scripts;
    const bl = PRE.includes(f.state) ? blockers(this.board, f) : { hard: [], soft: null };
    const mark = (st) => (st === "done" ? "✓" : st ?? "unknown");
    const after = f.after || [];
    const unblocks = Object.values(this.board.features).filter((o) => (o.after || []).includes(f.slug) && !["done", "dropped"].includes(o.state)).map((o) => o.slug);
    const agent = f.builder && this.crew[f.builder]?.terminal;
    const tab = (id, label) => div().id(`tab-${id}`).px(12).py(6).text_size(13)
      .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (e) => e.border_b(2).border_color(t.accent ?? t.idle))
      .cursor_pointer().on_click((_e, ecx) => { this.tab = id; ecx.notify(); }).child(label);
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().px(14).pt(10).gap(10).items_center().flex_wrap()
        .child(this.btn(t, "back", "← Board", (_e, ecx) => { this.stopEditing(); this.page = null; this.msg = null; ecx.notify(); }))
        .child(div().text_size(17).font_semibold().text_color(t.foreground).truncate().child(f.title))
        .child(div().px(8).py(2).rounded(10).text_size(11.5).bg(f.state === "review" ? t.idle : f.state === "needs-you" ? t.blocked : t.raised)
          .text_color(f.state === "review" || f.state === "needs-you" ? t.background ?? "#000000" : t.muted).child(f.state === "review" ? "ready for review" : f.state))
        .when(Boolean(f.on_hold), (e) => e.child(div().px(8).py(2).rounded(10).text_size(11.5).bg(holdColor(t)).text_color(t.background ?? "#000000").child("⏸ on hold")))
        .child(div().flex_1())
        .when(f.state === "idea", (e) => e.child(this.btn(t, "spec", "Spec in lead", () => this.act("Spec", `${s}/crew`, ["lead", `/fy:spec ${f.slug}`]), true)))
        .when(f.state === "specifying", (e) => e.child(this.btn(t, "unspec", "Back to ideas", () =>
          this.act("Back to ideas", `${s}/board`, ["feature", "set", f.slug, "state=idea", "--project", this.project]))))
        .when(f.state === "specced", (e) => e.child(this.btn(t, "plan", "Plan in lead", () => this.act("Plan", `${s}/crew`, ["lead", `/fy:plan ${f.slug}`]), true)))
        .when(f.state === "needs-you", (e) => e.child(this.btn(t, "decide", "Unblock in lead", () => this.act("Unblock", `${s}/crew`, ["lead", `/fy:decide ${f.slug}`]), true)))
        .when(["specced", "planning", "planned"].includes(f.state) && Object.keys(f.tasks || {}).length > 0, (e) =>
          e.child(this.btn(t, "ready", "Approve plan", () => this.markReady(f), true)))
        .when(f.state === "ready" && !f.on_hold && !bl.hard.length && (!this.autoStart || Boolean(f.held) || Boolean(bl.soft)), (e) => e.child(this.btn(t, "start",
          bl.soft ? `Start on top of ${bl.soft}` : f.held || this.confirmStart === f.slug ? "Start anyway" : "Start", () => this.start(f, Boolean(bl.soft)), true)))
        .when(Boolean(f.on_hold), (e) => e.child(this.btn(t, "resume", "Resume", () => this.setHold(f, ""), true)))
        .when(!f.on_hold && HOLDABLE.includes(f.state), (e) => e.child(this.holdMenu(f, t)))
        .when(PRE.includes(f.state), (e) => e.child(this.priorityMenu(f, t)))
        .when(!["done", "dropped"].includes(f.state) && !this.editing, (e) => e.child(this.btn(t, "edit", "Edit", () => this.startEditing(f))))
        .when(DELETABLE.includes(f.state) && !f.worktree && !this.editing, (e) => e.child(this.btn(t, "delete",
          this.confirmDelete === f.slug ? "Confirm: delete" : "Delete", (_e, ecx) => this.remove(ecx, f))))
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "review", "Review", () => this.act("Review", `${s}/review`, [f.slug]), f.state === "review")))
        .when(f.state === "review" && Boolean(this.merging[f.slug]), (e) => e
          .child(div().px(12).py(5).rounded(6).border_1().border_color(t.border).text_size(12.5).text_color(t.working).child(`⟳ Merging · ${this.merging[f.slug] ? mergeLine(this.merging[f.slug]) : ""}`))
          .when(Boolean(this.merging[f.slug]?.terminal), (e2) => e2.child(this.btn(t, "merge-log", "Log", () => run("agent.focus", { terminal: this.merging[f.slug].terminal })))))
        .when(f.state === "review" && !this.merging[f.slug], (e) => e.child(this.btn(t, "merge", this.confirmMerge === f.slug ? "Confirm: merge" : "Merge", (_e, ecx) => {
          if (this.confirmMerge !== f.slug) { this.confirmMerge = f.slug; this.msg = "click Merge again to confirm"; ecx.notify(); return; }
          this.confirmMerge = null; this.merge(f); ecx.notify();
        })))
        .when(!["done", "dropped"].includes(f.state), (e) => {
          const next = { yes: "no", no: "", "": "yes" }[f.auto_merge ?? ""];
          const label = f.auto_merge === "yes" ? "Auto-merge: on" : f.auto_merge === "no" ? "Auto-merge: off" : "Auto-merge: policy";
          return e.child(this.btn(t, "automerge", label, () => this.act("Auto-merge", `${s}/board`, ["feature", "set", f.slug, `auto_merge=${next}`, "--project", this.project])));
        })
        .when(Boolean(f.worktree), (e) => e.child(this.tryMenu(f, t)))
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "editor", "Editor", () => this.act("Editor", `${s}/review`, [f.slug, "--editor"]))))
        .when(Boolean(agent), (e) => e.child(this.btn(t, "focus", "Builder", () => run("agent.focus", { terminal: agent })))))
      .child(h_flex().px(14).pt(4).gap(8).flex_wrap().text_size(12).text_color(t.muted)
        .child(this.slugEl(t, f, "page"))
        .child(`${f.lane}${f.branch ? ` · ${f.branch}` : ""}`)
        .when(Boolean(f.on_hold), (e) => e.child(div().text_color(holdColor(t)).child(`⏸ on hold: ${f.on_hold}`)))
        .when(Boolean(f.attention), (e) => e.child(div().text_color(t.blocked).child(`⚠ ${f.attention}`)))
        .when(Boolean(f.epic), (e) => e.child(div().text_color(epicColor(t, f.epic)).child(`● ${f.epic}`)))
        .when(after.length > 0, (e) => e.child(h_flex().gap(4).flex_wrap().text_color(bl.hard.length ? t.blocked : t.muted)
          .child("⛓ after").children(this.links(t, after, (x) => `${x} ${mark(this.board.features[x]?.state)}`))
          .when(bl.hard.length > 0 && PRE.includes(f.state), (e2) => e2.child(": starts once merged"))))
        .when(Boolean(f.stacked_on), (e) => e.child(h_flex().gap(4).child("on top of").child(this.featureLink(t, f.stacked_on))))
        .when(unblocks.length > 0, (e) => e.child(h_flex().gap(4).flex_wrap().child("unblocks").children(this.links(t, unblocks))))
        .when(f.state === "ready" && !f.on_hold && Boolean(f.held) && !f.held.startsWith("after "), (e) => e.child(div().text_color(t.blocked).child(`⏸ ${f.held}`)))
        .when(Boolean(this.msg), (e) => e.child(div().text_color(t.foreground).child(this.msg))))
      .child(h_flex().px(8).pt(6)
        .child(tab("brief", "Brief"))
        .child(tab("tasks", `Tasks${Object.keys(f.tasks || {}).length ? ` · ${Object.values(f.tasks).filter((x) => x.state === "done").length}/${Object.keys(f.tasks).length}` : ""}`))
        .child(tab("overview", "Overview"))
        .child(tab("activity", "Activity")));
  }

  // Merge runs in its own "merge · <slug>" tab (installs and runs every check, often minutes); the card follows its steps.
  merge(f) { this.showEvidence = false; this.act("Merge", `${this.scripts}/merge`, [f.slug, "--tab"]); }

  // The merge check failed: what failed, then Send to builder (fix round, back through review), Retry, Details.
  mergeFailedPanel(f, t) {
    const fails = mergeFailures(this.evidence);
    const file = `${this.dir}/features/${f.slug}/runs/merge-verify/evidence.md`;
    return v_flex().gap(8).p(12).rounded(8).border_1().border_color(t.blocked)
      .child(div().text_size(13.5).font_semibold().text_color(t.blocked).child("⚠ The merge check failed: nothing was merged"))
      .child(div().text_size(12.5).text_color(t.muted).child("The checks failed on this feature merged into the base branch. Code broken by the merge → Send to builder (it merges the base in, fixes it, and the feature comes back through review). A setup or flaky failure → Retry."))
      .children(fails.map((x) => v_flex().gap(2)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`✗ ${x.name}`))
        .children(x.lines.map((l) => div().text_size(11.5).font_family(settings().font_family).text_color(t.muted).truncate().child(l)))))
      .child(h_flex().gap(8).pt(4)
        .child(this.btn(t, "mergefix", "Send to builder", () => this.act("Send to builder", `${this.scripts}/board`, ["report", `mergefix ${f.slug} ${file}`, "--from", "human"]), true))
        .child(this.btn(t, "merge-retry", "Retry", () => this.merge(f)))
        .child(this.btn(t, "merge-details", this.showEvidence ? "Hide details" : "Details", (_e, ecx) => { this.showEvidence = !this.showEvidence; ecx.notify(); })))
      .when(this.showEvidence, (e) => e.child(TextView.markdown(`evidence-${f.slug}`, this.evidence || "_No evidence file._").w_full().text_size(12.5).text_color(t.foreground)));
  }

  overviewTab(f, t) {
    return div().flex_1().min_h(0).relative().child(v_flex().id("overview").absolute().inset_0().overflow_y_scroll().p(18).gap(14)
      .when(f.state === "review" && Boolean(this.merging[f.slug]), (e) => e.child(div().text_size(13).text_color(t.working)
        .child(`⟳ Merging: checks run on ${f.slug} merged into the base branch first · ${mergeLine(this.merging[f.slug])}. Log shows the output.`)))
      .when(f.state === "review" && !this.merging[f.slug] && Boolean(f.attention?.startsWith(MERGE_FAILED)), (e) => e.child(this.mergeFailedPanel(f, t)))
      .when(f.state === "review" && !this.merging[f.slug] && !f.attention?.startsWith(MERGE_FAILED), (e) => e.child(div().text_size(13).text_color(t.idle).child("Ready for your review: Review opens the annotator (comment on lines, Send review → the builder fixes it); Merge when happy.")))
      .child(this.summary
        ? TextView.markdown(`sum-${this.page}`, this.summary).w_full().text_size(13.5).text_color(t.foreground)
        : div().text_size(13.5).text_color(t.muted).child("The summary appears here when the feature is ready for review.")));
  }

  // The spec (or the idea). Edit changes it and the tasks.
  briefMarkdown(f) {
    const idea = f.notes?.find((n) => n.from === "lead")?.text;
    return this.spec.trim() || `# ${f.title}\n\n${idea || "_No spec yet: /fy:spec, or Edit to write one._"}`;
  }

  // One task in detail: where it stands, then its contract (the same as its tasks/<id>.md).
  taskMarkdown(f, id) {
    const x = f.tasks[id], c = x.contract || {};
    const deps = directDeps(c.depends_on || [], (d) => f.tasks[d]?.contract?.depends_on || []);
    const list = (label, xs, code) => xs?.length ? [`**${label}**`, ...xs.map((v) => `- ${code ? `\`${v}\`` : v}`), ""] : [];
    const status = [TASK_STATE[x.state]?.[1] ?? x.state, x.round ? `${x.round} fix round${x.round > 1 ? "s" : ""}` : null,
      x.escalations ? `${x.escalations} escalation${x.escalations > 1 ? "s" : ""}` : null, x.sha ? `commit \`${x.sha}\`` : null,
      deps.length ? `after ${deps.join(", ")}` : null].filter(Boolean).join(" · ");
    return [`## ${id} · ${x.title}`, "", status, "", ...(x.note ? [`> ${x.note}`, ""] : []),
      ...list("Acceptance criteria", c.criteria), ...list("Acceptance commands", c.acceptance, true),
      ...list("Files", c.files, true), ...list("Must be wired into", c.wiring, true), ...list("Tests it may not change", c.frozen, true)].join("\n");
  }

  // Approves the tasks on the Tasks tab (the architect's, or yours from Edit) as the plan; the planning architect is done.
  // With [run] auto_start the dispatcher starts the feature right away.
  async markReady(f) {
    const b = `${this.scripts}/board`;
    await exec(`${this.scripts}/space`, ["stop", `architect-${f.slug}`], { cwd: this.repo }).catch(() => null);
    const r = await exec(b, ["plan", f.slug], { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) { this.msg = `Mark ready: ${(r.stderr || "").trim().split("\n").at(-1)}`; this.dirty = true; return; }
    this.act("Mark ready", b, ["feature", "set", f.slug, "state=ready"]);
  }

  // Delete (second click confirms): stops its researcher/architect, then removes it from the board with its files.
  async remove(ecx, f) {
    if (this.confirmDelete !== f.slug) { this.confirmDelete = f.slug; this.msg = "click Delete again to confirm: the feature and its spec/plan are removed"; ecx.notify(); return; }
    this.confirmDelete = null;
    for (const a of [`researcher-${f.slug}`, `architect-${f.slug}`]) await exec(`${this.scripts}/space`, ["stop", a], { cwd: this.repo }).catch(() => null);
    await this.act("Delete", `${this.scripts}/board`, ["feature", "rm", f.slug, "--project", this.project]);
    if (this.msg === `${f.slug} deleted`) { this.page = null; this.dirty = true; }
  }

  // Start queues the feature; on a file overlap with work in progress it asks for a second click. "Start on top of X"
  // (its predecessor is in review) is that choice already made.
  async start(f, stack = false) {
    const force = stack || this.confirmStart === f.slug || Boolean(f.held);
    this.confirmStart = null;
    await this.act("Start", `${this.scripts}/start`, force ? [f.slug, "--force"] : [f.slug]);
    if (!force && this.msg?.includes("Start again")) this.confirmStart = f.slug;
  }

  // ---------- editing the brief in place ----------
  // spec.md and tasks.md (written by `edit --write`) in two editors; Save writes them (refusing if they changed
  // meanwhile) and `edit --apply` puts the tasks back on the board.
  async startEditing(f) {
    this.msg = "opening…"; this.dirty = true;
    const r = await exec(`${this.scripts}/edit`, [f.slug, "--write"], { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) { this.msg = `Edit: ${(r.stderr || r.stdout || "").trim().split("\n").at(-1)}`; this.dirty = true; return; }
    const paths = JSON.parse(r.stdout.trim().split("\n").at(-1));
    const t = theme(), syntax = { heading: t.ansi4, strong: t.ansi5, code: t.ansi2, list: t.ansi3, link: t.ansi6, quote: t.dim };
    const part = async (label, file) => {
      if (!file) return null;
      const text = (await readTextFile(file)) ?? "";
      return { label, file, text, state: EditorState.new({ language: "markdown", value: text, soft_wrap: true, line_numbers: false, folding: false, syntax }) };
    };
    this.tab = "brief";
    this.editing = { slug: f.slug, parts: [await part("Spec", paths.spec), await part("Tasks", paths.tasks)].filter(Boolean) };
    this.editing.parts[0]?.state.focus();
    this.msg = null; this.dirty = true;
  }

  stopEditing() {
    for (const p of this.editing?.parts ?? []) p.state.release();
    this.editing = null;
  }

  async saveEditing() {
    const ed = this.editing;
    this.msg = "saving…"; this.dirty = true;
    try {
      for (const p of ed.parts) {
        const v = p.state.value();
        if (v !== p.text) { await writeTextFile(p.file, v, p.text); p.text = v; }
      }
    } catch (e) {
      this.msg = `not saved: a file changed meanwhile (${String(e).slice(0, 80)}); Cancel and Edit again`; this.dirty = true; return;
    }
    const r = ed.parts.some((p) => p.label === "Tasks")
      ? await exec(`${this.scripts}/edit`, [ed.slug, "--apply"], { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }))
      : { code: 0, stdout: `${ed.slug}: spec saved` };
    const last = (r.stdout || r.stderr || "").trim().split("\n").at(-1);
    if (r.code !== 0) { this.msg = `not applied: ${last.replace(/^edit: /, "")}`; this.dirty = true; return; }
    if (this.editing === ed) this.stopEditing();
    this.msg = last; this.needReload = true;
  }

  editView(t) {
    const font = settings();
    return v_flex().flex_1().min_h(0).p(14).gap(8)
      .child(h_flex().gap(8).items_center()
        .child(this.btn(t, "save", "Save", () => this.saveEditing(), true))
        .child(this.btn(t, "cancel", "Cancel", (_e, ecx) => { this.stopEditing(); this.msg = null; ecx.notify(); }))
        .child(div().text_size(12).text_color(t.dim).child("tasks: \"## T1: title\", then criteria / files / acceptance / wiring / frozen / depends_on with \"- item\" lines")))
      .children(this.editing.parts.map((p) => v_flex().flex_1().min_h(0).gap(4)
        .child(div().text_size(12).font_semibold().text_color(t.muted).child(p.label.toUpperCase()))
        .child(div().flex_1().min_h(0).rounded(6).border_1().border_color(t.border).overflow_hidden()
          .child(Editor.new(p.state).font_family(font.font_family).text_size(font.font_size).size_full()))));
  }

  briefTab(f, t) {
    if (this.editing?.slug === f.slug) return this.editView(t);
    return div().flex_1().min_h(0).relative().child(v_flex().id("brief").absolute().inset_0().overflow_y_scroll().p(18)
      .child(TextView.markdown(`brief-${this.page}`, this.briefMarkdown(f)).w_full().text_size(13.5).text_color(t.foreground)));
  }

  // A menu of the tasks on the left, the chosen one on the right (default: the first that isn't done).
  tasksTab(f, t) {
    if (this.editing?.slug === f.slug) return this.editView(t);
    const ids = Object.keys(f.tasks || {});
    if (!ids.length) return div().p(18).text_size(13.5).text_color(t.muted)
      .child("No tasks yet: the architect writes them when the feature is planned (/fy:plan), or Edit to write your own.");
    const sel = ids.includes(this.taskSel) ? this.taskSel : ids.find((id) => f.tasks[id].state !== "done") ?? ids[0];
    const item = (id) => {
      const x = f.tasks[id], on = id === sel;
      return h_flex().id(`task-${id}`).gap(8).px(10).py(7).rounded(6).items_center().cursor_pointer()
        .bg(on ? t.selected ?? t.hover : t.chrome).hover((h) => h.bg(t.hover))
        .on_click((_e, ecx) => { this.taskSel = id; ecx.notify(); })
        .child(div().w(14).text_size(12.5).text_color(x.state === "done" ? t.idle : ["escalated", "disputed"].includes(x.state) ? t.blocked : t.working)
          .child(TASK_STATE[x.state]?.[0] ?? "·"))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).font_semibold().text_color(on ? t.foreground : t.muted).child(id))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child(x.title)));
    };
    return h_flex().flex_1().min_h(0).items_start()
      .child(v_flex().id("task-menu").w(230).flex_none().h_full().gap(2).p(8).border_r(1).border_color(t.border).bg(t.chrome).overflow_y_scroll()
        .children(ids.map(item)))
      .child(div().flex_1().min_w(0).h_full().relative().child(v_flex().id("task-detail").absolute().inset_0().overflow_y_scroll().p(18)
        .child(TextView.markdown(`task-${this.page}-${sel}`, this.taskMarkdown(f, sel)).w_full().text_size(13.5).text_color(t.foreground))));
  }

  activityTab(f, t) {
    const line = (text, color) => div().text_size(13).text_color(color ?? t.muted).child(text);
    const h = (text) => div().pt(8).text_size(14).font_semibold().text_color(t.foreground).child(text);
    return div().flex_1().min_h(0).relative().child(v_flex().id("activity").absolute().inset_0().overflow_y_scroll().p(18).gap(6)
      .when((f.effort || []).length > 0, (e) => e.child(h("Effort")).children(f.effort.map((l) => line(l))))
      .child(h("Tasks"))
      .children(Object.entries(f.tasks || {}).map(([id, x]) => line(`${id} ${x.state === "done" ? "✓" : x.state}${x.round ? ` · ${x.round} fix round(s)` : ""} · ${x.title}`, x.state === "done" ? t.muted : t.foreground)))
      .when((f.decisions || []).length > 0, (e) => e.child(h("Decisions made by agents")).children(f.decisions.map((d) => line(`${d.from}: ${d.text}`, t.foreground))))
      .child(h("Timeline"))
      .children((f.notes || []).slice(-40).reverse().map((n) => line(`${n.at.slice(5, 16).replace("T", " ")}  [${n.from}] ${n.text}`))));
  }

  pageView(f, t) {
    const body = this.tab === "activity" ? this.activityTab(f, t) : this.tab === "brief" ? this.briefTab(f, t)
      : this.tab === "tasks" ? this.tasksTab(f, t) : this.overviewTab(f, t);
    return v_flex().size_full().child(this.header(f, t)).child(v_flex().flex_1().min_h(0).child(body));
  }

  // "Needs you": features waiting on you and agents blocked/crashed (board.attention), one line each, above the board.
  // An agent's feature is the slug after its role (builder-<slug>); clicking a line opens that feature.
  needsYou(all) {
    // In review with attention: the merge check failed (same rule as the card's ⚠).
    const items = all.filter((f) => f.state === "needs-you" || (f.state === "review" && f.attention) || (f.state === "building" && f.attention?.startsWith("no progress"))).map((f) => ({ f, text: `${f.title}: ${f.attention || "needs you"}` }));
    // [vendors] failover: who is out of credits (all projects), and where the crew runs meanwhile
    const out = Object.entries(this.board.failover?.out || {});
    const until = (o) => (o.until ? ` until ${new Date(o.until).toTimeString().slice(0, 5)}` : "");
    if (out.length > 1) items.push({ key: "vendors", text: `Claude and Codex are both out of credits: nothing new starts until one is back (${out.map(([v, o]) => `${VENDOR[v]}${until(o) || " ?"}`).join(", ")})` });
    else if (out.length) items.push({ key: "vendors", text: `${VENDOR[out[0][0]]} out of credits${until(out[0][1])} · the crew runs on ${VENDOR[out[0][0] === "claude" ? "codex" : "claude"]}` });
    for (const [agent, status] of Object.entries(this.board.attention || {})) {
      const f = all.find((x) => agent.endsWith(`-${x.slug}`) && /^(builder|reviewer|architect|researcher)-/.test(agent));
      const what = status === "blocked" ? "waiting for you (permission or question)" : status;
      items.push({ f, key: agent, text: `${agent} ${what}` });
    }
    return items;
  }

  needsYouStrip(items, t) {
    return v_flex().flex_none().px(14).py(6).gap(2).border_b(1).border_color(t.border)
      .children(items.map((x, i) => div().id(`needs-${x.key ?? x.f.slug}-${i}`).min_w(0).truncate().text_size(12).text_color(t.blocked)
        .when(Boolean(x.f), (el) => el.cursor_pointer().hover((h) => h.bg(t.hover)).on_click((_e, ecx) => this.openPage(ecx, x.f)))
        .child(`⚠ ${x.text}`)));
  }

  render(cx) {
    const t = theme();
    if (!this.board) return div().p(16).text_color(t.muted).child(this.loadError ? `Can't read ${this.dir}/board.json: ${this.loadError}` : `No board at ${this.dir}. Run /fy:setup.`);
    const f = this.page && this.board.features[this.page];
    if (f) return v_flex().size_full().bg(t.background ?? t.chrome).child(this.pageView(f, t));
    const all = Object.values(this.board.features);
    const needs = this.needsYou(all);
    return v_flex().size_full().bg(t.background ?? t.chrome)
      .child(h_flex().flex_none().px(14).py(9).gap(10).items_center().flex_wrap().border_b(1).border_color(t.border)
        .child(h_flex().rounded(6).border_1().border_color(t.border).overflow_hidden().children([["board", "Board"], ["graph", "Graph"]].map(([id, label]) =>
          div().id(`view-${id}`).px(12).py(5).text_size(12.5).cursor_pointer().bg(this.view === id ? t.selected ?? t.hover : t.raised)
            .text_color(this.view === id ? t.foreground : t.muted).hover((h) => h.bg(t.hover))
            .on_click((_e, ecx) => { this.view = id; ecx.notify(); }).child(label))))
        .when(this.view === "board" && all.some((x) => x.epic), (el) => el.child(this.btn(t, "group", this.groupByEpic ? "Group: epic" : "Group: none",
          (_e, ecx) => { this.groupByEpic = !this.groupByEpic; ecx.notify(); })))
        .when(this.view === "graph", (el) => el.child(this.btn(t, "show-done", this.showDone ? "Done: shown" : "Done: hidden",
          (_e, ecx) => { this.showDone = !this.showDone; ecx.notify(); })))
        .child(div().flex_1())
        .child(this.btn(t, "autopilot", this.autopilot ? "Autopilot: on" : "Autopilot: off",
          () => this.act(this.autopilot ? "Autopilot off" : "Autopilot on", `${this.scripts}/config`, ["set", "autopilot.on", this.autopilot ? "false" : "true"]), this.autopilot))
        .when(this.hasApp, (el) => el.child(this.tryMenu({ slug: "main" }, t)))
        .when(this.hasDeploy, (el) => el.child(this.deployMenu(t))))
      .when(needs.length > 0, (el) => el.child(this.needsYouStrip(needs, t)))
      .child(this.view === "graph" ? this.graphView(t) : this.groupByEpic && all.some((x) => x.epic) ? this.lanesView(t) : this.boardView(t));
  }
}
