// Timeline's prompt, its status line and controls, the
// drawers that grow from its top edge (the / and @ menus, Claude's question), the cards that pop
// up over a chip, plus permissions, plans and queued messages above the editor.
// Drawing only: every handler calls back into the view (main.js).
import { div, svg, image } from "gpui-kit";
import { settings, window } from "herdr";
import { v_flex, h_flex, Textarea, Input, Popup } from "gpui-base";
import { icon, ICON } from "./ui.js";
import { duration, shortPath } from "./text.js";
import { isFileToken } from "./content.js";
import { mix } from "./mermaid.js";
import { openReading, readingCard } from "./reading.js";
import { placeholders, stepX } from "./menus.js";
import { openSDK, sdkCanChange, sdkCanSteer, sdkStatus, sdkStopTask } from "./sdk-controls.js";
import { LOOK } from "./look.js";
import { messageFont } from "./appearance.js";
const { color: K, radius: R, size: S, space: SP, motion: M, width: PW } = LOOK;
import { MONO, C, fs, lh, markdown, TS } from "./timeline.js";
import { level, tokens, clock, countdown, usageOf } from "./meter.js";

const kbd = (t, s) => div().flex_none().px(4).min_w(18).h(16).rounded(R.xs).border_1().border_b_2().border_color(t.input)
  .text_size(TS.tiny()).text_color(t.muted).flex().items_center().justify_center().child(s);
const spinnerIcon = (size, color) => svg(ICON("spinner")).size(size).flex_none().text_color(color).spin(900);
const MODES = { default: ["Ask first", "lock"], acceptEdits: ["Accept edits", "pen-line"], auto: ["Auto", "shield-check"], plan: ["Plan", "list-todo"], bypassPermissions: ["Full access", "shield-off"] };

/** A drawer's frame: aligned with the prompt. Its bottom meets the prompt's top rule.
 *  It comes in as T3's popovers do, here with opacity and a 4 px rise (no scale in Herdr). */
function drawerFrame(view, t, id, children) {
  const on = view.drawerOn === id;
  return div().id(`drawer-${id}`).relative().top(on ? 0 : M.rise).opacity(on ? 1 : 0)
    .transition("opacity", M.fade).spring("top", M.pop)
    .child(v_flex().w_full().pt(6).px(4).pb(6).rounded_t(R.sm).shadow_lg().border_1().border_b_0().border_color(K.lineStrong).bg(t.popover).children(children));
}

/** A chip's card (ChatGPT's): popped up right over its chip and lined up with it (gpui's Popup,
 *  which draws it above everything and keeps it inside the window), as wide as it needs. It fades
 *  in with a 6 px rise; a press outside it closes it (`close`), as does Esc (main.js keyDown). */
function popCard(t, id, on, width, kids, close) {
  return div().pb(6).child(v_flex().id(`pop-${id}`).relative().top(on ? 0 : M.rise).opacity(on ? 1 : 0)
    .transition("opacity", M.fade).spring("top", M.pop)
    .w(width).p(SP.cardPad).rounded(R.card).bg(t.popover).border_1().border_color(K.lineStrong).shadow_lg()
    .on_mouse_down_out((_e, cx) => close(cx)).children(kids));
}

/** A chip with its card: `card` (or null, closed) pinned above it, its left edge on the chip's for a
 *  chip on the left of the composer, its right edge for one on the right. */
const withCard = (id, chipEl, card, right = false) =>
  Popup.new(`popup-${id}`, chipEl).anchor(right ? "bottom_right" : "bottom_left").when(Boolean(card), (p) => p.content(card));

/** After ↑ or ↓ moved the choice: the menu's list scrolls to its row (a child index). */
function keepInView(view, row) {
  if (!view.menuJump || !view.menuScroll) return;
  view.menuJump = false;
  view.menuScroll.scroll_to_item(row);
}

/** The / menu: exact matches first, then commands and skills. Each row shows the name, hint,
 *  description, source and "Opens in terminal" for those that draw a screen there. */
export function slashMenu(view, t) {
  const m = view.menu;
  const rows = [];
  let lastGroup = null, chosen = 0;
  m.items.forEach((c, i) => {
    const group = c.loose ? "Mentioned in the description" : c.skill ? "Skills" : "Commands";
    if (group !== lastGroup) { rows.push(div().px(12).pt(lastGroup ? 8 : 6).pb(4).text_size(TS.tiny()).text_color(t.dim).child(group)); lastGroup = group; }
    const on = i === m.at;
    if (on) chosen = rows.length;
    const q = m.query.toLowerCase();
    const at = q ? c.name.toLowerCase().indexOf(q) : -1;
    const name = at >= 0
      ? [div().child("/" + c.name.slice(0, at)), div().text_color(t.accent).child(c.name.slice(at, at + q.length)), div().child(c.name.slice(at + q.length))]
      : [div().child("/" + c.name)];
    const term = !view.p.sdk && (c.terminal || view.p.commands.opensInTerminal(c.name, ""));
    rows.push(h_flex().id(`mi-${i}`).h(S.row).flex_none().px(SP.menuX).gap(SP.row).items_center().rounded(R.menuRow).cursor_pointer()
      .when(on, (h) => h.bg(t.selected)).hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected))
      .on_click((_e, cx) => { if (view.menu === m) view.pickMenu(i, cx); })
      .child(icon(c.skill ? "sparkles" : "terminal", 14, on ? t.muted : t.dim))
      .child(h_flex().flex_none().max_w(260).overflow_hidden().text_size(TS.ui()).font_weight(500).text_color(t.foreground).children(name))
      .when(Boolean(c.hint), (h) => h.child(div().flex_none().max_w(160).truncate().font_family(MONO()).text_size(TS.tiny()).text_color(t.dim).child(c.hint)))
      .child(div().flex_1().min_w(0).truncate().text_size(TS.meta()).text_color(on ? t.muted : t.dim).child(c.description))
      .when(term, (h) => h.child(h_flex().flex_none().h(20).px(7).gap(4).rounded(R.full).bg(`${t.working}1a`).text_size(TS.tiny()).text_color(t.working)
        .child(icon("terminal", 12, t.working)).child("Opens in terminal")))
      .when(!term && c.source !== "Built-in", (h) => h.child(div().flex_none().h(20).px(7).rounded(R.full).bg(t.hover).text_size(TS.tiny()).text_color(t.muted)
        .flex().items_center().child(c.source))));
  });
  if (!m.items.length) rows.push(div().px(20).pt(14).pb(28).text_size(TS.meta()).text_color(t.dim).child(m.loading ? "Loading commands…" : m.inline ? "No matching skill (commands work only at the start)." : "No matching command."));
  // Reserve the count before laying out the hints. Very narrow panes use a second line.
  const width = view.mw / fs(14) * 14;
  const small = width < 610, compact = width < 425;
  const count = small ? `${m.items.length} / ${m.total ?? m.items.length}`
    : `${m.inline ? "Skills only" : `${m.total} commands`} · ${m.items.length} match${m.items.length === 1 ? "" : "es"}`;
  const hint = (key, label) => h_flex().flex_none().gap(4).child(kbd(t, key))
    .when(!compact, (h) => h.child(label));
  rows.push(h_flex().w_full().flex_none().px(10).pt(6).pb(2).gap(small ? 6 : 12).flex_wrap().text_size(TS.tiny()).text_color(t.muted)
    .child(h_flex().flex_none().gap(4).child(kbd(t, "↑")).child(kbd(t, "↓")).when(!small, (h) => h.child("choose")))
    .child(hint("Tab", m.inline ? "insert" : "complete"))
    .when(!m.inline, (h) => h.child(hint("Enter", "run")))
    .child(hint("Esc", "close"))
    .child(div().flex_1()).child(div().flex_none().whitespace_nowrap().child(count)));
  keepInView(view, chosen);
  return drawerFrame(view, t, "slash", [v_flex().id("slash-list").max_h(288).overflow_y_scroll().track_scroll(view.menuScroll).children(rows.slice(0, -1)), rows.at(-1)]);
}

/** The @ menu: files of the folder, by name. */
export function atMenu(view, t) {
  const m = view.menu;
  const rows = m.items.map((p, i) => {
    const on = i === m.at;
    const slash = p.lastIndexOf("/");
    return h_flex().id(`fi-${i}`).h(S.row).flex_none().px(SP.menuX).gap(SP.row).items_center().rounded(R.menuRow).cursor_pointer()
      .when(on, (h) => h.bg(t.selected)).hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected))
      .on_click((_e, cx) => view.pickMenu(i, cx))
      .child(icon("file", 14, t.dim))
      .child(div().flex_none().text_size(TS.meta()).font_weight(500).text_color(t.foreground).child(p.slice(slash + 1)))
      .child(div().flex_1().min_w(0).truncate().text_size(TS.meta()).text_color(t.dim).child(slash > 0 ? p.slice(0, slash) : ""));
  });
  if (!rows.length) rows.push(div().px(20).pt(14).pb(28).text_size(TS.meta()).text_color(t.dim).child(view.filesLoading ? "Listing files…" : "No matching file."));
  keepInView(view, m.at);
  return drawerFrame(view, t, "at", [div().px(12).pt(6).pb(4).text_size(TS.tiny()).text_color(t.dim).child("Files"),
    v_flex().id("at-list").max_h(288).overflow_y_scroll().track_scroll(view.menuScroll).children(rows)]);
}

/** An effort's name as the chip and the card say it: "Medium", "Xhigh". */
export const effortName = (l) => (l === "xhigh" ? "xHigh" : l ? l[0].toUpperCase() + l.slice(1) : "");
// Keep both pages of the model picker local: opening
// the list, moving through it and backing out never open a terminal picker.
export function pickMenu(view, t) {
  const m = view.menu;
  const width = Math.min(PW.effort, Math.max(128, (view.mw || view.W || PW.effort + 8) - 8));
  const locked = !!(view.editing || view.held() || m.pending || (m.session && !sdkCanChange(view)));
  const active = () => view.menu === m;
  const close = cx => { if (active()) view.closeMenu(cx, true); };
  const turn = page => (_e, cx) => { if (active()) view.modelPage(page, cx); };
  const note = m.session ? locked ? "Wait for this turn to finish" : null
    : view.editing ? "Finish editing to change settings" : view.held() ? "Waiting for the terminal prompt"
    : m.pending ? "Waiting for confirmation" : view.status === "working" ? "Changes queue after this turn" : null;
  const hint = text => div().px(10).py(6).text_size(TS.tiny()).text_color(t.muted).child(text);
  const list = m.page === "list";
  const page = v_flex().id(list ? "mdl-list" : "mdl-slider").w_full().relative()
    .left(m.pageOn === false ? (list ? M.rise : -M.rise) : 0).opacity(m.pageOn === false ? 0 : 1)
    .transition("opacity", M.fade).spring("left", M.pop);
  if (list) {
    keepInView(view, Math.max(0, m.at));
    const rows = m.items.map((x, i) => h_flex().id("model-option-" + i).w_full().h(S.row).flex_none()
      .px(SP.menuX).gap(SP.row).items_center().rounded(R.menuRow)
      .tooltip(x.incompatible ? "Choose a compatible effort first" : "/model " + x.value)
      .when(!!x.incompatible, h => h.opacity(0.5))
      .when(i === m.at, h => h.bg(t.selected))
      .when(!locked && !x.incompatible, h => h.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => view.chooseModelSetting(m, "model", i, cx)))
      .child(div().w(14).flex_none().child(x.current ? icon("check", 14, t.foreground) : div()))
      .child(div().max_w(width - 72).truncate().text_size(TS.ui()).text_color(t.foreground).child(x.label))
      .child(div().flex_1().min_w(0).truncate().text_size(TS.meta()).text_color(t.dim).child(x.description || (x.observed ? "Used here" : ""))));
    page.child(h_flex().id("mdl-back").h(S.row).flex_none().px(8).gap(4).items_center().rounded(R.sm)
      .cursor_pointer().text_size(TS.meta()).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(turn("slider")).child(icon("chevron-left", 14, t.dim)).child("Back"))
      .child(v_flex().w_full().id("model-list").max_h(Math.max(48, Math.min(320, (view.H || 500) - 170)))
        .overflow_y_scroll().track_scroll(view.menuScroll).when(locked, v => v.opacity(0.65)).children(rows))
      .child(hint(note || (m.session ? "Applies to this session only." : "Changing the model also sets the default for new sessions.")));
  } else {
    const levels = m.efforts ?? [];
    const n = levels.length, at = m.eff ?? -1;
    const model = m.model || m.items.find(x => x.current)?.label || "Model";
    const widthIn = width - 2 - 2 * (SP.cardPad + 10);
    const x = i => stepX(i, n, widthIn);
    const size = Math.min(60, Math.floor(widthIn * 0.76 / Math.max(1, n - 1)));
    const label = l => size < 44 ? ({low:"L", medium:"M", high:"H", xhigh:"xH", max:"Max"}[l] || effortName(l)) : effortName(l);
    const z = settings().zoom || 1;
    const lx = e => (e.local_position?.x ?? 0) / z;
    const lit = mix("#ffffff", 0.6, t.accent);
    const head = v_flex().id("mdl-head").items_center().px(8).py(4).rounded(R.sm)
      .cursor_pointer().tooltip("Choose model").hover(s => s.bg(t.hover)).on_click(turn("list"))
      .child(div().text_size(TS.body()).font_weight(600).text_color(t.accent)
        .child(effortName(levels[at] ?? m.effort) || "Effort"))
      .child(div().max_w(widthIn - 16).truncate().mt(2).text_size(TS.ui()).text_color(t.muted).child(model + " ›"));
    page.px(10).py(10).child(h_flex().w_full().justify_center().child(head));
    if (n > 1) {
      const track = div().id("eff-track").relative().w(widthIn).h(30).flex_none().rounded(R.full).bg(t.raised)
        .when(!locked, h => h.cursor_pointer()
          .on_mouse_down("left", (e, cx) => { if (active()) view.effortDown(lx(e), cx, widthIn); })
          .on_window_mouse_move((e, cx) => { if (active()) view.effortMove(lx(e), cx, widthIn); })
          .on_window_mouse_up("left", (_e, cx) => { if (active()) view.effortUp(cx); }))
        .when(at >= 0, h => h.child(div().id("eff-fill").absolute().left(0).top(0).h(30).rounded(R.full)
          .bg(t.accent).w(x(at) + 15).spring("width", M.thumb)))
        .children(levels.map((_l, i) => div().absolute().top(13).left(x(i) - 2).size(4).rounded(R.full).bg(i <= at ? lit : t.dim)))
        .when(at >= 0, h => h.child(div().id("eff-thumb").absolute().top(3).left(x(at) - 12).size(24)
          .rounded(R.full).bg("#ececef").shadow_sm().spring("left", M.thumb)));
      const names = div().relative().w(widthIn).h(17).mt(6)
        .children(levels.map((l, i) => div().id("model-effort-" + l).absolute().top(0).left(x(i) - size / 2).w(size)
          .flex().justify_center().text_size(size < 49 ? 11 : TS.tiny()).text_color(t.foreground).font_weight(i === at ? 600 : 400)
          .opacity(i === at ? 1 : 0.55).transition("opacity", M.fade).tooltip(effortName(l))
          .when(!locked, h => h.cursor_pointer().on_click((_e, cx) => view.chooseModelSetting(m, "effort", i, cx)))
          .child(div().truncate().child(label(l)))));
      page.child(v_flex().mt(12).when(locked, v => v.opacity(0.6)).child(track).child(names));
    } else if (!note) page.child(hint(n ? "One effort level" : "No effort options reported"));
    if (note) page.child(hint(note));
  }
  return popCard(t, "model", view.drawerOn === "model", width, [page], close);
}

/** The permission mode chip's menu: each mode, what it does, the current one ticked; Full access
 *  asks once more in it before switching. */
export function modeMenu(view, t) {
  const m = view.menu;
  const width = Math.min(PW.popWide, Math.max(158, (view.mw || PW.popWide + 8) - 8));
  const compact = width < 288;
  keepInView(view, m.at);
  const rows = m.items.map((x, i) => h_flex().id(`md-${i}`).h(S.row).flex_none().px(compact ? 6 : SP.menuX).gap(SP.row).items_center().rounded(R.menuRow).cursor_pointer()
    .when(i === m.at, (h) => h.bg(t.selected)).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { if (view.menu === m) view.pickMenu(i, cx); })
    .child(div().w(14).flex_none().child(x.current ? icon("check", 14, t.foreground) : div()))
    .child(div().flex_none().w(14).child(icon((MODES[x.value] ?? MODES.default)[1], 14, t.dim)))
    .child(div().flex_none().text_size(TS.ui()).text_color(t.foreground).child(x.label))
    .when(compact, h => h.tooltip(x.description))
    .when(!compact, h => h.child(div().flex_1().min_w(0).truncate().text_size(TS.meta()).text_color(t.dim).child(x.description))));
  const full = m.items.find((x) => x.value === "bypassPermissions");
  const ask = m.confirm && full ? (compact ? v_flex() : h_flex()).mx(6).mt(4).px(8).py(6).gap(SP.row).items_center().rounded(R.seg).bg(t.canvas).text_size(TS.meta()).text_color(t.muted)
    .child(h_flex().gap(6).when(compact, h => h.w_full()).when(!compact, h => h.flex_1()).min_w(0)
      .child(icon("shield-off", 14, t.working)).child(div().flex_1().min_w(0).child("Skips every permission prompt. Switch?")))
    .child(h_flex().gap(4).flex_none()
      .child(div().id("md-yes").px(10).h(24).flex().items_center().rounded(R.sm).bg(t.raised).text_color(t.foreground).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => view.pickMode(full, cx, true)).child("Switch"))
      .child(div().id("md-no").px(8).h(24).flex().items_center().rounded(R.sm).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { m.confirm = false; cx.notify(); }).child("Cancel"))) : null;
  const maxH = Math.max(S.row * 2, (view.H || 520) - 154 - (ask ? 98 : 0));
  return popCard(t, m.kind, view.drawerOn === m.kind, width, [div().px(12).pt(6).pb(4).text_size(TS.tiny()).text_color(t.dim).child(m.title),
    v_flex().id("mode-items").max_h(maxH).overflow_y_scroll().track_scroll(view.menuScroll).children(rows),
    ...(ask ? [ask] : []), div().px(12).pt(6).pb(6).text_size(TS.tiny()).text_color(t.dim).child(m.session ? "Shift+Tab · Preview    Enter · Apply" : compact ? "Shift+Tab · Next mode" : "Shift+Tab in the box: the next mode, as in the terminal")],
    (cx) => view.closeMenu(cx, true));
}

/** Claude's question (AskUserQuestion): its header, "1/2", collapse and skip; the options as
 *  radios (several: boxes), each with its key; the composer is the "own words" field. */
export function askDrawer(view, t) {
  const tool = view.pendingTool;
  const qs = view.p.askQuestions(tool);
  const st = view.askState();
  const q = qs[st.q] ?? qs[0];
  if (!q) return null;
  const a = st.answers[st.q] ?? { picks: [] };
  const head = h_flex().id("ask-head").px(14).pr(12).py(6).gap(6).items_center().text_size(TS.meta()).text_color(t.muted)
    .child(div().flex_none().child(q.header || "Question"))
    .when(st.closed, (h) => h.child(div().min_w(0).truncate().text_color(t.dim).child(`· ${q.question}`)))
    .child(div().flex_1())
    .when(qs.length > 1, (h) => h.child(h_flex().gap(2).items_center()
      .child(div().id("ask-prev").px(4).rounded(R.xs).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => view.askGo(-1, cx)).child(icon("chevron-left", 12, t.dim)))
      .child(div().text_color(t.dim).child(`${st.q + 1}/${qs.length}`))
      .child(div().id("ask-next").px(4).rounded(R.xs).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => view.askGo(1, cx)).child(icon("chevron-right", 12, t.dim)))))
    .child(div().id("ask-fold").cursor_pointer().on_click((_e, cx) => { st.closed = !st.closed; cx.notify(); }).child(icon(st.closed ? "chevron-up" : "chevron-down", 14, t.dim)))
    .child(div().id("ask-skip").cursor_pointer().tooltip("Skip (Esc in the terminal)").on_click((_e, cx) => view.askSkip(cx)).child(icon("x", 14, t.dim)));
  const opts = q.options.map((o, i) => {
    const on = a.picks.includes(i);
    const mark = q.multiSelect
      ? div().size(16).flex_none().mt(3).rounded(R.xs).border_1().border_color(on ? t.accent : t.dim).when(on, (d) => d.bg(t.accent)).flex().items_center().justify_center()
        .when(on, (d) => d.child(icon("check", 12, "#ffffff")))
      : div().size(16).flex_none().mt(3).rounded(R.full).border_1().border_color(on ? t.accent : t.dim).when(on, (d) => d.bg(t.accent)).flex().items_center().justify_center()
        .when(on, (d) => d.child(div().size(6).rounded(R.full).bg("#ffffff")));
    return h_flex().id(`opt-${i}`).items_start().gap(10).px(8).py(6).mx(-8).rounded(R.sm).cursor_pointer()
      .text_color(on ? t.foreground : "#ececefb3").hover((s) => s.bg("#ececef0a"))
      .on_click((_e, cx) => view.askPick(i, cx))
      .child(mark)
      .child(v_flex().flex_1().min_w(0).child(div().text_size(TS.body()).font_weight(500).child(o.label))
        .when(Boolean(o.description) && o.description !== o.label, (v) => v.child(div().text_size(TS.tiny()).text_color(t.dim).child(o.description))))
      .when(i < 9, row => row.child(kbd(t, (window()?.platform === "macos" ? "⌥" : "Alt+") + (i + 1))));
  });
  const body = v_flex().px(14).pb(2)
    .child(div().pt(2).pb(6).child(markdown(`askq-${tool.id}-${st.q}`, q.question, t.popover).w_full().text_size(TS.body()).line_height(lh(22.4)).text_color("#ececefd9")))
    .children(opts)
    .child(div().pt(4).text_size(TS.tiny()).text_color(t.dim).child(
      (q.multiSelect ? "Choose any" : "Pick one") + " or type below. Enter to submit" +
      (qs.length > 1 ? (window()?.platform === "macos" ? " · ⌥← / ⌥→" : " · Alt+← / Alt+→") : "")));
  return drawerFrame(view, t, "ask", st.closed ? [head] : [head, body]);
}

// Compact numbered attachments. Hover is a preview, not a second hit
// target. The separate remove button never opens the full picture.
function attachRow(view, t, w) {
  const narrow = w < 400, images = view.images;
  const chip = (path, i) => {
    const { rel, size, failed } = view.draftPicture(path);
    const label = String(path).split(/[\\/]/).pop();
    const short = narrow ? String(i + 1) : "Image " + (i + 1);
    const over = view.draftHover?.path === path && view.draftHover.i === i;
    const preview = over && rel && size && view.H > 260 && !view.preview;
    const width = Math.min(214, w - 12), scale = preview ? Math.min((width - 14) / size.w, Math.min(170, view.H * .32) / size.h, 1) : 0;
    const ratio = size ? Math.max(36 / size.w, 26 / size.h) : 0;
    const thumb = div().w(36).h(26).flex_none().rounded(5).bg("#101012").overflow_hidden().flex().items_center().justify_center()
      .child(rel && size ? image(rel).flex_none().w(Math.min(2048, Math.ceil(size.w * ratio))).h(Math.min(2048, Math.ceil(size.h * ratio)))
        : icon("image", 14, failed ? t.blocked : t.dim));
    return h_flex().id("draft-" + i).flex_none().relative().h(34).rounded(8).border_1()
      .border_color(over ? "#7197cd" : t.input).bg(over ? "#242830" : t.canvas)
      .child(h_flex().id("img-" + i).h(32).pl(3).gap(narrow ? 5 : 8).text_color(t.foreground).text_size(13).cursor_pointer()
        .on_hover((on, cx) => {
          if (on && view.images[i] === path) view.draftHover = { i, path };
          else if (view.draftHover?.i === i) view.draftHover = null;
          cx.notify();
        })
        .when(!rel || view.H <= 260, d => d.tooltip(label + (failed ? " · Preview unavailable" : "")))
        .on_click((_e, cx) => { cx.stop_propagation(); if (view.images[i] === path) view.previewDraft(i, cx); })
        .child(thumb).child(short))
      .child(div().id("img-x-" + i).w(25).h(32).flex().items_center().justify_center().cursor_pointer()
        .text_color(t.muted).tooltip("Remove Image " + (i + 1)).hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); if (view.images[i] === path) view.removeImage(i, cx); }).child(icon("x", 12)))
      .when(!!preview, d => d.child(v_flex().absolute().bottom(39).w(width).p(6).gap(5).rounded(10).border_1().border_color(t.input)
        .when((i % Math.max(1, Math.floor((w - 22) / (narrow ? 83 : 131)))) > 0, p => p.right(0))
        .bg(t.popover).shadow_lg().items_center()
        .child(image(rel).w(Math.max(1, Math.floor(size.w * scale))).h(Math.max(1, Math.floor(size.h * scale))).rounded(5))
        .child(h_flex().w_full().gap(5).px(3).text_size(12).text_color(t.foreground)
          .child(div().flex_1().min_w(0).truncate().child(label))
          .child(div().flex_none().text_color(t.dim).child(`${size.w}×${size.h}`)))));
  };
  return h_flex().w_full().px(14).pt(10).gap(6).flex_wrap().children(images.map(chip));
}

function offerRow(view, t, offer) {
  return h_flex().px(12).py(6).gap(8).text_size(TS.meta()).text_color(t.muted)
    .child(icon("image", 14)).child(div().flex_1().min_w(0).truncate().child(offer.path.split(/[\\/]/).pop()))
    .child(div().id("picture-upload").text_color(t.accent).cursor_pointer().hover(s => s.underline())
      .on_click((_e, cx) => view.acceptPicture(offer, cx)).child("Attach to " + view.machine))
    .child(div().id("picture-text").cursor_pointer().tooltip("Keep as text (Esc)").on_click((_e, cx) => {
      view.pictureOffer = null; view.focusInput(); cx.notify();
    }).child(icon("x", 13)));
}

/** A picture's token in the text: a small chip, "Image k". A file's: its icon, its name and ✕
 *  (a click takes it out). */
const imageToken = (view, t) => (tok) => h_flex().h(Math.max(16, (tok.line_height ?? 22) - 4)).px(5).gap(3).items_center().rounded(R.xs)
  .bg(tok.selected ? t.selected : t.raised).text_size(TS.meta()).text_color(t.foreground)
  .when(isFileToken(tok.token), (h) => h.child(icon("file", 11, t.muted)).child(div().max_w(200).truncate().child(tok.token.label)).child(icon("x", 10, t.dim)))
  .when(!isFileToken(tok.token), (h) => h.child(icon("image", 11, t.muted)).child(tok.token.label || "Image"));

const usageColor = (t, pct, normal) => level(pct) === "bad" ? t.blocked : level(pct) === "warn" ? t.working : normal;

function usageCard(view, t, w, u) {
  const body = v_flex().id("usage-details").w_full().max_h(Math.max(80, (view.H || 480) - 120))
    .overflow_y_scroll().px(12).py(10).gap(10).text_size(TS.meta()).text_color(t.muted);
  const section = (title, pct) => {
    const color = usageColor(t, pct, t.accent);
    return v_flex().w_full().flex_none().gap(4)
      .child(h_flex().w_full().gap(6).items_center()
        .child(div().flex_1().font_weight(500).text_color(t.foreground).child(title))
        .when(pct != null, h => h.child(div().text_color(color).child(`${pct}%`))))
      .when(pct != null, v => v.child(div().w_full().h(5).rounded(R.full).bg(t.raised).overflow_hidden()
        .child(div().h_full().bg(color).w(`${pct}%`))));
  };
  if (u.sdk) {
    const { pct, usage, mcp, limits } = u.sdk;
    const row = (name, value) => h_flex().w_full().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().tooltip(name).child(name))
      .child(div().max_w(Math.min(w * 0.5, 140)).truncate().tooltip(value).font_family(MONO()).text_color(t.foreground).child(value));
    if (pct != null) body.child(section(usage.estimated ? "Estimated context" : "Context used", pct)
      .child(div().child(`${tokens(usage.context)} of ${tokens(usage.window)} tokens`)));
    const turn = section("Last turn");
    const values = [["Input", usage.input], ["Output", usage.output], ["Cache read", usage.cacheRead], ["Cache write", usage.cacheWrite]]
      .filter(([, value]) => Number.isFinite(value) && value >= 0);
    for (const [name, value] of values) turn.child(row(name, String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
    if (!values.length) turn.child(div().child("No usage reported yet."));
    if (Number.isFinite(usage.cost) && usage.cost >= 0) turn.child(row("Estimated cost", "$" + usage.cost.toFixed(4)));
    body.child(turn);
    for (const { key, pct, resetsAt } of limits) {
      const until = countdown(resetsAt);
      body.child(section(key + " limit", pct).when(!!until, v => v.child(div()
        .child(`Resets ${clock(resetsAt, key === "7d")} · ${until}`))));
    }
    if (mcp.length) {
      const servers = section("MCP servers");
      for (const server of mcp) servers.child(row(server.name, server.status));
      body.child(servers);
    }
    return popCard(t, "sdkUsage", view.drawerOn === "sdkUsage", Math.min(w, PW.pop), [body], cx => view.closeMenu(cx, true));
  }
  const c = u.ctx;
  const estimate = u.compact?.pending ? "Checking auto-compact settings…"
    : u.compact && !u.compact.value ? "Auto-compact settings unavailable"
    : c?.left > 0 ? `About ${tokens(c.left)} until auto-compact` : "Auto-compact expected soon";
  if (c) body.child(section("Context used", c.pct)
    .when(Number.isFinite(c.window), v => v.child(div().child(`${tokens(c.used)} of ${tokens(c.window)} tokens`))
      .child(div().child(estimate))
      .when(!!u.compact?.value?.source, col => col.child(div().text_size(TS.meta()).child(
        `${view.machine ? "Remote · " : ""}${u.compact.value.source} · estimate`)))));
  const heading = "5-hour and 7-day limits";
  const action = (id, label, onClick, settings = false) => h_flex().id(id).flex_none().gap(5)
    .text_color(t.accent).cursor_pointer().hover(s => s.underline()).on_click((_e, cx) => onClick(cx))
    .when(settings, h => h.child(icon("settings", 13, t.accent))).child(label);
  const error = view.machine ? null : view.usageError ?? view.p.usage.result?.()?.error;
  const busy = Boolean(view.changingUsage);
  if (view.machine && (!u.on || !u.saved)) {
    body.child(section(heading).child(div().child(!u.on
      ? "Enable usage limits in both layouts to see the remote session’s limits."
      : "Waiting for a status line from " + view.machine + ". Enable usage limits on the agent computer.")));
  } else if (error && !busy) {
    body.child(section(heading).child(div().child(error))
      .child(action("usage-retry", "Retry", cx => view.syncUsage(cx, { retry: true }))));
  } else if (!u.on) {
    body.child(section(heading)
      .when(busy, v => v.child(div().child("Checking usage settings…")))
      .when(!busy, v => v.child(action("usage-settings", "Turn on usage limits",
        cx => u.inLayout ? view.openUsageSettings(cx) : view.syncUsage(cx, { enable: true }), u.inLayout))
        .child(div().child((u.inLayout ? "In Settings > Look. " : "") +
          "This changes Claude Code’s status line setting and keeps your own command."))));
  } else if (!u.five && !u.seven) {
    const message = !u.saved ? "Waiting for Claude Code’s next status line update."
      : u.saved.five || u.saved.seven ? "Limits reset. Waiting for updated usage."
      : "Claude Code didn’t report limits in its latest update.";
    body.child(section(heading).child(div().child(message)));
  } else {
    for (const [title, limit, weekly] of [["5-hour limit", u.five, false], ["7-day limit", u.seven, true]]) {
      if (!limit) continue;
      const until = countdown(limit.resetsAt);
      body.child(section(title, limit.pct).when(!!until, v => v.child(div().child(
        `Resets ${clock(limit.resetsAt, weekly)} · ${until}`))));
    }
  }
  if (u.on && !u.inLayout && !busy && !view.machine) {
    body.child(action("usage-turn-off", "Turn off usage limits", cx => view.syncUsage(cx, { enable: false })));
  }
  return popCard(t, "usage", Boolean(view.usageOn), Math.min(w, PW.pop), [body], cx => view.closeUsage(cx, true));
}

const TASK_KINDS = {
  shell: ["terminal", "Shell"], monitor: ["monitor", "Monitor"], agent: ["bot", "Agent"],
  mcp: ["layers", "MCP"], task: ["circle-dot", "Task"],
};

function taskColors(t) {
  return t.canvas === LOOK.reading.canvas ? K.activity : {
    live: t.accent, unknown: t.working, failed: t.blocked, selected: t.selected,
    card: t.popover, border: t.border, rule: t.border, action: t.accent,
  };
}

function activityButton(view, t, room) {
  const a = view.activity, colors = taskColors(t), failures = a.failed.length;
  const open = view.menu?.kind === "activity";
  const color = a.stale ? colors.unknown : failures ? colors.failed : colors.live;
  const label = a.stale ? "Status unknown" : failures
    ? (a.count ? a.count + " running · " : "") + failures + " failed" : a.label;
  const short = a.stale ? "Unknown" : failures ? (a.count ? a.count + " + " : "") + failures + " failed" : String(a.count);
  const text = room >= 47 + label.length * 6 ? label : short;
  return h_flex().id("bg-toggle").items_center().h(23).px(6).gap(5).flex_none().rounded(5).text_size(12)
    .text_color(color).tooltip("Background tasks · " + label)
    .when(open, h => h.bg(colors.selected))
    .when(!view.dialog, h => h.cursor_pointer().hover(s => s.bg(colors.selected)).on_click((_e, cx) => view.toggleActivity(cx)))
    .child(icon(a.stale || failures ? "circle-alert" : "layers", 14, color))
    .child(text).when(!view.dialog, h => h.child(icon(open ? "chevron-down" : "chevron-up", 11, color)));
}

// Anchor to the top of the editor, not to a fixed line count. This keeps
// even a multi-line draft and its Queue / Steer now buttons unobstructed.
function activityCard(view, t, w) {
  const a = view.activity, c = taskColors(t), width = Math.min(410, w), slim = w < 510;
  const on = view.drawerOn === "activity", tint = a.stale ? c.unknown : a.failed.length ? c.failed : c.live;
  const title = a.stale ? "Unconfirmed" : a.count + " running";
  const rows = v_flex().w_full().gap(5);
  const known = a.details(), missing = a.count - known.length;
  for (const task of [...a.failed, ...known]) {
    const failed = task.status === "failed", ink = failed ? c.failed : c.action;
    const [sym, kind] = TASK_KINDS[task.kind] ?? TASK_KINDS.task;
    const end = failed ? task.ended : Date.now();
    const elapsed = task.started != null && end != null && end >= task.started ? duration(end - task.started) : "";
    rows.child(h_flex().h(36).flex_none().w_full().items_center().gap(8).border_t_1().border_color(c.rule)
      .child(icon(sym, 14, t.muted))
      .when(!slim && !!task.name, h => h.child(div().w(48).text_size(12).text_color(t.muted).child(kind)))
      .child(div().flex_1().min_w(0).truncate().tooltip(task.name || kind).child(task.name || kind))
      .when(!!elapsed && width > 310, h => h.child(div().font_family(MONO()).text_size(12).text_color(t.muted).child(elapsed)))
      .child(icon(failed ? "circle-x" : "circle-dot", 12, ink))
      .child(div().text_size(12).text_color(ink).child(failed ? "Failed" : "Running")));
  }
  if (a.stale || missing > 0) {
    const summary = a.stale ? "Waiting for a fresh update" : !known.length ? a.label :
      missing + (missing === 1 ? " other task" : " other tasks");
    const hint = a.stale ? "Last seen on " + view.addr + " · " + a.count + " running" : "Only the total is available.";
    rows.child(h_flex().w_full().gap(9).min_h(37).items_center()
      .child(icon(a.stale ? "refresh-cw" : "layers", 14, tint))
      .child(div().flex_1().min_w(0).font_weight(500).child(summary)))
      .child(div().text_color(t.muted).text_size(12).child(hint));
  }
  const card = v_flex().id("pop-activity").relative().top(on ? 0 : M.rise).opacity(on ? 1 : 0)
    .transition("opacity", M.fade).spring("top", M.pop)
    .w(width).bg(c.card).border_1().border_color(c.border).rounded(9).px(13).pt(10).pb(8).shadow_lg().gap(5)
    .text_size(13).text_color(t.foreground)
    .on_mouse_down_out((_e, cx) => view.closeMenu(cx, true))
    .child(h_flex().w_full().items_center().gap(8).h(22)
      .child(icon("layers", 15, c.action)).child(div().font_weight(600).child("Background tasks"))
      .child(div().flex_1().min_w(0).text_color(tint).text_size(12).truncate().child(title))
      .child(div().id("bg-close").p(3).cursor_pointer().tooltip("Close (Esc)").on_click((_e, cx) => view.closeMenu(cx))
        .child(icon("x", 14, t.muted))))
    .child(div().id("bg-list").w_full().max_h(Math.max(46, Math.min(266, view.H * 0.45)))
      .overflow_y_scrollbar().child(rows))
    .child(h_flex().items_center().gap(7).w_full().pt(6).pb(1).border_t_1().border_color(c.rule).text_size(12)
      .child(icon("terminal", 13, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(view.addr).child(view.addr))
      .when(!a.stale, h => h.child(h_flex().id("bg-terminal").gap(6).items_center().text_color(c.action)
        .cursor_pointer().hover(s => s.underline()).on_click((_e, cx) => {
          if (a !== view.activity || !view.sourceReady()) return;
          view.closeMenu(cx);
          view.toTerminal();
        }).child("View terminal").child(icon("arrow-up", 12, c.action)))));
  return div().absolute().top(0).left(slim ? 0 : Math.min(173, w - width))
    .child(withCard("activity", div().size(1), div().pb(7).child(card)));
}

function nativeControls(view, t, w, chip) {
  const menu = view.menu;
  if (menu?.kind !== "nativeControls") return chip;
  const idle = !view.sending && !view.sdkData.nativeWait && !view.sdkData.queue?.length &&
    ["idle", "done"].includes(view.status);
  const list = v_flex().id("native-options").w_full().max_h(Math.max(110, Math.min(385, view.H * 0.55)))
    .overflow_y_scrollbar().gap(1).text_size(TS.meta()).text_color(t.foreground);
  for (const [index, item] of menu.items.entries()) {
    const enabled = idle || !item.name;
    list.child(h_flex().id("native-" + (item.name || "input")).h(30).flex_none().items_center().px(8).rounded(R.sm)
      .when(menu.at === index, el => el.bg(t.hover))
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
        if (view.menu !== menu || view.sdkData?.session !== menu.session) return;
        view.closeMenu(cx);
        view.openClaudePanel(cx, item.name);
      }))
      .when(!enabled, el => el.opacity(0.5).tooltip("Available after the current turn"))
      .child(div().flex_1().min_w(0).truncate().child(item.description))
      .child(div().text_color(t.muted).child(item.name ? "/" + item.name : "Shift+Tab · mode")));
  }
  return withCard("nativeControls", chip, popCard(t, "nativeControls", view.drawerOn === "nativeControls",
    Math.min(288, w), [list], cx => view.closeMenu(cx, true)), w > fs(540));
}

function sdkActivity(view, t, w, info) {
  const menu = view.menu, c = taskColors(t);
  const failed = info.tasks.filter(task => task.status === "failed").length;
  const tint = failed ? c.failed : info.running ? c.live : t.muted;
  const caption = info.running ? info.running + " running" : failed ? failed + " failed" : "Tasks";
  const button = h_flex().id("sdk-tasks").items_center().h(23).px(5).gap(5).flex_none().rounded(5).text_size(TS.meta())
    .text_color(tint).tooltip((view.sdkData.harness === "cli" ? "Last reported by Claude · " : "Background tasks · ") + caption).cursor_pointer().hover(h => h.bg(c.selected))
    .on_click((_e, cx) => openSDK(view, "sdkTasks", cx))
    .child(icon(failed ? "circle-alert" : "layers", 14, tint))
    .when(w > fs(260), h => h.child(w < fs(370) && info.running ? String(info.running) : caption));
  if (menu?.kind !== "sdkTasks") return button;
  const list = v_flex().id("sdk-tasks-list").w_full().max_h(Math.max(56, Math.min(320, view.H * 0.45)))
    .overflow_y_scrollbar().px(9).gap(5).text_size(TS.meta()).text_color(t.foreground)
    .child(div().py(6).font_weight(600).child("Background tasks"))
    .when(!info.tasks.length, v => v.child(div().text_color(t.muted).pb(5).child("No active tasks.")));
  for (const [i, task] of info.tasks.entries()) {
    list.child(v_flex().w_full().flex_none().py(6).gap(4).border_t_1().border_color(c.rule)
      .child(h_flex().w_full().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().tooltip(task.description).child(task.description))
        .child(div().text_color(task.running ? c.live : task.status === "failed" ? c.failed : t.muted).child(task.status))
        .when(task.running && view.sdkData.harness !== "cli" && !view.sending && !view.sdkData.approval && !view.sdkData.locked,
          h => h.child(div().id("sdk-stop-task-" + i).p(4).rounded(R.xs).cursor_pointer().hover(s => s.bg(c.selected))
            .tooltip("Stop this task").on_click((_e, cx) => sdkStopTask(view, menu, task, cx))
            .child(icon("square", 12, t.muted)))))
      .when(!!task.summary, v => v.child(div().text_color(t.muted).child(task.summary))));
  }
  if (view.sdkData.harness === "cli") list.child(h_flex().id("native-tasks").items_center().gap(6).py(8)
    .text_color(t.accent).cursor_pointer().hover(s => s.underline())
    .on_click((_e, cx) => {
      if (view.menu !== menu || view.sdkData?.session !== menu.session) return;
      view.closeMenu(cx);
      view.openClaudePanel(cx, "tasks");
    })
    .child(icon("layers", 13)).child("Manage in Claude Code"));
  const card = popCard(t, "sdkTasks", view.drawerOn === "sdkTasks", Math.min(390, w), [list], cx => view.closeMenu(cx, true));
  return withCard("sdkTasks", button, card);
}

// Native dialogs stay in Claude Code. Opening the actual terminal is always
// an explicit action, including after a failed connection or a declined send.
export function sdkTerminalPrompt(view, t, w) {
  const data = view.sdkData, prompt = view.sdkPrompt;
  const cli = data?.harness === "cli";
  if (!cli && !(view.machine && view.readError)) return null;
  const waiting = view.readError || data?.nativeWait || (data?.nativePanel && "Continue in the Claude panel.") || (data?.locked && "Check Claude Code in the terminal.");
  const message = waiting || prompt?.message || (data?.notice !== view.sdkDismissed && data?.notice);
  if (!message) return null;
  const narrow = w < fs(prompt?.restore ? 530 : 396);
  const tone = waiting ? t.working : t.accent;
  const active = () => view.sdkData?.session === data?.session;
  const actions = h_flex().items_center().gap(6).flex_none().flex_wrap().when(narrow, h => h.w_full())
    .when(!!prompt?.restore && !view.readError, h => h.child(h_flex().id("sdk-restore-draft").px(8).h(26)
      .rounded(R.sm).border_1().border_color(t.input).items_center().cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip("Return the unsent message to your draft").on_click((_e, cx) => {
        if (active() && view.sdkPrompt === prompt && view.sourceReady()) {
          view.sdkPrompt = null;
          view.restore({ text: prompt.restore, images: prompt.restoreImages ?? [] }, cx);
          cx.notify();
        }
      }).child("Restore draft")))
    .child(h_flex().id("sdk-open-terminal").items_center().h(26).px(9).gap(6).rounded(R.sm)
      .bg("#9bc1ff").text_color("#101823").font_weight(600).cursor_pointer().hover(s => s.opacity(0.88))
      .tooltip("Continue in " + view.addr).on_click((_e, cx) => {
        if (!active()) return;
        if (cli && (!data.locked || data.starting) && !view.readError) view.openClaudePanel(cx);
        else view.toTerminal();
      })
      .child(icon("terminal", 14, "#101823")).child(cli && (!data.locked || data.starting) && !view.readError ? "Review here" : "Open terminal"))
    .when(!waiting, h => h.child(div().id("sdk-prompt-dismiss").p(4).rounded(R.xs).cursor_pointer()
      .tooltip("Dismiss").hover(s => s.bg(t.hover)).on_click((_e, cx) => {
        if (active() && view.sdkPrompt === prompt) { view.sdkPrompt = null; view.sdkDismissed = data.notice; cx.notify(); }
      }).child(icon("x", 14, t.muted))));
  const copy = h_flex().items_center().gap(7).min_w(0).when(!narrow, h => h.flex_1()).when(narrow, h => h.w_full())
    .child(icon(waiting ? "circle-alert" : "terminal", 15, tone))
    .child(div().flex_1().min_w(0).line_height(lh(19)).child(message));
  return (narrow ? v_flex() : h_flex().items_center()).w_full().px(10).py(7).gap(8)
    .border_l_2().border_color(tone).rounded(R.sm).bg(t.messageBubble).text_color(t.foreground)
    .text_size(TS.meta()).child(copy).child(actions);
}

/** A single status line under the prompt. Split panes keep a full row for the destination. */
function statusLine(view, t, w, ready) {
  const sdk = view.p.sdk, cli = sdk && view.sdkData?.harness === "cli";
  const info = sdk && view.sdkData?.controls ? sdkStatus(view) : null;
  const activity = info ? info.tasks.length > 0 || view.menu?.kind === "sdkTasks" : view.activity?.visible;
  const selection = Boolean(view.selection?.text?.trim());
  const usage = info ? { sdk: info, ctx: info.pct == null ? null : { pct: info.pct }, chip: info.limits[0] }
    : sdk ? {} : usageOf(view);
  const { ctx, chip } = usage;
  const extra = activity && chip ? 58 : 0;
  // Split panes put the identity on a separate row. Account for the SDK
  // badge, quota and background task count before collapsing model text.
  const left = 180 + (activity ? 78 : 0) + (selection ? 116 : 0);
  const right = (cli ? 256 : view.sdkData?.offline ? 260 : 216) + (chip && ctx ? 54 : 0);
  const narrow = info ? w < fs(left + right) : w < fs(activity ? (selection ? 620 : 525) + extra : 480);
  const line = info || view.modelState();
  const model = line.model || "Model";
  const modelLabel = line.effort ? `${model} · ${effortName(line.effort)}` : model;
  const mode = info?.mode ?? view.modeNow();
  const [modeLabel, modeIcon] = Object.hasOwn(MODES, mode) ? MODES[mode] : MODES.default;
  const modeColor = mode === "default" ? t.muted : mode === "plan" ? t.accent : t.working;
  const labels = 28 + Math.min(140, modelLabel.length * 7) + (mode === "default" ? 0 : modeLabel.length * 7 + 4);
  const compact = info ? w < fs(right + (narrow ? 0 : left) + labels)
    : w < fs(activity && selection ? 875 + extra : 720 + extra);
  // Leave the host and status readable before spending spare width on the breakdown.
  const controlsWidth = (compact ? 212 : 262 + Math.min(140, modelLabel.length * 7)) + extra;
  const room = w - (narrow ? 0 : controlsWidth + (selection ? 116 : 0))
    - 150 - Math.min(view.addr.length * 8, 105);
  const status = !ready ? (view.gone ? "Exited" : "Read only")
    : cli && (view.sdkData.locked || view.sdkData.nativeWait) ? "Needs you"
    : view.editing ? "Editing queue"
    : cli && view.status === "working" && view.sdkData.turns?.at(-1)?.stop ? "Stopping"
    : cli && view.status === "working" && view.sdkData.turns?.at(-1)?.stagedAt ? "Sending"
    : view.status === "working" ? "Working"
    : view.status === "blocked" ? "Needs you" : view.status === "error" ? "Error"
    : view.status === "done" ? "Replied" : "Ready";
  const identity = h_flex().flex_1().min_w(0).gap(7).items_center().text_size(TS.meta()).text_color(t.muted)
    .child(svg("mods/timeline-terminal-chat/spark.svg").size(14).flex_none().text_color("#ed956e"))
    .child(div().flex_none().font_weight(600).text_color(t.foreground).child(view.p.name))
    .child(div().id("console-destination").min_w(0).max_w(Math.min(w * 0.32, fs(activity ? 105 : 170))).font_family(MONO()).truncate()
      .tooltip(view.addr).child(view.addr))
    .child(div().flex_none().text_color(t.dim).child("/"))
    .child(div().id("console-state").when(!activity, d => d.flex_1()).min_w(0).truncate().tooltip(status)
      .text_color(!ready || status === "Needs you" ? t.working : view.status === "error" ? t.blocked : t.muted).child(status))
    .when(activity, h => h.child(info ? sdkActivity(view, t, w, info) : activityButton(view, t, room)).child(div().flex_1().min_w(0)));
  const button = (id, tip, action, enabled = true) => h_flex().id(id).h(24).px(compact ? 4 : 6).gap(4).flex_none()
    .items_center().rounded(R.xs).text_size(TS.meta()).text_color(t.muted).tooltip(tip)
    .when(enabled, (h) => h.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.bg(t.selected))
      .on_click((_e, cx) => action(cx)))
    .when(!enabled, (h) => h.opacity(0.5));
  const hasUsage = !cli || (info && (info.mcp.length || info.limits.length || Object.values(info.usage).some(Number.isFinite)));
  const usageButton = (sdk && !info) || !hasUsage ? null : button(info ? "sdk-usage" : "ctx", info ? "Context, token usage and MCP servers" : "Context and usage limits",
    cx => info ? openSDK(view, "sdkUsage", cx) : view.toggleUsage(cx))
    .when(!!ctx && (!chip || w >= fs(280)), h => h.child(div().text_color(usageColor(t, ctx.pct, t.muted)).child(`${ctx.pct}%`)))
    .when(!!ctx && !!chip && w >= fs(280), h => h.child(div().w(1).h(12).mx(3).bg(t.input)))
    .when(!!chip, h => h.child(div().text_color(usageColor(t, chip.pct, t.muted)).child(`${chip.label ?? chip.key} ${chip.pct}%`)))
    .when(!ctx && !chip, h => h.child("Usage"));
  const change = info ? sdkCanChange(view) : ready;
  const session = view.sdkData?.session;
  const panel = (cx, kind) => {
    if (!session || session !== view.sdkData?.session) return;
    if ((view.sdkData.locked && !view.sdkData.starting) || view.readError) view.toTerminal();
    else view.openClaudePanel(cx, kind);
  };
  const controls = h_flex().gap(2).items_center().flex_none()
    .when(info && narrow, h => h.max_w(w).flex_wrap())
    .when(cli, h => h.child(nativeControls(view, t, w, button("sdk-terminal", "Claude controls · Live input · Skills", cx =>
      !ready || view.sdkData.nativeWait || !view.sdkData.controls?.panels?.length ? panel(cx) : openSDK(view, "nativeControls", cx))
      .child(icon("panel-bottom", 14, t.accent)).when(!compact || w >= fs(420), b => b.child("Controls")))))
    .when(sdk && !cli, h => h.child(div().px(5).text_size(TS.meta()).text_color(t.muted)
      .child((view.sdkData?.offline ? "SDK · Offline" : "SDK") + (!info && !compact ? " · Haiku · Low" : ""))))
    .when(!sdk || view.sdkData?.pictures, h => h.child(button("attach", sdk ? "Attach PNG or JPEG pictures" + (view.machine ? " to " + view.machine : "") + " (4 MiB total)" + (cli ? ". Claude uses Read for attached images and may ask for permission." : "") : view.machine ? "Upload files or pictures to " + view.machine : "Attach files or pictures", (cx) => view.attach(cx), ready && !view.uploading).child(icon("paperclip", 14))))
    .when(!sdk || !!info, h => h.child(withCard("model", button(info ? "sdk-model" : "model", cli ? "Model and last reported effort · " + modelLabel : `Model and effort · ${modelLabel}`,
      cx => cli ? panel(cx, "model") : info ? openSDK(view, "model", cx) : view.openPick("model", cx), cli || (change && (!info || info.hasModel)))
      .when(compact, (h) => h.child(icon("bot", 14)))
      .when(!compact, (h) => h.child(div().max_w(fs(140)).truncate().child(modelLabel)).child(icon("chevron-down", 11))),
      ready && view.menu?.kind === "model" ? pickMenu(view, t) : null, !info || !narrow))
    .child(withCard("mode", button(info ? "sdk-mode" : "mode", cli ? "Manage permissions in Claude Code" : `${modeLabel} · Shift+Tab for next mode`,
      cx => cli ? panel(cx, "permissions") : info ? openSDK(view, "mode", cx) : view.openMode(cx), cli || (change && (!info || info.hasMode)))
      .child(icon(modeIcon, 14, modeColor)).when(!compact && mode !== "default", (h) => h.child(div().text_color(modeColor).child(modeLabel))),
      ready && view.menu?.kind === "mode" ? modeMenu(view, t) : null, !info || !narrow))
    .when(!!usageButton, h => h.child(withCard("ctx", usageButton, (info ? view.menu?.kind === "sdkUsage" : view.usageOpen) ? usageCard(view, t, w, usage) : null, !info || !narrow))))
    .child(button("search", "Search this conversation (Ctrl+F)", cx => view.openSearch(cx), ready).child(icon("search", 14)))
    .when(!sdk || view.sdkData?.files || view.sdkData?.shell || view.sdkData?.develop || view.sdkData?.nativeId, h => h.child(button("quiet", view.quiet ? "Show tools" : "Hide tools", (cx) => view.toggleQuiet(cx))
      .when(view.quiet, (h) => h.bg(t.selected)).child(icon(view.quiet ? "eye-off" : "eye", 14, view.quiet ? t.accent : t.muted))))
    .child(withCard("reading", button("reading", "Reading settings", cx => openReading(view, cx))
      .when(view.menu?.kind === "reading", h => h.bg(t.selected)).child(icon("settings", 14)),
      view.menu?.kind === "reading" ? readingCard(view, t, w, popCard) : null, true));
  const actions = h_flex().flex_none().gap(4).items_center()
    .when(selection, (h) => h.child(button("quote-selection", "Quote selection", (cx) => view.quoteSelection(cx))
      .bg("#a8c8ff").text_color("#141722").hover((s) => s.bg("#bdd5ff").text_color("#141722")).active((s) => s.bg("#93b9ff"))
      .child(narrow ? "Quote" : "Quote selection")));
  const row = h_flex().w_full().min_h(24).px(5).gap(6).items_center();
  return narrow
    ? v_flex().w_full().pt(4).child(row.child(identity))
      .child(h_flex().w_full().items_center().flex_wrap().justify_between().child(controls).when(selection, h => h.child(actions)))
    : row.pt(6).child(identity).child(controls).when(selection, h => h.child(actions));
}

// Keep motion out of the layout measurements. Start new controls together
// on the next frame, without replaying a restored draft on a session switch.
export function preparePanels(view, cx, latest, queuedCount) {
  const prev = view.panels?.scope === view.scope ? view.panels : null;
  const visible = { latest, quote: !!view.excerpt, preview: !!view.excerpt?.open, queue: queuedCount > 0 };
  if (prev && Object.keys(visible).every(key => visible[key] === prev.visible[key])) return;
  const state = view.panels = { scope: view.scope, visible, entering: new Set() };
  if (!prev) return;
  for (const key of Object.keys(visible)) {
    if (visible[key] && (!prev.visible[key] || prev.entering.has(key))) state.entering.add(key);
  }
  if (state.entering.size) cx.timer.after(16, cx => {
    if (state !== view.panels || state.scope !== view.scope) return;
    state.entering.clear();
    cx.notify();
  });
}

function panel(view, key, el) {
  const on = !view.panels?.entering.has(key);
  return el.id("panel-" + key).relative().top(on ? 0 : M.rise).opacity(on ? 1 : 0)
    .spring("top", M.pop).transition("opacity", M.fade);
}

export function endButton(view, t, w) {
  const compact = w < 220;
  const button = h_flex().h(28).px(compact ? 8 : 12).gap(6).items_center().rounded(R.full)
    .bg(t.raised).border_1().border_color(t.input).shadow_lg().text_size(TS.meta()).text_color(t.foreground)
    .cursor_pointer().tooltip("Scroll to end").hover(s => s.bg(t.popover)).active(s => s.bg(t.selected))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); view.goLatest(cx); })
    .child(icon("chevron-down", 14))
    .when(!compact, h => h.child("Scroll to end"))
    .when(view.fresh > 0, h => h.child(div().text_color(t.muted).child(`${compact ? "" : "· "}${view.fresh} new`)));
  return h_flex().w_full().absolute().bottom(7).justify_center().child(panel(view, "latest", button));
}

/** The source stays visible even when the native editor scrolls. */
function quoteBar(view, t) {
  const quote = view.excerpt;
  const preview = quote.text.trim().replace(/\s+/g, " ");
  return v_flex().w_full().flex_none().border_l_2().border_color(t.accent).bg(t.hover).px(8).py(3)
    .child(h_flex().w_full().gap(6)
      .child(h_flex().id("quote-preview").flex_1().min_w(0).h(22).gap(7).cursor_pointer().text_size(TS.meta())
        .text_color(t.muted).hover(s => s.text_color(t.foreground)).tooltip(quote.open ? "Collapse quote" : "Review quote")
        .on_click((_e, cx) => { view.excerpt = { ...quote, open: !quote.open }; cx.notify(); })
        .child(svg("mods/timeline-terminal-chat/quote.svg").size(13).flex_none())
        .child(div().flex_none().text_color(t.accent).max_w(Math.max(64, view.mw * 0.45)).truncate().child(quote.source))
        .child(div().flex_1().min_w(0).truncate().child(quote.open ? "" : preview))
        .child(icon(quote.open ? "chevron-up" : "chevron-down", 12)))
      .child(div().id("quote-close").flex_none().cursor_pointer().p(3).rounded(4).text_color(t.muted).tooltip("Remove quote")
        .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => {
          view.excerpt = null; view.note = null; view.focusInput(); cx.notify();
        }).child(icon("x", 14))))
    .when(!!quote.open, v => v.child(panel(view, "preview", div()).max_h(Math.max(60, view.H * 0.19))
      .overflow_y_scrollbar().text_size(TS.ui()).line_height(lh(20)).font_family(MONO()).text_color(t.messageText)
      .child(quote.text)));
}

// Queue stays local until the terminal is ready. Steer writes to the existing
// prompt now. Its transcript may arrive later, at the agent's next step.
function workingActions(view, t, w, enabled) {
  const keyLabels = w >= fs(350);
  const command = !view.excerpt && /^[!/]/.test(view.text().trimStart());
  const button = steer => {
    const on = enabled && !view.held() && (!steer || (view.p.sdk ? sdkCanSteer(view)
      : view.canSteer({ text: view.excerpt ? "> " : view.text(), images: view.images })));
    const hint = steer ? "Ctrl+Enter" : "Enter";
    const label = steer ? "Steer now" : "Queue";
    const tip = steer
      ? view.p.sdk && (view.images.length || view.excerpt || command) ? "Only plain text can steer this turn"
        : command ? "Commands wait until the terminal is ready" : `Send now · ${view.p.name} can read it at the next step (${hint})`
      : `Wait for ${view.p.name} to finish this turn (${hint})`;
    const bg = steer ? "#91b6ff1c" : "#a4c5ff";
    const fg = steer ? t.accent : "#141925";
    return h_flex().id(steer ? "steer-now" : "queue-message").flex_none().h(29).rounded(6)
      .px(w > 300 ? 8 : 5).gap(6).text_size(TS.meta()).tooltip(tip)
      .text_color(on ? fg : t.muted).bg(on ? bg : t.hover)
      .when(on, h => h.cursor_pointer().hover(s => s.bg(steer ? "#91b6ff30" : "#bbd5ff"))
        .active(s => s.opacity(0.76)).on_click((_e, cx) => {
          if (steer && view.p.sdk && !sdkCanSteer(view)) return;
          if (view.status === "working" && !view.held() && !view.editing) view.submit(cx, { steer });
        }))
      .when(w >= 300, h => h.child(icon(steer ? "corner-up-right" : "list-plus", 13)))
      .child(div().font_weight(600).child(label))
      .when(keyLabels, h => h.child(div().text_size(TS.tiny()).opacity(0.82).child(hint)));
  };
  return h_flex().gap(6).flex_none().child(button(true)).child(button(false));
}

/** The terminal prompt. The editor owns its caret, multi-line growth, IME and inline tokens. */
export function composer(view, t, w) {
  const ready = view.sourceReady();
  const working = view.status === "working" || Boolean(view.p.sdk && view.sdkData?.approval);
  const editing = view.editing != null;
  const answering = !editing && view.status === "blocked" && view.askPending;
  const draft = view.text();
  const sdkQueue = view.p.sdk && view.status === "working" && !view.sdkData?.turns?.at(-1)?.stop &&
    !view.sdkData?.queuePaused && (view.sdkData?.queue?.length ?? 6) < 6;
  const enabled = ready && !(view.p.sdk && (view.sending || view.sdkData?.configuring || view.sdkData?.nativePanel || ((working || view.sdkData?.nativeWait) && !sdkQueue) || view.sdkData?.locked || view.sdkData?.queuePaused)) && !view.askSubmitting && (answering || !!view.excerpt || Boolean(draft.trim()) || view.images.length > 0);
  const choices = (!view.p.sdk || (sdkQueue && !view.sdkData?.nativeWait && !view.sdkData.turns?.at(-1)?.stagedAt &&
    (view.sdkData?.remoteV2 || (!view.machine && !view.sdkData?.remoteText)) && view.sdkData?.controls?.steer === true))
    && working && !editing && ready && !view.held();
  const inline = w >= fs(view.p.sdk ? 580 : 680);
  const sendIcon = sdkQueue ? "list-plus" : editing ? "check" : "arrow-up";
  const tip = sdkQueue ? "Queue after this turn (Enter)" : view.p.sdk && working ? "Wait for this turn to end" : !ready ? "Waiting for the terminal" : editing ? "Save queued message (Enter)" : working
    ? "Queue (Enter) · Steer now (Ctrl+Enter)"
    : answering ? "Submit answer (Enter)" : "Send (Enter)";
  const send = div().id("send").size(29).flex_none().rounded(R.sm).flex().items_center().justify_center()
    .bg(enabled ? "#97bcff" : "#34343a").tooltip(tip)
    .when(enabled, (b) => b.cursor_pointer().hover((s) => s.opacity(0.9)).active((s) => s.opacity(0.7))
      .on_click((e, cx) => view.submit(cx, { steer: Boolean(e?.modifiers?.control || e?.modifiers?.platform) })))
    .child(view.sending ? spinnerIcon(14, enabled ? "#13141a" : "#d6d6dd") : icon(sendIcon, 14, enabled ? "#13141a" : "#d6d6dd"));
  const stop = div().id("stop").size(29).flex_none().rounded(R.sm).bg(t.raised).flex().items_center().justify_center().cursor_pointer()
    .hover((s) => s.bg(t.selected)).active((s) => s.opacity(0.72)).tooltip("Stop (Esc)")
    .on_click((_e, cx) => view.stopTurn(cx)).child(div().size(9).rounded(1.5).bg(t.foreground));
  const editor = view.slash
    ? Input.new(view.single)
    : Textarea.new(view.input).token(imageToken(view, t)).on_token_click((e, cx) => {
        if (isFileToken(e.token)) { view.removeFile(e.token.id, cx); return; }
        const i = view.images.indexOf(e.token.text); if (i >= 0) view.previewDraft(i, cx);
      });
  const focused = view.inputFocused || view.slash;
  // Programmatic edits (quote, recall, queue edit) can leave native auto-grow
  // at its one-line minimum until the next key. Show explicit lines right away.
  const { family, weight } = messageFont(draft, view.reading);
  const content = view.slash ? null : view.input.content();
  const rows = content ? content.text.split("\n", 8).length : 1;
  // Keep the 16 px inline tokens clear of adjacent lines at tight spacing.
  const line = content?.tokens?.length ? Math.max(20, view.reading.line) : view.reading.line;
  const firstLine = Math.max(29, line);
  const editorMin = Math.min(line * rows, Math.max(firstLine, view.H * 0.36));
  return v_flex().w_full().flex_none().relative()
    .when(!!view.excerpt, v => v.child(panel(view, "quote", quoteBar(view, t))))
    .when(!!view.pictureOffer, v => v.child(offerRow(view, t, view.pictureOffer)))
    .when(view.images.length > 0, (v) => v.child(attachRow(view, t, w).pb(6)))
    .when(view.editing != null, (v) => v.child(h_flex().px(11).py(6).gap(6).text_size(TS.meta()).text_color(t.muted)
      .child(icon("pencil", 12)).child("Enter to save ·")
      .child(div().id("edit-cancel").text_color(t.foreground).underline().cursor_pointer().on_click((_e, cx) => view.cancelEdit(cx)).child("Cancel"))))
    .child(h_flex().w_full().min_h(Math.max(45, editorMin + 16)).items_start().pl(11).pr(6).py(7).gap(10)
      .border_t_1().border_b_1().border_color(focused ? "#6ea0f5a6" : K.lineStrong)
      .when(focused, (h) => h.bg("#ffffff03"))
      .child(div().id("prompt-symbol").h(firstLine).flex_none().flex().items_center().font_family(MONO()).font_weight(600)
        .text_size(fs(17)).text_color("#8fb6ff").cursor_text().on_click(() => view.focusInput()).child("❯"))
      .child(v_flex().id("prompt-editor").relative().flex_1().min_w(0).min_h(Math.max(29, editorMin)).justify_center()
        .when(content?.text === "" && view.placeholderNow() !== "idle", b => b.tooltip(placeholders(view.p.name)[view.placeholderNow()]))
        .child(editor.w_full().min_h(editorMin).font_family(family).font_weight(weight)
          .text_size(view.reading.size).line_height(`${line}px`).text_color(t.foreground)))
      .child(h_flex().flex_none().h(firstLine).items_center().gap(6)
        .when(working && ready && !editing && !view.sdkData?.nativeWait && !view.sdkData?.locked && !view.sdkData?.turns?.at(-1)?.stop, h => h.child(stop))
        .when(choices && inline, h => h.child(workingActions(view, t, w, enabled)))
        .when(!choices, h => h.child(send))))
    .when(choices && !inline, v => v.child(h_flex().w_full().pt(6).pr(4).justify_end().child(workingActions(view, t, w, enabled))))
    .child(statusLine(view, t, w, ready))
    .when(view.menu?.kind === "activity" && view.activity?.visible, v => v.child(activityCard(view, t, w)));
}

/** The permission waiting on a tool, as that tool's line in the timeline (T3): what it will
 *  run or change, why, and the options Claude Code offers (read from its screen), with keys. */
export function approval(view, t, w) {
  const x = view.pendingTool, d = view.dialog;
  if (!d) return null;
  const known = Boolean(x) && view.dialogKind === "permission";
  const verb = !known ? (d.title ?? `${view.p.name} asks`) : x.kind === "command" ? "Run a command" : x.kind === "edit" ? `${x.verb === "Wrote" ? "Create" : "Edit"} ${x.target}` : `${x.verb} ${x.target ?? ""}`;
  const text = known ? (x.kind === "command" ? String(x.input.command ?? "") : "") : d.detail;
  const why = known ? (x.input.description ?? d.description ?? "") : d.description || d.question || "";
  const ready = Date.now() - view.dialogAt >= 400;
  const btn = (o, i) => h_flex().id(`ap-${o.n}`).h(28).px(10).gap(6).items_center().rounded(R.sm).border_1().text_size(TS.meta())
    .border_color(i === 0 ? t.accent : t.input).bg(i === 0 ? t.accent : "#00000000").text_color(i === 0 ? "#ffffff" : t.foreground)
    .when(ready, (b) => b.cursor_pointer().hover((s) => s.opacity(0.88))).when(!ready, (b) => b.opacity(0.6))
    .tooltip(o.label).on_click((_e, cx) => view.answerOption(o.n, cx))
    .child(div().px(4).rounded(R.xs).border_1().border_color(K.lineStrong).text_size(TS.tiny()).child(String(o.n))).child(view.p.screen.optionLabel(o));
  const diff = known && x.kind === "edit" && x.diff?.total ? x.diff.lines.slice(0, 14) : null;
  return v_flex().w(w).pt(2).pb(14)
    .child(h_flex().min_h(24).gap(6).items_center().text_size(TS.body())
      .child(div().w(24).flex().justify_center().child(icon(known ? x.icon : "shield-alert", 16, t.working)))
      .child(div().min_w(0).truncate().text_color(t.foreground).child(verb)))
    .when(Boolean(text), (v) => v.child(div().id("approval-command").min_w(0).max_h(Math.max(72, view.H * 0.23)).overflow_y_scrollbar().ml(30).mt(4).px(10).py(8).rounded(8).border_1().border_color(t.border).bg(C.code)
      .font_family(MONO()).text_size(TS.meta()).line_height(lh(20)).text_color(t.foreground).child(String(text).split("\n").slice(0, 8).join("\n"))))
    .when(Boolean(diff), (v) => v.child(v_flex().id("approval-diff").min_w(0).max_h(Math.max(72, view.H * 0.28)).overflow_y_scrollbar().ml(30).mt(4).rounded(8).border_1().border_color(t.border)
      .children(diff.map((l) => div().w_full().flex_none().px(10).font_family(MONO()).text_size(TS.meta()).line_height(lh(20)).min_w(0)
        .when(l[0] === "+", (e) => e.bg(C.addBg).text_color(C.addFg)).when(l[0] === "-", (e) => e.bg(C.delBg).text_color(C.delFg))
        .when(l[0] !== "+" && l[0] !== "-", (e) => e.text_color(C.diffFg)).child(l || " ")))))
    .when(Boolean(why), (v) => v.child(div().ml(30).mt(6).text_size(TS.meta()).text_color(t.muted).child(why)))
    .child(h_flex().ml(30).mt(8).gap(8).flex_wrap().items_center().text_size(TS.meta())
      .child(h_flex().gap(5).items_center().mr(4).text_color(t.working).child(icon("shield-alert", 12, t.working)).child("Waiting for approval"))
      .children(d.options.map(btn))
      .child(div().id("ap-term").size(28).rounded(R.sm).border_1().border_color(t.input).flex().items_center().justify_center().cursor_pointer()
        .hover((s) => s.bg(t.raised)).tooltip("Answer in the terminal").on_click((_e, cx) => view.toTerminal(cx)).child(icon("terminal", 12, t.foreground))));
}

/** The plan Claude proposes (ExitPlanMode): a card, folded when long, then the choices. */
export function planCard(view, t, w) {
  const x = view.pendingTool, d = view.dialog;
  if (!x || !d) return null;
  const lines = String(x.input.plan ?? "").split("\n");
  const open = view.open.has(`plan:${x.id}`);
  const long = lines.length > 14;
  const shown = open || !long ? lines.slice(0, 200) : lines.slice(0, 12);
  const btn = (o, i) => h_flex().id(`pl-${o.n}`).h(28).px(10).gap(6).items_center().rounded(R.sm).border_1().text_size(TS.meta())
    .border_color(i === 0 ? t.accent : t.input).bg(i === 0 ? t.accent : "#00000000").text_color(i === 0 ? "#ffffff" : t.foreground)
    .cursor_pointer().hover((s) => s.opacity(0.88)).tooltip(o.label).on_click((_e, cx) => view.answerOption(o.n, cx))
    .child(div().px(4).rounded(R.xs).border_1().border_color(K.lineStrong).text_size(TS.tiny()).child(String(o.n))).child(o.label.length > 48 ? o.label.slice(0, 47) + "…" : o.label);
  return v_flex().w(w).pb(14).gap(4)
    .child(v_flex().w_full().rounded(R.md).border_1().border_color(K.lineStrong).bg(t.surface).px(20).py(18)
      .child(h_flex().gap(8).items_center().text_size(TS.body()).font_weight(500).child(icon("list-todo", 14, t.muted)).child("Plan"))
      .child(div().id("plan-body").mt(12).max_h(open ? 420 : 300).overflow_y_scroll()
        .child(markdown(`plan-${x.id}-${open ? 1 : 0}`, shown.join("\n"), t.surface).w_full().text_size(TS.body()).line_height(lh(22.75)).text_color(t.messageText)))
      .when(long, (v) => v.child(h_flex().mt(8).justify_center().child(h_flex().id("plan-more").h(28).px(10).gap(6).items_center().rounded(R.sm)
        .border_1().border_color(t.input).text_size(TS.meta()).cursor_pointer().hover((s) => s.bg(t.raised))
        .on_click((_e, cx) => { if (open) view.open.delete(`plan:${x.id}`); else view.open.add(`plan:${x.id}`); cx.notify(); })
        .child(open ? "Fold plan" : "Expand plan").child(icon(open ? "chevron-up" : "chevron-down", 12))))))
    .child(h_flex().mt(4).gap(8).flex_wrap().items_center().text_size(TS.meta())
      .child(h_flex().gap(5).items_center().mr(4).text_color(t.working).child(icon("shield-alert", 12, t.working)).child(d.question ?? "Go ahead with this plan?"))
      .children(d.options.map(btn)));
}

/** One compact row per pending message. Keep actions beside the message they affect. */
export function queued(view, t, w, q = view.queue()) {
  if (!q.length) return null;
  const all = view.open.has("queue:all");
  const shown = all ? q : q.slice(0, 2);
  const narrow = w < 420;
  const action = (id, label, symbol, click, primary = false) => h_flex().id(id).h(23).flex_none().gap(4)
    .px(5).rounded(4).tooltip(label).cursor_pointer().text_size(TS.meta()).text_color(primary ? t.accent : t.muted)
    .hover(s => s.bg(t.hover).text_color(primary ? t.accent : t.foreground))
    .on_click((_e, cx) => click(cx)).child(icon(symbol, 13))
    .when(primary && w > 300 || !narrow && w >= fs(650), h => h.child(label));
  const row = (m, i) => {
    const promote = view.canSteer(m);
    const locked = view.sdkData?.harness === "cli" && view.sdkData.locked;
    return h_flex().id("queue-row-" + i).w_full().flex_none().min_h(28).gap(4).text_size(TS.ui())
      .child(div().w(18).flex_none().font_family(MONO()).text_color(t.dim).text_size(TS.meta()).child(String(i + 1)))
      .when(m.role === "peer", h => h.child(div().flex_none().font_weight(600).text_color(t.accent).child("Herdr")))
      .when(m.images.length > 0, h => h.child(icon("image", 13, t.muted)))
      .child(div().id("queued-text-" + i).flex_1().min_w(0).truncate().text_color(t.messageText)
        .tooltip(m.text.slice(0, 400) || "Attached image").child(m.text.trim().replace(/\s+/g, " ") || "Attached image"))
      .when(!view.editing && !locked, h => h
        .when(promote, d => d.child(action("q-steer-" + i, "Steer now", "corner-up-right", cx => view.steerQueued(i, cx, m), true)))
        .when(m.role !== "peer" && !(view.p?.sdk && m.images.length && !view.sdkImageDrafts?.has(m.uuid)), d => d.child(action("q-edit-" + i, view.p?.sdk ? "Return to draft" : "Edit", "pencil", cx => view.editQueued(i, cx, m))))
        .child(action("q-remove-" + i, "Remove", "x", cx => view.removeQueued(i, cx, m))));
  };
  return panel(view, "queue", v_flex()).w(w).gap(2).py(5).px(8).rounded(6).bg(t.messageBubble)
    .child(h_flex().w_full().gap(6).h(22).text_size(TS.meta()).text_color(t.muted)
      .child(icon("clock", 13, t.working)).child(div().font_weight(600).child("Queued · " + q.length))
      .when(view.sdkData?.queuePaused && !view.sdkData.locked && !view.sdkData.nativeWait && view.status !== "working",
        h => h.child(action("sdk-resume-queue", "Resume", "arrow-up", cx => view.sdkResume(cx, q[0]), true)))
      .child(div().flex_1().min_w(0).truncate().child(view.sdkData?.queuePaused ? "Paused" : view.editing ? "Paused while editing"
        : view.held() ? "Waiting for your answer" : view.queueUncertain(q[0]) ? "Not confirmed · Check terminal" : view.queueFailed(q[0]) ? "Not sent · Edit to retry"
          : view.status !== "working" && view.awaitingReceipt() ? "Waiting for confirmation" : "After this turn"))
      .when(q.length > 2, h => h.child(action("queue-all", all ? "Show fewer" : "Show all", all ? "chevron-up" : "chevron-down", cx => {
        if (all) view.open.delete("queue:all"); else view.open.add("queue:all");
        cx.notify();
      }, true))))
    .children(shown.map(row));
}

/** A question Claude Code asks that the chat doesn't know (trust, an update…): to the terminal. */
export function otherDialog(view, t, w) {
  const d = view.dialog;
  if (!d) return null;
  const ready = Date.now() - view.dialogAt >= 400;
  const btn = (id, kids, on, main = false) => h_flex().id(id).h(28).px(10).gap(6).items_center().rounded(R.sm).border_1().text_size(TS.ui())
    .border_color(main ? t.accent : t.input).bg(main ? t.accent : "#00000000").text_color(main ? "#ffffff" : t.foreground)
    .when(ready, (b) => b.cursor_pointer().hover((s) => s.opacity(0.85))).on_click((_e, cx) => on(cx)).children(kids);
  const key = (s) => div().px(4).rounded(R.xs).border_1().border_color(K.lineStrong).text_size(TS.tiny()).child(s);
  const head = h_flex().gap(8).items_center().child(icon("shield-alert", 14, t.working))
    .child(div().flex_1().min_w(0).text_size(TS.body()).font_weight(600).text_color(t.foreground).child(d.title ?? `${view.p.name} is asking in the terminal`));
  const notes = [d.description, d.detail, d.question].filter((x) => x && x !== d.title).join("\n");
  const card = v_flex().w(w).mb(14).px(16).py(14).gap(10).rounded(R.md).border_1().border_color(K.lineStrong).bg(t.surface).child(head);
  if (d.raw) {
    // Not one the chat can read: the terminal's own lines, as drawn.
    return card
      .child(v_flex().id("terminal-dialog").w_full().min_w(0).max_h(Math.max(72, view.H * 0.33)).overflow_y_scrollbar().rounded(R.sm).bg(C.code).px(10).py(8).font_family(MONO()).text_size(TS.meta()).line_height(lh(19)).text_color(t.muted)
        .children(d.raw.map((l) => div().w_full().flex_none().min_w(0).child(l || " "))))
      .child(h_flex().gap(8).flex_wrap()
        .child(btn("other-term", [icon("terminal", 12), div().child("Answer in the terminal")], (cx) => view.toTerminal(cx), true))
        .child(btn("other-esc", [div().child("Cancel"), key("Esc")], (cx) => view.cancelDialog(cx))));
  }
  return card
    .when(Boolean(notes), (v) => v.child(div().text_size(TS.ui()).line_height(lh(21)).text_color(t.muted).child(notes)))
    .child(h_flex().flex_wrap().gap(8)
      .children(d.options.map((o) => btn(`other-${o.n}`, [key(String(o.n)), div().child(o.label.length > 60 ? o.label.slice(0, 59) + "…" : o.label)],
        (cx) => view.answerOption(o.n, cx), o.selected)))
      .child(btn("other-esc", [div().child("Cancel"), key("Esc")], (cx) => view.cancelDialog(cx))));
}

export { shortPath };
