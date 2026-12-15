// Agent Console uses native controls and selectable TextViews in document order.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme } from "herdr";
import { icon, ICON } from "./ui.js";
import { imageParts } from "./content.js";
import { THUMB } from "./pics.js";
import { codePreview, baseName, toolState, toolTime } from "./text.js";
import { openChatFile } from "./open-link.js";
import { fontFrom, scaled, mathCode, plainMd } from "./rich.js";
import { isMermaid, mmdColors, fitDiagram } from "./mermaid.js";
import { failureLine, outputOf } from "./ledger.js";
import { inlineInk } from "./inline.js";
import { messageFont, turnLayout } from "./appearance.js";
import { LOOK } from "./look.js";
const { radius: R } = LOOK;

/** An element id from a key: letters, digits, - and _ only (with "|" or ":" in an id, sizes and
 *  motion on it don't arrive). */
export const idOf = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
export const MONO = () => reading.tool;
export const C = {
  add: "#34d399", del: "#f87171", addBg: "#34d3991a", delBg: "#f871711a", addFg: "#c6f3df", delFg: "#f8d0d0", diffFg: "#c9c9cf",
  code: "#0c0c0e", line: LOOK.color.line,
  syntax: { keyword: "#c792ea", string: "#a5d6a7", comment: "#6f7480", function: "#82aaff", number: "#f78c6c" },
};
// Setting the reading size should not make the controls outgrow a narrow pane.
let reading = LOOK.reading, F = fontFrom({});
export function setFont(style) {
  reading = style;
  F = fontFrom({ font_size: style.uiSize, font_weight: style.uiWeight });
}
export const font = () => F;
export const fs = (n) => scaled(n, F.k);
export const lh = (n) => `${scaled(n, F.k)}px`;
const bodySize = () => reading.size, leading = () => `${reading.line}px`;
/** UI sizes are relative to the chat controls' base size. */
export const TS = Object.fromEntries(Object.entries(LOOK.type).map(([k, r]) => [k, () => Math.round(F.size * r * 2) / 2]));
// Prepared once per text (math as code), not on every frame.
const prepared = new Map();
function prepOnce(text) {
  let v = prepared.get(text);
  if (v === undefined) { if (prepared.size > 600) prepared.clear(); v = mathCode(text); prepared.set(text, v); }
  return v;
}
/** Plans and questions keep the standard Markdown renderer. */
export function markdown(id, text, _on) {
  const { family, weight } = messageFont(text, reading);
  return TextView.markdown(id, prepOnce(text)).font_family(family).font_weight(weight);
}
const CODE_LINES = 80;
const clock = ms => {
  if (!ms) return "";
  const d = new Date(ms);
  return number(d.getHours()) + ":" + number(d.getMinutes());
};

const number = n => String(n).padStart(2, "0");
const spinner = t => svg(ICON("spinner")).size(13).flex_none().text_color(t.working ?? t.dim).spin(900);
// GPUI starts a transition when its target changes. Seed one frame for the
// batch, never a timer per row. Opacity leaves selection and scroll geometry alone.
function stage(view, ids, cx) {
  const motion = view.readMotion;
  if (!motion || !ids.length) return;
  if (!motion.waiting) {
    motion.waiting = true;
    motion.ids = new Set();
    cx.timer.after(32, cx => {
      if (motion !== view.readMotion || motion.scope !== view.scope) return;
      motion.waiting = false;
      cx.notify();
    });
  }
  for (const id of ids) motion.ids.add(id);
}

function fade(view, id, el) {
  const motion = view.readMotion;
  // Parent identity must stay stable for any selected TextView after the fade.
  el.id("reveal-" + id);
  return motion?.ids?.has(id) ? el.opacity(motion.waiting ? 0.4 : 1).transition("opacity", LOOK.motion.fade) : el;
}

export function prepareMotion(view, rows, onScreen, cx) {
  if (!onScreen) { view.readMotion = null; return; }
  if (!view.readMotion || view.readMotion.scope !== view.scope) view.readMotion = { scope: view.scope };
  const motion = view.readMotion;
  // Late file discovery should not animate a reply a second time.
  const items = rows.filter(it => it.kind !== "file" && it.kind !== "file-page");
  if (motion.keys && motion.quiet === view.quiet) {
    let arriving;
    if (motion.folded !== view.folded) {
      arriving = items.filter(it => it.role === "assistant" && motion.folded?.has(it.turnKey) && !view.folded.has(it.turnKey));
    } else if (motion.pinned && view.pinned) {
      // Reuse a shared predecessor. Initial history and page jumps have none.
      const last = items.findLastIndex(it => motion.keys.has(it.key));
      if (last >= 0 && last < items.length - 1) arriving = items.slice(last + 1);
    }
    if (arriving?.length) stage(view, arriving.slice(0, 4).map(it => "log-" + idOf(it.key)), cx);
  }
  Object.assign(motion, { folded: view.folded, quiet: view.quiet, pinned: view.pinned,
    keys: new Set(items.map(it => it.key)) });
}

function disclose(view, key, id, cx) {
  toggle(view.open, key);
  if (view.open.has(key)) stage(view, ["detail-" + id], cx);
  cx.notify();
}

// Both arrowheads occupy the same 12px slot, including during a reversal.
function chevron(id, open, t) {
  const arrow = (direction, visible) => icon("chevron-" + direction, 12, t.dim)
    .id(direction + "-" + id).absolute().left(0).top(0).opacity(visible ? 1 : 0).transition("opacity", 140);
  return div().size(12).flex_none().relative().child(arrow("right", !open)).child(arrow("down", open));
}

const toggle = (set, key) => set.has(key) ? set.delete(key) : set.add(key);
const action = (id, label, t, click) => h_flex().id(idOf(id)).h(24).px(5).gap(5).rounded(4).flex_none()
  .text_color(t.muted).text_size(TS.meta()).cursor_pointer().tooltip(label).hover(s => s.bg(t.hover).text_color(t.foreground))
  .on_click((_e, cx) => click(cx));

function select(view, el, id, source) {
  const scope = view.scope;
  return el.on_selection_change((sel, cx) => {
    if (scope !== view.scope) return;
    if (sel?.text) {
      view.selection = { id, source, text: sel.text };
      cx.notify();
    } else if (view.selection?.id === id) {
      // The click on Quote can itself clear the native selection before mouse-up.
      const old = view.selection;
      cx.timer.after(300, cx => {
        if (old === view.selection) { view.selection = null; cx.notify(); }
      });
    }
  });
}

function plain(view, id, text, source, color, { small = false, paragraphs = false } = {}) {
  const f = messageFont(text, reading);
  const literal = plainMd(text);
  // A blank line in a prompt is a paragraph break. Keep single line breaks
  // and all Markdown punctuation literal, including a pasted shell command.
  const md = paragraphs ? literal.replace(/  \n\u00a0  \n/g, "\n\n") : literal;
  const el = TextView.markdown(id, md).raw_html(false).w_full()
    .font_family(small ? MONO() : f.family).font_weight(f.weight)
    .text_size(small ? TS.ui() : bodySize()).line_height(small ? lh(20) : leading()).text_color(color);
  return select(view, el, id, source);
}

function controls(view, id, source, text, t, copy, keys) {
  return h_flex().flex_none()
    .child(action("quote-" + id, "Quote in draft", t, cx => {
      const selected = view.selection?.id;
      if (selected === id || selected === id + "-output" || selected === id + "-cmd" || keys?.some(k => selected === "log-" + idOf(k))) view.quoteSelection(cx);
      else view.insertQuote(source, text, cx);
    }).child(svg("mods/agent-console/quote.svg").size(15)))
    .when(copy, h => h.child(action("copy-" + id, "Copy", t, cx => view.copy(id, text, cx))
      .child(icon(view.copied === id ? "check" : "copy", 13))));
}

function prompt(view, it, t, w, geometry, id, source) {
  const { left, compact, pad, right } = geometry;
  const { r, hidden } = it;
  const sending = it.kind === "pending", missing = r.state === "unconfirmed";
  const pics = r.images ?? [];
  const thumb = (i, k) => {
    const rel = view.thumb(pics[i]);
    return div().id(id + "-pic-" + k).cursor_pointer().on_click((_e, cx) => view.openPreview(pics, i, cx))
      .child(rel ? image(rel).w(THUMB.w).h(THUMB.h).rounded(R.sm)
        : h_flex().w(THUMB.w).h(THUMB.h).rounded(R.sm).bg(t.raised).justify_center().child(icon("image", 18, t.dim)));
  };
  const parts = pics.length ? imageParts(r.text, pics.length) : [{ text: r.text }];
  const top = pics.map((_, i) => i).filter(i => !parts.some(p => p.image === i));
  const body = v_flex().w_full().min_w(0).gap(4)
    .when(top.length > 0, v => v.child(h_flex().gap(THUMB.gap).flex_wrap().children(top.map(i => thumb(i, "top" + i)))))
    .children(parts.map((p, i) => p.image != null ? thumb(p.image, i) : p.text.trim()
      ? plain(view, id + "-" + i, p.text.trimEnd(), source, t.messageText, { paragraphs: true }) : div()));
  const heading = h_flex().w_full().h(20).gap(8).text_color(t.prompt).text_size(13)
    .child(div().w(16).font_family(MONO()).font_weight(700).text_size(16).child("❯"))
    .child(div().font_weight(600).child("You"))
    .when(!sending && !!r.at, h => h.child(timestamp(t, r.at)));
  const column = v_flex().w(w - left).min_w(0).rounded(5).bg(t.question).border_l_2().border_color(t.prompt)
    .pl(pad - 2).pr(right).pt(compact ? 6 : 10).pb(compact ? 8 : 12).gap(6)
    .child(heading).child(body);
  if (sending) column.child(h_flex().gap(6).text_size(TS.meta()).text_color(t.muted)
    .child(missing ? "Not confirmed" : r.state === "running" ? "Running…" : r.steer && r.submitted ? "Sent to terminal · waiting for the next step" : "Sending…")
    .when(missing, h => h.child(action(id + "-show", "Check terminal", t, () => view.toTerminal()).child("Terminal"))
      .child(action(id + "-drop", "Dismiss", t, cx => view.dismissPending(r, cx)).child("Dismiss"))));
  const fold = sending ? h_flex().h(20).justify_center().child(missing ? icon("circle-alert", 14, C.del) : spinner(t))
    : h_flex().h(20).justify_center().gap(compact ? 0 : 3).font_family(MONO()).text_size(compact ? 11 : 13)
      .text_color(view.hoverRail === it.turnKey ? t.prompt : t.muted)
      .child(number(it.n)).child(chevron(id, !hidden, t));
  return h_flex().items_start().w_full()
    .child(div().w(left).flex_none().pt(compact ? 6 : 10).child(fold.w(left - (compact ? 4 : 12))))
    .child(column);
}

const timestamp = (t, at) => div().font_family(MONO()).text_color(t.muted).text_size(12).child(clock(at));

function author(view, it, t, w, id, source) {
  const at = it.r.at ?? it.r.started ?? it.tools?.[0]?.at;
  const reply = it.reply;
  return h_flex().w_full().h(20).gap(8).text_size(13).text_color(t.author)
    .child(svg("mods/agent-console/spark.svg").size(16))
    .child(div().font_weight(600).child(view.p.name))
    .when(!!at, h => h.child(timestamp(t, at)))
    .child(div().flex_1())
    .when(!!reply?.parts.length, h => h.child(controls(view, id, source, reply.parts.join("\n\n"), t, w >= 240, reply.keys)));
}

// Preserve a single native document. Selection events return visible text,
// while Copy/Quote above use the unmodified transcript.
function prose(view, it, t, id, source) {
  const text = it.md ?? "", md = prepOnce(text);
  const { family, weight } = messageFont(text, reading);
  const colored = t.inlineInk && preparedInk(md);
  const body = TextView.markdown(id, colored || md).raw_html(!!colored)
    .font_family(family).font_weight(weight).w_full().text_size(bodySize()).line_height(leading())
    .text_color(colored ? t.inlineInk : t.messageText);
  return select(view, body, id, source);
}

const inkCache = new Map();
function preparedInk(md) {
  if (!md.includes("`")) return null;
  if (inkCache.has(md)) return inkCache.get(md);
  const result = inlineInk(md);
  if (inkCache.size >= 256) inkCache.clear();
  inkCache.set(md, result);
  return result;
}

function detail(view, tool, key, source, t) {
  const x = tool.input ?? {}, output = outputOf(tool);
  let title = x.command ?? x.code ?? x.file_path ?? tool.target ?? tool.name;
  let raw = output.lines.join("\n");
  if (tool.kind === "ask") {
    const answers = view.p.askAnswers(tool) ?? {};
    raw = view.p.askQuestions(tool).map(q => q.question + " → " + (answers[q.question] ?? "—")).join("\n");
  } else if (tool.kind === "plan") raw = x.plan ?? raw;
  else if (tool.kind === "agent") raw = [x.prompt, raw].filter(Boolean).join("\n\n");
  else if (!raw && !x.command && !x.file_path && !x.code) raw = JSON.stringify(x, null, 2);
  const text = raw || String(title);
  const fg = tool.status === "error" ? C.del : CODE_FG;
  const lines = raw.split("\n");
  const truncated = Math.max(output.total ?? 0, lines.length) - Math.min(80, lines.length);
  const excerpt = lines.slice(0, 80).join("\n");
  return v_flex().w_full().rounded(6).border_1().border_color(t.border).bg(C.code).overflow_hidden()
    .child(h_flex().w_full().gap(6).px(10).py(5)
      .child(div().flex_1().min_w(0).child(plain(view, key + "-cmd", (x.command ? "$ " : "") + title, source, CODE_FG, { small: true })))
      .child(controls(view, key, source, excerpt || text, { ...t, muted: "#b8bac3", foreground: "#ffffff" }, true)))
    .when(!!raw, v => v.child(v_flex().w_full().border_t_1().border_color(C.line).px(10).py(7)
      .child(plain(view, key + "-output", excerpt, source, fg, { small: true }))
      .when(truncated > 0, d => d.child(div().pt(4).text_size(TS.meta()).text_color("#adafbb").child("… " + truncated + " more lines")))));
}

const toolName = tool => String(tool.name ?? tool.verb ?? "Tool").replace(/^mcp__/, "").split("__").pop();

function operation(view, it, tool, t, w, source) {
  const key = "op-" + idOf(tool.id), open = view.open.has(tool.id);
  const name = toolName(tool);
  const { state, note } = toolState(tool, it.r.running);
  const fail = state === "fail", run = state === "run";
  const mark = run ? spinner(t) : state === "ok" ? icon("circle-check", 14, C.add)
    : icon(fail ? "circle-x" : "circle-alert", 14, fail ? C.del : t.dim);
  const target = String(tool.target || tool.input?.description || tool.input?.query || tool.input?.command || "").split("\n")[0];
  const description = fail && !open ? failureLine(tool) : target;
  const status = run ? "Running" : state === "stop" ? "Stopped" : fail ? (/^exit \d+$/i.test(note) ? note : "Failed") : note || toolTime(tool);
  const compact = w < 490;
  const row = h_flex().w_full().min_h(35).py(6).px(6).gap(compact ? 6 : 10).cursor_pointer().id(key).rounded(5)
    .hover(s => s.bg(t.hover)).tooltip((open ? "Collapse " : "Expand ") + name + " " + target)
    .on_click((_e, cx) => disclose(view, tool.id, key, cx))
    .child(h_flex().w(Math.min(compact ? 98 : 116, w * 0.42)).min_w(0).flex_none().gap(compact ? 6 : 10)
      .child(mark).child(div().min_w(0).font_family(MONO()).text_size(compact ? 12 : 13).font_weight(500)
        .text_color(fail ? C.del : t.messageText).truncate().child(name)))
    .child(div().flex_1().min_w(0).font_family(reading.cjk).text_size(compact ? 12 : 13).line_height("20px")
      .text_color(fail ? C.del : t.muted).when(!fail && !run, d => d.truncate()).child(description))
    .when(!!tool.diff?.total && state === "ok" && !compact, h => h
      .child(div().text_size(12).text_color(C.add).child("+" + tool.diff.add))
      .child(div().text_size(12).text_color(C.del).child("−" + tool.diff.del)))
    .when(!!status && !compact, h => h.child(div().flex_none().font_family(MONO()).text_size(12)
      .text_color(fail ? C.del : run ? t.working : t.muted).child(status)))
    .child(chevron(key, open, t));
  return v_flex().w_full().min_w(0).child(row)
    .when(open, v => v.child(fade(view, "detail-" + key, detail(view, tool, key, source + " · " + name, t).mb(6))));
}

function operations(view, it, t, w, source) {
  const all = it.tools;
  if (all.length === 1) return operation(view, it, all[0], t, w, source);
  const counts = new Map();
  for (const tool of all) counts.set(toolName(tool), (counts.get(toolName(tool)) ?? 0) + 1);
  const text = [...counts].map(([name, n]) => name + (n > 1 ? " ×" + n : "")).join("  ·  ");
  const key = it.key, id = idOf(key), open = view.open.has(key);
  const line = h_flex().id(id).w_full().min_h(28).py(3).gap(9).rounded(5)
    .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover)).tooltip((open ? "Collapse " : "Expand ") + text)
    .on_click((_e, cx) => disclose(view, key, id, cx))
    .child(icon("circle-check", 14, C.add))
    .child(div().flex_1().min_w(0).truncate().font_family(MONO()).text_size(w < 490 ? 12 : 13).child(text))
    .when(w >= 490, h => h.child(div().text_size(12).font_family(MONO()).child(all.length + " steps")))
    .child(chevron(id, open, t));
  const page = 10, start = Math.min(view.fileGroups.get(key) ?? 0, Math.floor((all.length - 1) / page) * page);
  const move = (n, cx) => { view.fileGroups.set(key, n); cx.notify(); };
  return v_flex().w_full().gap(5).child(line).when(open, v => v.child(fade(view, "detail-" + id, v_flex().w_full()
    .border_1().border_color(t.border).rounded(7).px(5).py(2)
    .children(all.slice(start, start + page).map(tool => operation(view, it, tool, t, w - 12, source)))
    .when(all.length > page, b => b.child(h_flex().justify_end().gap(8).text_size(12).text_color(t.muted)
      .when(start > 0, h => h.child(action(key + "-prev", "Previous steps", t, cx => move(start - page, cx)).child("Previous")))
      .child((start + 1) + "–" + Math.min(start + page, all.length) + " of " + all.length)
      .when(start + page < all.length, h => h.child(action(key + "-next", "More steps", t, cx => move(start + page, cx)).child("Next"))))))));
}

// Terminal commands are separate timeline events. Their transcripts do not
// reliably identify which view initiated them. Keep their position and time.
function eventRow(view, it, t, w, id, geometry) {
  const { r, kind, records = [r] } = it;
  const open = view.open.has(it.key), sub = kind === "hc";
  const who = sub ? (r.from?.name ?? r.from?.address ?? "Sub-agent") : "Terminal";
  const pending = kind === "pending", missing = r.state === "unconfirmed";
  const title = pending ? r.text : sub ? r.text?.split("\n")[0] : kind === "bash" ? "$ " + r.command : [r.name, r.args].filter(Boolean).join(" ");
  const output = x => sub ? x.text : x.output?.md ?? x.output?.text ?? x.output?.lines?.join("\n") ?? "";
  const many = records.length > 1, expandable = many || !!output(r);
  const header = h_flex().w_full().min_h(32).gap(9).px(8).text_size(13).text_color(t.muted)
    .when(expandable, h => h.id(id).cursor_pointer().rounded(5).hover(s => s.bg(t.hover))
      .tooltip((open ? "Collapse " : "Expand ") + who + " · " + title)
      .on_click((_e, cx) => disclose(view, it.key, id, cx)))
    .child(icon(sub ? "bot-message-square" : "terminal", 14))
    .child(div().max_w(w * 0.28).truncate().font_weight(500).child(who))
    .child(div().text_color(t.dim).child("·"))
    .child(div().min_w(0).truncate().text_color(r.error ? C.del : t.messageText).font_family(sub ? reading.cjk : MONO()).child(title || "Report"))
    .when(many, h => h.child(div().flex_none().font_family(MONO()).text_color(t.muted).child("×" + records.length)))
    .child(div().flex_1())
    .when(pending, h => h.child(missing ? icon("circle-alert", 14, C.del) : spinner(t))
      .when(w > 385, d => d.child(missing ? "Not confirmed" : r.submitted ? "Sent to terminal" : "Sending…")))
    .when(!pending && w > 385 && !!r.at, h => h.child(timestamp(t, r.at)))
    .when(expandable, h => h.child(chevron(id, open, t)));
  return v_flex().w_full().pt(it.pageStart ? 0 : 13).pl(geometry.left).gap(4)
    .child(div().w_full().h(1).bg(t.rule))
    .child(header)
    .when(pending && missing, v => v.child(h_flex().gap(5)
      .child(action(id + "-show", "Check terminal", t, () => view.toTerminal()).child("Terminal"))
      .child(action(id + "-drop", "Dismiss", t, cx => view.dismissPending(r, cx)).child("Dismiss"))))
    .when(open && expandable, v => v.child(fade(view, "detail-" + id, v_flex().w_full().pl(8).pr(6).gap(8)
      .children(records.map((rec, idx) => {
        const text = output(rec);
        return v_flex().w_full().gap(4)
          .when(many, box => box.child(h_flex().gap(8).text_color(t.muted).text_size(12).font_family(MONO())
            .child(number(idx + 1)).child(title).when(!!rec.at, h => h.child(timestamp(t, rec.at)))))
          .when(!!text, box => box.child(plain(view, id + "-detail-" + idx, text, sub ? who : title, rec.error ? C.del : t.muted)));
      })))));
}

export function draw(view, it, t, w) {
  const { r, kind } = it, id = "log-" + idOf(it.key);
  const g = turnLayout(w, it.digits);
  const { left, pad, right, rail, compact } = g;
  const source = [view.addr, it.n ? "Turn " + number(it.n) : "", kind === "user" ? "You" : view.p.name].filter(Boolean).join(" · ");
  if (it.role === "event" && kind !== "divider") return fade(view, id, eventRow(view, it, t, w, id, g));
  const question = kind === "user" || kind === "pending";
  const before = it.pageStart ? 0 : question ? 25 : it.first ? 17 : kind === "file" || kind === "file-page" ? 0 : 11;
  const box = v_flex().w_full().relative().min_w(0).pt(before);
  const active = it.turnKey != null && view.hoverRail === it.turnKey;
  if (it.connectUp || it.connectDown) {
    box.child(div().absolute().w(1).left(rail).top(it.connectUp ? 0 : before + (compact ? 31 : 37))
      .bottom(it.connectDown ? 0 : 7).bg(t.rule)
      .child(div().id("rail-" + id).size_full().bg(t.prompt).opacity(active ? 1 : 0).transition("opacity", 140)));
  }
  if (question) box.child(prompt(view, it, t, w, g, id, source));
  else {
    if (it.first && it.n) box.child(div().absolute().left(rail - 3).top(before + 7).size(7)
      .rounded_full().border_1().border_color(active ? t.prompt : t.muted).bg(t.canvas));
    const width = Math.max(40, w - left - pad - right);
    const block = v_flex().w(width).min_w(0).gap(6)
      .when(!!it.first, b => b.child(author(view, it, t, width, id, source)));
    box.pl(left + pad).pr(right).child(block.child(content(view, it, t, width, id, source)));
  }
  // One hit area per row, including the gaps *inside* a turn. The space
  // preceding a new prompt and the selectable message itself stay untouched.
  if (it.turnKey != null) {
    const key = it.turnKey;
    box.child(div().id("fold-" + id).absolute().left(0).w(left).top(question ? before : 0).bottom(0)
      .cursor_pointer().tooltip((view.folded.has(key) ? "Expand" : "Collapse") + " turn " + number(it.n))
      .on_hover((over, cx) => {
        if (!over && view.hoverRail !== key) return;
        view.hoverRail = over ? key : null;
        cx.notify();
      })
      .on_click((_e, cx) => view.toggleTurn(key, cx)));
  }
  return fade(view, id, box);
}

function content(view, it, t, w, id, source) {
  const { kind, r } = it;
  if (kind === "ops") return operations(view, it, t, w, source);
  if (kind === "file-page") {
    const move = (start, cx) => { view.fileGroups.set(it.group, start); cx.notify(); };
    return h_flex().gap(4).text_size(TS.meta()).text_color(t.muted)
      .when(it.start > 0, h => h.child(action(id + "-prev", "Previous files", t, cx => move(it.start - it.size, cx)).child(icon("chevron-left", 13))))
      .child(`${it.start + 1}–${it.end} of ${it.count} files`)
      .when(it.end < it.count, h => h.child(action(id + "-next", "More files", t, cx => move(it.end, cx)).child(icon("chevron-right", 13))));
  }
  if (kind === "file") {
    const f = it.file;
    return div().w_full().child(action(id, f.path, t, cx => openChatFile(f, view, cx))
      .max_w(w).text_color(t.accent).child(icon("file-text", 13))
      .child(div().min_w(0).truncate().child(baseName(f.path) + (f.line ? ":" + f.line : "")))
      .child(div().min_w(0).truncate().text_color(t.dim).child(f.folder)).child(icon("external-link", 12)));
  }
  if (kind === "md") return prose(view, it, t, id, source);
  if (kind === "code") {
    const block = v_flex().w_full().py(5);
    if (!isMermaid(it.p) || !view.diagrams) return block.child(codeBlock(view, it, t, w));
    const key = "mmd:" + r.key + ":" + it.i;
    const d = { ...it, src: view.open.has(key), state: view.diagrams.peek(it.p.code, diagramColors())?.state ?? "wait" };
    return block.child(diagramHead(view, d, t).id(id + "-diagram").cursor_pointer().on_click((_e, cx) => { toggle(view.open, key); cx.notify(); }))
      .child(d.src ? codeBlock(view, { ...it, under: true }, t, w) : diagramBody(view, d, t, w));
  }
  if (kind === "working") return h_flex().gap(6).text_color(t.muted).text_size(TS.meta()).child(spinner(t)).child("Working…");
  return div().w_full().py(5).text_size(TS.meta()).text_color(t.dim).child(r.text ?? "");
}

/** A fenced code block: its language and Copy, then the lines coloured (colorLine). `it.under`:
 *  a diagram's source, under its header (diagramHead). */
function codeBlock(view, it, t, w) {
  const p = it.p;
  const id = `${it.r.key}:${it.i}`;
  const card = it.under ? v_flex().w_full().rounded_b(R.md).border_l_1().border_r_1().border_b_1() : v_flex().w_full().rounded(R.md).border_1();
  return card.border_color(t.border).bg(C.code).overflow_hidden()
    .child(h_flex().h(28).px(12).items_center().border_b_1().border_color(t.border).text_size(TS.meta()).text_color(t.dim)
      .child(div().flex_1().child(it.under ? "Source" : p.lang || "code"))
      .child(action("copy-code-" + id, "Copy code", t, cx => view.copy(id, p.code, cx))
        .child(icon(view.copied === id ? "check" : "copy", 12)).child(view.copied === id ? "Copied" : "Copy")))
    .child(codeLines(p.code, it.under ? null : p.lang, t, w));
}

/** Keep continuation rows inside the card. Leave some room for wider mono fonts;
 *  the inner runs may also wrap natively, including a single long unbroken identifier. */
function codeLines(code, lang, t, w) {
  const size = scaled(LOOK.reading.codeSize, reading.size / 14);
  const cols = Math.max(8, Math.floor((w - 52) / (size * 0.64)));
  const { rows, clipped } = codePreview(code, lang, cols, CODE_LINES);
  return v_flex().w_full().min_w(0).px(14).py(12).font_family(reading.code).font_weight(reading.weight).text_size(size).line_height(`${size * reading.leading}px`).text_color(CODE_FG)
    .children(rows.map(({ runs, indent }) =>
      h_flex().w_full().min_w(0).items_start().flex_wrap().pl(indent ? 16 : 0)
        .children(runs.length ? runs.map((r) => div().min_w(0).text_color(r.kind ? C.syntax[r.kind] : CODE_FG).child(r.text)) : [div().child(" ")])))
    .when(clipped, (v) => v.child(div().pt(4).text_size(TS.meta()).text_color(t.dim).child("… Preview shortened · Copy includes all code")));
}

// ---------------------------------------------------------------------------------------------
// Mermaid diagrams (mermaid.js makes them; the look follows ChmaraX/herdr-chat, MIT, rich.js)

const CODE_FG = "#d6d6dc";
/** The colours a diagram is drawn in: the code card's. */
export const diagramColors = () => { const t = theme(); return mmdColors(C.code, CODE_FG, t.accent ?? "#7aa2f7", t.muted ?? "#8b8d94", t.border ?? "#3f4147"); };
const DIAGRAM_H = 560;                        // the tallest a diagram is drawn in the column

/** A diagram's header: "mermaid" and how it shows, and Show source / Show diagram (a click flips it). */
function diagramHead(view, it, t) {
  const note = it.state === "wait" ? " · drawing…" : it.state === "text" ? " · shown as text" : "";
  return h_flex().w_full().h(28).px(12).gap(8).items_center().rounded_t(R.md).border_1().border_color(t.border).bg(C.code)
    .text_size(TS.meta()).text_color(t.dim)
    .child(div().flex_1().min_w(0).truncate().child(`mermaid${note}`))
    .child(h_flex().gap(4).items_center().cursor_pointer().hover((s) => s.text_color(t.foreground))
      .child(icon(it.src ? "image" : "code", 12)).child(it.src ? "Show diagram" : "Show source"));
}

/** A diagram: the picture (a click shows it large), else while it's drawn or when it can't be,
 *  its text (beautiful-mermaid's ASCII drawing, or the source). */
function diagramBody(view, it, t, w) {
  const e = view.diagrams.want(it.p.code, diagramColors());
  const card = v_flex().w_full().rounded_b(R.md).border_l_1().border_r_1().border_b_1().border_color(t.border).bg(C.code).overflow_hidden();
  if (e?.state === "ok" && it.state === "ok") {
    const rel = view.thumb(e.path);
    const size = fitDiagram(e.w, e.h, w - 30, DIAGRAM_H);
    return card.items_center().p(14).id(idOf("preview-" + it.key)).cursor_pointer()
      .on_click((_e, cx) => view.openPreview([e.path], 0, cx, "Mermaid", { [e.path]: { w: e.w, h: e.h } }))
      .child(rel ? image(rel).w(size.w).h(size.h) : div().w(size.w).h(size.h));
  }
  const text = e?.state === "text" && e.ascii ? e.ascii : it.p.code;
  return card
    .when(e?.state === "text", (v) => v.child(div().px(14).pt(10).text_size(TS.meta()).text_color(t.dim).child(`Not drawn: ${e.error}`)))
    .child(codeLines(text, null, t, w));
}

export { clock, baseName };
