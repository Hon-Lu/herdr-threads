// One place for reading preferences, including in a standalone Console pane.
// Never change the active terminal or the message draft.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { shared, setShared } from "herdr";
import { normalizeReading } from "./appearance.js";
import { icon } from "./ui.js";
import { LOOK } from "./look.js";
import { keyContext } from "./keys.js";

const KEY = "timeline-terminal-chat.reading";
const FONTS = { latin: "Latin", cjk: "Chinese", code: "Code" };
export const preferences = view => normalizeReading(shared(KEY), view.fonts);

function update(view, patch, cx) {
  const next = patch ? { ...preferences(view), ...patch } : {};
  setShared(KEY, normalizeReading(next, view.fonts));
  cx.notify();
}

function filter(view, menu) {
  const q = view.fontSearch.value().trim().toLowerCase();
  const names = view.fontNames ??= [...view.fonts].sort((a, b) => a.localeCompare(b));
  menu.items = q ? names.filter(name => name.toLowerCase().includes(q)) : names;
  const current = menu.items.indexOf(view.reading[menu.fontKey]);
  menu.at = q ? 0 : Math.max(0, current);
  if (menu.items.length) view.fontScroll.scroll_to_item(menu.at, "center");
}

export function initReading(view) {
  // Carry forward reading preferences only. Pending sends belong to the old instance.
  if (shared(KEY) == null) {
    const previous = shared("agent-console.reading");
    if (previous != null) setShared(KEY, previous);
  }
  view.fontScroll = VirtualListScrollHandle.new();
  view.fontSearch = InputState.new({ placeholder: "Search installed fonts" });
  view.fontSearch.on("change", (_e, cx) => {
    if (view.menu?.fontKey) { filter(view, view.menu); cx.notify(); }
  });
  view.fontSearch.on("submit", (_e, cx) => {
    const m = view.menu;
    if (m?.fontKey && m.items[m.at]) chooseFont(view, m, m.items[m.at], cx);
  });
}

export function openReading(view, cx) {
  if (view.menu?.kind === "reading") { view.closeMenu(cx); return; }
  if (view.justShut("reading")) return;
  view.closeUsage(cx);
  view.menu = { kind: "reading", items: [], at: 0 };
  view.drawerOn = null;
  view.showDrawer("reading");
  view.focusInput();
  cx.notify();
}

function fontPage(view, key, cx) {
  const m = view.menu;
  m.fontKey = key;
  m.items = [];
  m.at = 0;
  if (key) {
    view.fontSearch.set_value("");
    filter(view, m);
    view.fontSearch.focus();
  } else view.focusInput();
  cx.notify();
}

function chooseFont(view, m, name, cx) {
  if (view.menu !== m || !m.fontKey || !m.items.includes(name) || preferences(view).follow) return;
  update(view, { [m.fontKey]: name }, cx);
  fontPage(view, null, cx);
}

export function readingKey(view, key, cx) {
  const m = view.menu;
  if (m?.kind !== "reading") return false;
  if (key === "escape") {
    if (m.fontKey) fontPage(view, null, cx);
    else view.closeMenu(cx);
  } else if (m.fontKey && (key === "up" || key === "down")) {
    if (m.items.length) {
      m.at = Math.max(0, Math.min(m.items.length - 1, m.at + (key === "up" ? -1 : 1)));
      view.fontScroll.scroll_to_item(m.at, "center");
      cx.notify();
    }
  } else return false;
  cx.stop_propagation();
  return true;
}

function fontList(view, t, height) {
  const m = view.menu, key = m.fontKey, names = m.items;
  const selected = view.reading[key];
  const keys = ["escape", "up", "down"];
  const field = keys.reduce((v, k) => v.on_action("timeline-terminal-chat-" + k, (_e, cx) => readingKey(view, k, cx)),
    div().key_context(keyContext(new Set(keys))).px(8).py(4).bg(t.raised).rounded(6))
    .child(Input.new(view.fontSearch).h(24).text_size(13).text_color(t.foreground));
  const list = v_flex().relative().w_full().h(Math.max(60, Math.min(270, height - 100)));
  if (names.length) {
    list.child(v_virtual_list("reading-fonts", names.length, 30, i => names[i], range =>
      names.slice(range.start, range.end).map((name, j) => h_flex().h(30).w_full().px(8).gap(6).rounded(5)
        .cursor_pointer().when(range.start + j === m.at, v => v.bg(t.selected)).hover(s => s.bg(t.hover))
        .child(div().w(14).flex_none().when(name === selected, d => d.child(icon("check", 13, t.accent))))
        .child(div().flex_1().truncate().font_family(name).text_size(13).text_color(t.foreground).child(name))))
      .size_full().track_scroll(view.fontScroll)
      .on_item_click((name, cx) => { if (key === m.fontKey) chooseFont(view, m, name, cx); }))
      .child(Scrollbar.vertical("reading-fonts").absolute().inset_0());
  } else list.child(div().p(10).text_size(13).text_color(t.muted).child("No matching fonts"));
  return v_flex().px(6).py(4).gap(6)
    .child(h_flex().id("reading-back").h(28).gap(4).rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => fontPage(view, null, cx))
      .child(icon("chevron-left", 14, t.muted)).child(div().text_size(13).text_color(t.foreground).child(FONTS[key] + " font")))
    .child(field).child(list);
}

export function readingCard(view, t, w, popCard) {
  const m = view.menu, style = view.reading, opts = preferences(view);
  const width = Math.max(158, Math.min(328, w - 6)), compact = width < 269;
  const height = Math.max(174, (view.H || 520) - 108);
  const follow = !!opts.follow;
  const action = (id, label, click, enabled = true) => h_flex().id("reading-" + id).h(26).flex_none()
    .gap(4).items_center().justify_center().rounded(5).text_color(t.foreground).tooltip(label)
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).active(s => s.bg(t.selected))
      .on_click((_e, cx) => { if (view.menu === m && !m.fontKey) click(cx); }))
    .when(!enabled, el => el.opacity(0.48));
  const row = title => h_flex().w_full().h(34).flex_none().gap(6).items_center()
    .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(title));
  const step = (id, name, value, label, min, max, amount) => {
    const adjust = by => cx => update(view, { [id]: Math.min(max, Math.max(min, Math.round((value + by) * 100) / 100)) }, cx);
    return row(name)
      .child(action(id + "-less", "Decrease " + name.toLowerCase(), adjust(-amount), !follow && value > min)
        .w(24).bg(t.raised).child(icon("minus", 13)))
      .child(div().w(44).flex_none().flex().justify_center().text_color(t.foreground).text_size(13).child(label))
      .child(action(id + "-more", "Increase " + name.toLowerCase(), adjust(amount), !follow && value < max)
        .w(24).bg(t.raised).child(icon("plus", 13)));
  };
  const spacing = follow ? style.leading : opts.leading ?? 1.7;
  const content = v_flex().w_full().px(compact ? 5 : 10).py(6).flex_none()
    .child(h_flex().w_full().h(30).gap(6)
      .child(div().flex_1().min_w(0).text_size(14).font_weight(600).text_color(t.foreground).child("Reading"))
      .child(action("restore", "Restore reading settings", cx => update(view, null, cx)).px(5)
        .child(icon("undo-2", 13, t.muted)).child(div().text_size(12).text_color(t.muted).child("Restore"))))
    .child(v_flex().w_full().my(6).px(9).py(7).rounded(6).bg(t.canvas).gap(3)
      .child(div().font_family(style.cjk).font_weight(style.cjkWeight).text_size(style.size)
        .line_height(style.line + "px").truncate().text_color(t.messageText).child("中文閱讀範例"))
      .child(div().font_family(style.latin).font_weight(style.weight).text_size(style.size)
        .line_height(style.line + "px").truncate().text_color(t.messageText).child("Timeline 123")))
    .child(action("follow", "Follow terminal", cx => update(view, { follow: !follow }, cx))
      .w_full().h(34).justify_between().px(2)
      .child(div().text_size(13).child("Follow terminal"))
      .child(div().w(30).h(18).relative().rounded_full().bg(follow ? t.accent : t.input)
        .child(div().id("reading-switch").absolute().top(3).left(follow ? 15 : 3).size(12)
          .rounded_full().bg("#ffffff").spring("left", LOOK.motion.thumb))));
  for (const [key, name] of Object.entries(FONTS)) {
    content.child(row(name).child(action(key, name + " font · " + style[key], cx => fontPage(view, key, cx), !follow)
      .w(Math.min(178, width - (compact ? 83 : 119))).px(7).bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(style[key]))
      .when(!follow, h => h.child(icon("chevron-down", 12, t.muted)))));
  }
  content.child(step("size", compact ? "Size" : "Text size", style.size, style.size + " px", 11, 24, 1))
    .child(step("weight", "Weight", style.weight, String(style.weight), 300, 700, 100))
    .child(step("leading", compact ? "Spacing" : "Line spacing", spacing, follow || opts.leading ? spacing.toFixed(2) : "Auto", 1.3, 2.2, 0.05));
  const body = m.fontKey ? fontList(view, t, height)
    : v_flex().id("reading-options").w_full().max_h(height).overflow_y_scrollbar().child(content);
  return popCard(t, "reading", view.drawerOn === "reading", width, [body],
    cx => { if (view.menu === m) view.closeMenu(cx, true); });
}
