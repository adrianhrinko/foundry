// foundry board: kanban of ~/.foundry/<project>/board.json, live; click a ticket for its full page
// (Brief · Overview · Activity). Review happens in herdr-annotator (Review button → its tab in the feature's space).
// Opened by /fy:board:
//   herdr-app do tab.new --name board --mod foundry-board --props '{"project":"<p>","scripts":"<plugin>/scripts","repo":"<repo>"}'
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState, Popover } from "gpui-base";
import { props, readTextFile, writeTextFile, watchFolder, exec, run, theme, home, settings } from "herdr";

const COLUMNS = [
  ["Ideas", ["idea"]],
  ["Specced", ["specced", "researching", "planning", "planned"]],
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
    this.board = null; this.crew = {}; this.log = []; this.msg = null; this.confirmMerge = null; this.tryPick = null; this.targets = [];
    this.page = null; this.tab = "brief"; this.summary = ""; this.spec = ""; this.editing = null;
    this.reload(cx);
    // Redraws after clicks and background actions: handlers set flags, this loop (a live context) applies them.
    this.needReload = false; this.dirty = false;
    cx.spawn(async (cx) => {
      for (let i = 1; ; i++) {
        await cx.sleep(200);
        if (this.page && i % 10 === 0) this.needReload = true; // the page's files (spec, summary) aren't watched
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
    this.autoStart = !/^\s*auto_start\s*=\s*false/m.test((await readTextFile(`${this.repo}/.foundry.toml`)) ?? "");
    const log = (await readTextFile(`${this.dir}/dispatch.log`)) ?? "";
    this.log = log.trim().split("\n").slice(-4).map((l) => l.replace(/^\S+ /, ""));
    if (this.page) {
      this.summary = (await readTextFile(`${this.dir}/features/${this.page}/runs/summary.md`)) ?? "";
      this.spec = (await readTextFile(`${this.dir}/features/${this.page}/spec.md`)) ?? "";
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
    const label = this.app?.slug === f.slug ? `App running${this.app.label && this.app.target ? ` · ${this.app.label}` : ""}` : "Try";
    return Popover.new(`try-${f.slug}`).anchor("top_right").open(this.tryPick === f.slug)
      .on_open_change((open, cx) => { if (open) this.tryApp(f); else this.tryPick = null; cx.notify(); })
      .trigger(this.btnLook(t, "try", label))
      .content(v_flex().mt(4).p(4).gap(1).min_w(200).rounded(8).bg(t.popover ?? t.raised).border_1().border_color(t.border).shadow_lg()
        .child(div().px(8).pt(4).pb(2).text_size(11.5).text_color(t.muted).child("Try on"))
        .children(this.targets.map((x) => div().id(`try-${x.name}`).px(8).py(6).rounded(6).text_size(12.5).text_color(t.foreground)
          .cursor_pointer().hover((h) => h.bg(t.hover)).child(running(x) ? `${x.label} · running` : x.label)
          .on_click((_e, ecx) => { this.tryPick = null; this.act("Try", `${this.scripts}/try`, [f.slug, x.name, "--replace"]); ecx.notify(); }))));
  }

  openPage(ecx, f) {
    this.stopEditing();
    this.page = f.slug; this.tab = ["review", "done"].includes(f.state) ? "overview" : "brief"; this.summary = ""; this.spec = ""; this.msg = null; this.confirmMerge = null; this.confirmStart = null; this.tryPick = null;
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
      .when(f.state === "ready" && Boolean(f.held), (el) => el.child(div().text_size(11.5).text_color(t.blocked).truncate().child(`⏸ ${f.held}`)))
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
    const agent = f.builder && this.crew[f.builder]?.terminal;
    const tab = (id, label) => div().id(`tab-${id}`).px(12).py(6).text_size(13)
      .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (e) => e.border_b(2).border_color(t.accent ?? t.idle))
      .cursor_pointer().on_click((_e, ecx) => { this.tab = id; ecx.notify(); }).child(label);
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().px(14).pt(10).gap(10).items_center()
        .child(this.btn(t, "back", "← Board", (_e, ecx) => { this.stopEditing(); this.page = null; this.msg = null; ecx.notify(); }))
        .child(div().text_size(17).font_semibold().text_color(t.foreground).truncate().child(f.title))
        .child(div().px(8).py(2).rounded(10).text_size(11.5).bg(f.state === "review" ? t.idle : f.state === "needs-you" ? t.blocked : t.raised)
          .text_color(f.state === "review" || f.state === "needs-you" ? t.background ?? "#000000" : t.muted).child(f.state === "review" ? "ready for review" : f.state))
        .child(div().flex_1())
        .when(f.state === "idea", (e) => e.child(this.btn(t, "spec", "Spec in lead", () => this.act("Spec", `${s}/crew`, ["lead", `/fy:spec ${f.slug}`]), true)))
        .when(f.state === "specced", (e) => e.child(this.btn(t, "plan", "Plan in lead", () => this.act("Plan", `${s}/crew`, ["lead", `/fy:plan ${f.slug}`]), true)))
        .when(["specced", "planning", "planned"].includes(f.state) && Object.keys(f.tasks || {}).length > 0, (e) =>
          e.child(this.btn(t, "ready", "Approve plan", () => this.markReady(f), true)))
        .when(f.state === "ready" && (!this.autoStart || Boolean(f.held)), (e) => e.child(this.btn(t, "start",
          f.held || this.confirmStart === f.slug ? "Start anyway" : "Start", () => this.start(f), true)))
        .when(!["done", "dropped"].includes(f.state) && !this.editing, (e) => e.child(this.btn(t, "edit", "Edit", () => this.startEditing(f))))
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
        .when(Boolean(f.worktree), (e) => e.child(this.tryMenu(f, t)))
        .when(Boolean(f.worktree), (e) => e.child(this.btn(t, "editor", "Editor", () => this.act("Editor", `${s}/review`, [f.slug, "--editor"]))))
        .when(Boolean(agent), (e) => e.child(this.btn(t, "focus", "Builder", () => run("agent.focus", { terminal: agent })))))
      .child(h_flex().px(14).pt(4).gap(8).text_size(12).text_color(t.muted)
        .child(`${f.slug} · ${f.lane}${f.branch ? ` · ${f.branch}` : ""}`)
        .when(Boolean(f.attention), (e) => e.child(div().text_color(t.blocked).child(`⚠ ${f.attention}`)))
        .when(f.state === "ready" && Boolean(f.held), (e) => e.child(div().text_color(t.blocked).child(`⏸ ${f.held}`)))
        .when(Boolean(this.msg), (e) => e.child(div().text_color(t.foreground).child(this.msg))))
      .child(h_flex().px(8).pt(6)
        .child(tab("brief", "Brief"))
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

  // The spec (or the idea) and every task's contract, as one Markdown page. Edit changes both.
  briefMarkdown(f) {
    const idea = f.notes?.find((n) => n.from === "lead")?.text;
    const L = [this.spec.trim() || `# ${f.title}\n\n${idea || "_No spec yet: /fy:spec, or Edit to write one._"}`];
    const list = (label, xs, code) => xs?.length ? [`**${label}**`, ...xs.map((x) => `- ${code ? `\`${x}\`` : x}`), ""] : [];
    for (const [id, x] of Object.entries(f.tasks || {})) {
      const c = x.contract || {};
      L.push("", `## ${id} · ${x.title}${x.state === "done" ? " ✓" : ""}`, "",
        ...(c.depends_on?.length ? [`after ${c.depends_on.join(", ")}`, ""] : []),
        ...list("Acceptance criteria", c.criteria), ...list("Acceptance commands", c.acceptance, true),
        ...list("Files", c.files, true), ...list("Must be wired into", c.wiring, true), ...list("Tests it may not change", c.frozen, true));
    }
    return L.join("\n");
  }

  // Approves the tasks on the Brief (the architect's, or yours from Edit) as the plan; the planning architect is done.
  // With [run] auto_start the dispatcher starts the feature right away.
  async markReady(f) {
    const b = `${this.scripts}/board`;
    await exec(`${this.scripts}/space`, ["stop", `architect-${f.slug}`], { cwd: this.repo }).catch(() => null);
    const r = await exec(b, ["plan", f.slug], { cwd: this.repo }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) { this.msg = `Mark ready: ${(r.stderr || "").trim().split("\n").at(-1)}`; this.dirty = true; return; }
    this.act("Mark ready", b, ["feature", "set", f.slug, "state=ready"]);
  }

  // Start queues the feature; on a file overlap with work in progress it asks for a second click.
  async start(f) {
    const force = this.confirmStart === f.slug || Boolean(f.held);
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
    const body = this.tab === "activity" ? this.activityTab(f, t) : this.tab === "brief" ? this.briefTab(f, t) : this.overviewTab(f, t);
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
        .when(Object.values(this.board.attention || {}).includes("blocked"), (el) => el.child(div().text_size(12).text_color(t.blocked)
          .child(`${Object.keys(this.board.attention).filter((a) => this.board.attention[a] === "blocked").join(", ")} asking you (its tab)`)))
        .child(div().text_size(12).text_color(t.dim).child(this.crew.dispatcher ? "dispatcher on" : "dispatcher off"))
        .when(Boolean(this.app), (el) => el.child(div().text_size(12).text_color(t.working).child(`app · ${this.app.slug}${this.app.target ? ` · ${this.app.label}` : ""} running`)))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(this.log.at(-1) ?? "")))
      .child(this.boardView(t));
  }
}
