// foundry board: kanban of ~/.foundry/<project>/board.json, live. Opened by /foundry:board as a tab:
//   herdr-app do tab.new --name board --mod foundry-board --props '{"project":"<p>","scripts":"<plugin>/scripts","repo":"<repo>"}'
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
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
    this.cx = cx;
    const p = props() ?? {};
    this.project = p.project;
    this.scripts = p.scripts;
    this.repo = p.repo;
    this.dir = `${home()}/.foundry/${p.project}`;
    this.board = null; this.crew = {}; this.log = []; this.sel = null; this.msg = null;
    this.reload(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const w = watchFolder(this.dir);
        await w;
        await this.reload(cx);
      }
    });
  }

  async reload(cx) {
    this.board = parse(await readTextFile(`${this.dir}/board.json`), null);
    this.crew = parse(await readTextFile(`${this.dir}/crew.json`), {});
    this.app = parse(await readTextFile(`${this.dir}/app.json`), null);
    const log = (await readTextFile(`${this.dir}/dispatch.log`)) ?? "";
    this.log = log.trim().split("\n").slice(-4).map((l) => l.replace(/^\S+ /, ""));
    cx.notify();
  }

  // ecx: the click's context. open_url hands the link to the system browser (http/https only).
  openPr(ecx, f) {
    if (f.pr_url) return ecx.open_url(f.pr_url);
    return this.act(this.cx, `Open PR #${f.pr}`, "gh", ["pr", "view", String(f.pr), "--web"]);
  }

  async act(cx, label, cmd, args) {
    this.msg = `${label}…`; cx.notify();
    const r = await exec(cmd, args, { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }));
    this.msg = r.code === 0 ? `${label} ✓` : `${label} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 120)}`;
    cx.notify();
  }

  card(f, t, cx) {
    const tasks = Object.values(f.tasks || {});
    const done = tasks.filter((x) => x.state === "done").length;
    const alert = f.state === "needs-you";
    const sub = [f.lane, f.phase, f.builder, f.pr && `#${f.pr}`].filter(Boolean).join(" · ");
    const select = () => { this.sel = this.sel === f.slug ? null : f.slug; this.msg = null; cx.notify(); };
    const openPr = f.state === "review" && f.pr;
    return v_flex().id(`card-${f.slug}`).w_full().gap(4).p(8).rounded(6).bg(this.sel === f.slug ? t.selected : t.raised)
      .border_1().border_color(alert ? t.blocked : openPr ? t.idle : t.border).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, ecx) => (openPr ? this.openPr(ecx, f) : select()))
      .child(div().text_size(12.5).text_color(t.foreground).font_semibold().child(`${alert ? "⚠ " : ""}${f.title}`))
      .child(h_flex().gap(6)
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted).truncate().child(sub || f.slug))
        .child(div().id(`det-${f.slug}`).text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx2) => { cx2.stop_propagation(); select(); }).child(openPr ? "details" : "")))
      .when(Boolean(openPr), (el) => el.child(div().text_size(11).text_color(t.idle).child(`↗ PR #${f.pr}: click to review on GitHub`)))
      .when(tasks.length > 0, (el) => el.child(h_flex().gap(6).items_center()
        .child(h_flex().flex_1().h(4).rounded(2).bg(t.border)
          .child(div().h(4).rounded(2).bg(done === tasks.length ? t.idle : t.working).w(Math.max(4, Math.round((done / tasks.length) * 120)))))
        .child(div().text_size(10.5).text_color(t.dim).child(`${done}/${tasks.length}`))));
  }

  detail(f, t, cx) {
    const s = this.scripts;
    const btn = (id, label, fn) => div().id(id).px(10).py(4).rounded(4).bg(t.raised).border_1().border_color(t.border)
      .text_size(12).text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.hover)).on_click(fn).child(label);
    const agent = f.builder && this.crew[f.builder]?.terminal;
    const line = (text, color) => div().text_size(11.5).text_color(color ?? t.muted).child(text);
    return v_flex().w(340).flex_none().h_full().gap(8).p(12).border_l(1).border_color(t.border).id("detail").overflow_y_scroll()
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(f.title))
      .child(line(`${f.slug} · ${f.lane} · ${f.state}${f.phase ? ` / ${f.phase}` : ""}${f.builder ? ` · ${f.builder}` : ""}`))
      .when(Boolean(f.attention), (el) => el.child(line(`⚠ ${f.attention}`, t.blocked)))
      .when(Boolean(f.pr_url), (el) => el.child(div().id("pr-link").text_size(11.5).text_color(t.idle).cursor_pointer()
        .hover((x) => x.text_color(t.foreground)).on_click((_e, ecx) => ecx.open_url(f.pr_url)).child(`↗ ${f.pr_url}`)))
      .child(h_flex().gap(6).flex_wrap()
        .when(f.state === "ready", (el) => el.child(btn("start", "Start", () => this.act(cx, "Start", `${s}/board`,
          ["feature", "set", f.slug, "state=queued", `queued_at=${new Date().toISOString()}`, "--project", this.project]))))
        .when(Boolean(f.worktree), (el) => el.child(btn("try", this.app?.slug === f.slug ? "App running" : "Try", () =>
          this.act(cx, "Try", `${s}/try`, [f.slug, "--replace"]))))
        .when(Boolean(agent), (el) => el.child(btn("focus", "Focus agent", () => run("agent.focus", { terminal: agent }))))
        .when(Boolean(f.pr), (el) => el.child(btn("pr", `Open PR #${f.pr}`, (_e, ecx) => this.openPr(ecx, f))))
        .child(btn("spec", "Open folder", () => this.act(cx, "Open", "open", [`${this.dir}/features/${f.slug}`]))))
      .when(Boolean(this.msg), (el) => el.child(line(this.msg)))
      .when((f.effort || []).length > 0, (el) => el
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Effort"))
        .children(f.effort.map((l) => line(l))))
      .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Tasks"))
      .children(Object.entries(f.tasks || {}).map(([id, x]) =>
        line(`${id} ${x.state === "done" ? "✓" : x.state}${x.round ? ` r${x.round}` : ""} · ${x.title}`, x.state === "done" ? t.muted : t.foreground)))
      .when((f.decisions || []).length > 0, (el) => el
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Decisions made by agents"))
        .children(f.decisions.map((d) => line(`${d.from}: ${d.text}`))))
      .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Notes"))
      .children((f.notes || []).slice(-5).map((n) => line(`[${n.from}] ${n.text}`)));
  }

  render(cx) {
    const t = theme();
    if (!this.board) return div().p(16).text_color(t.muted).child(`No board at ${this.dir}. Run /foundry:setup.`);
    const all = Object.values(this.board.features);
    const needs = all.filter((f) => f.state === "needs-you").length + Object.keys(this.board.attention || {}).length;
    const dispatcher = this.crew.dispatcher ? "dispatcher on" : "dispatcher off";
    const sel = this.sel && this.board.features[this.sel];
    const columns = COLUMNS.map(([title, states]) => {
      let list = all.filter((f) => states.includes(f.state));
      if (title === "Done") list = list.slice(-6);
      return v_flex().flex_1().min_w(150).h_full().gap(6).p(8).rounded(8).bg(t.chrome).id(`col-${title}`).overflow_y_scroll()
        .child(h_flex().gap(6).pb(2).child(div().text_size(11).font_semibold().text_color(t.muted).child(title.toUpperCase()))
          .child(div().text_size(11).text_color(t.dim).child(String(list.length))))
        .children(list.map((f) => this.card(f, t, cx)));
    });
    return v_flex().size_full().bg(t.background ?? t.chrome)
      .child(h_flex().flex_none().px(14).py(8).gap(14).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(`foundry · ${this.project}`))
        .child(div().text_size(11.5).text_color(needs ? t.blocked : t.muted).child(needs ? `⚠ ${needs} need${needs === 1 ? "s" : ""} you` : "nothing needs you"))
        .child(div().text_size(11.5).text_color(t.dim).child(dispatcher))
        .when(Boolean(this.app), (el) => el.child(div().text_size(11.5).text_color(t.working).child(`app · ${this.app.slug} running`)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).truncate().child(this.log.at(-1) ?? "")))
      .child(h_flex().flex_1().min_h(0).items_start()
        .child(h_flex().flex_1().min_w(0).h_full().items_start().gap(6).p(8).children(columns))
        .when(Boolean(sel), (el) => el.child(this.detail(sel, t, cx))));
  }
}
