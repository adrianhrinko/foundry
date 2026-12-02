// foundry board: kanban of ~/.foundry/<project>/board.json, live; click a ticket for its full page
// (Overview · Activity). Review happens in herdr-annotator (Review button → its tab in the feature's space).
// Opened by /fy:board:
//   herdr-app do tab.new --name board --mod foundry-board --props '{"project":"<p>","scripts":"<plugin>/scripts","repo":"<repo>"}'
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { props, readTextFile, watchFolder, exec, run, theme, home } from "herdr";

const COLUMNS = [
  ["Ideas", ["idea"]],
  ["Specced", ["specced", "planning", "planned"]],
  ["Ready", ["ready"]],
  ["Queued", ["queued"]],
  ["Building", ["building", "needs-you"]],
  ["In review", ["review"]],
  ["Done", ["done"]],
];
const parse = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
export default class FoundryBoard extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.project = p.project;
    this.scripts = p.scripts;
    this.repo = p.repo;
    this.dir = `${home()}/.foundry/${p.project}`;
    this.board = null; this.crew = {}; this.log = []; this.msg = null; this.confirmMerge = null;
    this.page = null; this.tab = "overview"; this.summary = "";
    this.reload(cx);
    // Redraws after clicks and background actions: handlers set flags, this loop (a live context) applies them.
    this.needReload = false; this.dirty = false;
    cx.spawn(async (cx) => {
      for (;;) {
        await cx.sleep(200);
        if (this.needReload) { this.needReload = false; await this.reload(cx); }
        else if (this.dirty) { this.dirty = false; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => { for (;;) { await watchFolder(this.dir); await this.reload(cx); } });
  }

  async reload(cx) {
    this.board = parse(await readTextFile(`${this.dir}/board.json`), null);
    this.crew = parse(await readTextFile(`${this.dir}/crew.json`), {});
    this.app = parse(await readTextFile(`${this.dir}/app.json`), null);
    const log = (await readTextFile(`${this.dir}/dispatch.log`)) ?? "";
    this.log = log.trim().split("\n").slice(-4).map((l) => l.replace(/^\S+ /, ""));
    if (this.page) this.summary = (await readTextFile(`${this.dir}/features/${this.page}/runs/summary.md`)) ?? "";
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

  openPage(ecx, f) {
    this.page = f.slug; this.tab = "overview"; this.summary = ""; this.msg = null; this.confirmMerge = null;
    this.needReload = true; ecx.notify();
  }

  // ---------- board ----------
  card(f, t) {
    const tasks = Object.values(f.tasks || {});
    const done = tasks.filter((x) => x.state === "done").length;
    const alert = f.state === "needs-you", inReview = f.state === "review";
    const sub = [f.lane, f.phase, f.builder].filter(Boolean).join(" · ");
    return v_flex().id(`card-${f.slug}`).w_full().gap(4).p(10).rounded(6).bg(t.raised)
      .border_1().border_color(alert ? t.blocked : inReview ? t.idle : t.border).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, ecx) => this.openPage(ecx, f))
      .child(div().text_size(13).text_color(t.foreground).font_semibold().child(`${alert ? "⚠ " : ""}${f.title}`))
      .child(div().text_size(11.5).text_color(t.muted).truncate().child(sub || f.slug))
      .when(inReview, (el) => el.child(div().text_size(11.5).text_color(t.idle).child("ready for your review →")))
      .when(tasks.length > 0, (el) => el.child(h_flex().gap(6).items_center()
        .child(h_flex().flex_1().h(4).rounded(2).bg(t.border)
          .child(div().h(4).rounded(2).bg(done === tasks.length ? t.idle : t.working).w(Math.max(4, Math.round((done / tasks.length) * 120)))))
        .child(div().text_size(10.5).text_color(t.dim).child(`${done}/${tasks.length}`))));
  }

  boardView(t) {
    const all = Object.values(this.board.features);
    const columns = COLUMNS.map(([title, states]) => {
      let list = all.filter((f) => states.includes(f.state));
      if (title === "Done") list = list.slice(-6);
      return v_flex().flex_1().min_w(160).h_full().gap(8).p(8).rounded(8).bg(t.chrome).id(`col-${title}`).overflow_y_scroll()
        .child(h_flex().gap(6).pb(2).child(div().text_size(11.5).font_semibold().text_color(t.muted).child(title.toUpperCase()))
          .child(div().text_size(11.5).text_color(t.dim).child(String(list.length))))
        .children(list.map((f) => this.card(f, t)));
    });
    return h_flex().flex_1().min_h(0).h_full().items_start().gap(6).p(8).children(columns);
  }

  // ---------- feature page ----------
  btn(t, id, label, fn, primary = false) {
    return div().id(id).px(12).py(5).rounded(6).bg(primary ? t.solid ?? t.accent : t.raised).border_1().border_color(t.border)
      .text_size(12.5).text_color(primary ? t.solid_foreground ?? t.foreground : t.foreground).cursor_pointer()
      .hover((x) => x.bg(t.hover)).on_click(fn).child(label);
  }

  header(f, t) {
    const s = this.scripts;
    const agent = f.builder && this.crew[f.builder]?.terminal;
    const tab = (id, label) => div().id(`tab-${id}`).px(12).py(6).text_size(13)
      .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (e) => e.border_b(2).border_color(t.accent ?? t.idle))
      .cursor_pointer().on_click((_e, ecx) => { this.tab = id; ecx.notify(); }).child(label);
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().px(14).pt(10).gap(10).items_center()
        .child(this.btn(t, "back", "← Board", (_e, ecx) => { this.page = null; this.msg = null; ecx.notify(); }))
        .child(div().text_size(17).font_semibold().text_color(t.foreground).truncate().child(f.title))
        .child(div().px(8).py(2).rounded(10).text_size(11.5).bg(f.state === "review" ? t.idle : f.state === "needs-you" ? t.blocked : t.raised)
          .text_color(f.state === "review" || f.state === "needs-you" ? t.background ?? "#000000" : t.muted).child(f.state === "review" ? "ready for review" : f.state))
        .child(div().flex_1())
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "review", "Review", () => this.act("Review", `${s}/review`, [f.slug]), f.state === "review")))
        .when(f.state === "review", (e) => e.child(this.btn(t, "merge", this.confirmMerge === f.slug ? "Confirm: merge" : "Merge", (_e, ecx) => {
          if (this.confirmMerge !== f.slug) { this.confirmMerge = f.slug; this.msg = "click Merge again to confirm"; ecx.notify(); return; }
          this.confirmMerge = null; this.act("Merge", `${s}/merge`, [f.slug]); ecx.notify();
        })))
        .when(!["done", "dropped"].includes(f.state), (e) => {
          const next = { yes: "no", no: "", "": "yes" }[f.auto_merge ?? ""];
          const label = f.auto_merge === "yes" ? "Auto-merge: on" : f.auto_merge === "no" ? "Auto-merge: off" : "Auto-merge: policy";
          return e.child(this.btn(t, "automerge", label, () => this.act("Auto-merge", `${s}/board`, ["feature", "set", f.slug, `auto_merge=${next}`, "--project", this.project])));
        })
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "try", this.app?.slug === f.slug ? "App running" : "Try", () => this.act("Try", `${s}/try`, [f.slug, "--replace"]))))
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "editor", "Editor", () => this.act("Editor", `${s}/review`, [f.slug, "--editor"]))))
        .when(Boolean(agent), (e) => e.child(this.btn(t, "focus", "Builder", () => run("agent.focus", { terminal: agent })))))
      .child(h_flex().px(14).pt(4).gap(8).text_size(12).text_color(t.muted)
        .child(`${f.slug} · ${f.lane}${f.branch ? ` · ${f.branch}` : ""}`)
        .when(Boolean(f.attention), (e) => e.child(div().text_color(t.blocked).child(`⚠ ${f.attention}`)))
        .when(Boolean(this.msg), (e) => e.child(div().text_color(t.foreground).child(this.msg))))
      .child(h_flex().px(8).pt(6)
        .child(tab("overview", "Overview"))
        .child(tab("activity", "Activity")));
  }

  overviewTab(f, t) {
    return div().flex_1().min_h(0).relative().child(v_flex().id("overview").absolute().inset_0().overflow_y_scroll().p(18).gap(14)
      .when(f.state === "review", (e) => e.child(div().text_size(13).text_color(t.idle).child("Ready for your review: Review opens the annotator (comment on lines, Send review → the builder fixes it); Merge when happy.")))
      .child(this.summary
        ? TextView.markdown(`sum-${this.page}`, this.summary).w_full().text_size(13.5).text_color(t.foreground)
        : div().text_size(13.5).text_color(t.muted).child("The summary appears here when the feature is ready for review.")));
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
    const body = this.tab === "activity" ? this.activityTab(f, t) : this.overviewTab(f, t);
    return v_flex().size_full().child(this.header(f, t)).child(v_flex().flex_1().min_h(0).child(body));
  }

  render(cx) {
    const t = theme();
    if (!this.board) return div().p(16).text_color(t.muted).child(`No board at ${this.dir}. Run /fy:setup.`);
    const f = this.page && this.board.features[this.page];
    if (f) return v_flex().size_full().bg(t.background ?? t.chrome).child(this.pageView(f, t));
    const all = Object.values(this.board.features);
    const needs = all.filter((x) => x.state === "needs-you").length + Object.keys(this.board.attention || {}).length;
    return v_flex().size_full().bg(t.background ?? t.chrome)
      .child(h_flex().flex_none().px(14).py(9).gap(14).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(`foundry · ${this.project}`))
        .child(div().text_size(12).text_color(needs ? t.blocked : t.muted).child(needs ? `⚠ ${needs} need${needs === 1 ? "s" : ""} you` : "nothing needs you"))
        .child(div().text_size(12).text_color(t.dim).child(this.crew.dispatcher ? "dispatcher on" : "dispatcher off"))
        .when(Boolean(this.app), (el) => el.child(div().text_size(12).text_color(t.working).child(`app · ${this.app.slug} running`)))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(this.log.at(-1) ?? "")))
      .child(this.boardView(t));
  }
}
