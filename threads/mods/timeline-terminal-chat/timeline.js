// Timeline uses native controls and selectable TextViews in document order.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popup, TextView } from "gpui-base";
import { theme } from "herdr";
import { icon, ICON } from "./ui.js";
import { imageParts } from "./content.js";
import { THUMB } from "./pics.js";
import { codePreview, plainCode, baseName, toolState, toolTime } from "./text.js";
import { openChatFile } from "./open-link.js";
import { fontFrom, scaled, mathCode, plainMd } from "./rich.js";
import { isMermaid, mmdColors, fitDiagram } from "./mermaid.js";
import { failureLine, outputOf } from "./ledger.js";
import { activeMark, otherMark, highlightMatches, matchRanges, toolFields } from "./search.js";
import { outputPage, toolInk } from "./tool-output.js";
import { inlineInk, skillInk } from "./inline.js";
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
      arriving = items.filter(it => it.role !== "user" && motion.folded?.has(it.turnKey) && !view.folded.has(it.turnKey));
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

function select(view, el, id, source, code) {
  const scope = view.scope;
  return el.on_selection_change((sel, cx) => {
    if (scope !== view.scope) return;
    if (sel?.text) {
      let text = sel.text;
      if (code && sel.range) {
        const raw = code.text.slice(Math.max(0, sel.range.start - code.prefix), Math.max(0, sel.range.end - code.prefix));
        if (raw.trim() === text.trim()) text = raw;
      }
      view.selection = { id, source, text };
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

function plain(view, id, text, source, color, { small = false, paragraphs = false, key, field, tool, skip = 0, ink, diff = false } = {}) {
  const f = messageFont(text, reading);
  const literal = ink ?? plainMd(text);
  // A blank line in a prompt is a paragraph break. Keep single line breaks
  // and all Markdown punctuation literal, including a pasted shell command.
  const md = paragraphs ? literal.replace(/  \n\u00a0  \n/g, "\n\n") : literal;
  const el = TextView.markdown(id, md).raw_html(!!ink).w_full()
    .font_family(small ? MONO() : f.family).font_weight(f.weight)
    .text_size(small ? TS.ui() : bodySize()).line_height(small ? lh(20) : leading()).text_color(color);
  // One native document preserves cross-line copy and selection. plainMd
  // escapes leading signs, so mark ranges in the escaped UTF-16 source.
  if (diff && !view.search?.query && typeof el.highlight_range === "function") {
    for (const m of md.matchAll(/^\\([+-]).*/gm)) {
      const length = m[0].length - (md[m.index + m[0].length] === "\n" ? 2 : 0);
      el.highlight_range(m.index, m.index + length, m[1] === "+" ? "#184336" : "#512930");
    }
  }
  if (view.search?.query && key) highlightMatches(el, md, ink ? "inline" : "literal", view.search, key, field, tool, skip);
  return select(view, el, id, source);
}

function controls(view, id, source, text, t, copy, keys) {
  return h_flex().flex_none()
    .child(action("quote-" + id, "Quote in draft", t, cx => {
      const selected = view.selection?.id;
      if (selected === id || selected === id + "-output" || selected === id + "-cmd" || keys?.some(k => selected === "log-" + idOf(k))) view.quoteSelection(cx);
      else view.insertQuote(source, text, cx);
    }).child(svg("mods/timeline-terminal-chat/quote.svg").size(15)))
    .when(copy, h => h.child(action("copy-" + id, "Copy", t, cx => view.copy(id, text, cx))
      .child(icon(view.copied === id ? "check" : "copy", 13))));
}

function prompt(view, it, t, w, geometry, id, source) {
  const { left, compact, pad, right } = geometry;
  const { r, hidden } = it;
  const sending = it.kind === "pending", missing = r.state === "unconfirmed";
  const pics = r.images ?? [];
  const available = Math.max(1, Math.floor(w - left - pad - right));
  const body = v_flex().w_full().min_w(0).gap(pics.length ? THUMB.gap : 4);
  let row = [], used = 0, height = 0;
  const flush = () => {
    if (!row.length) return;
    body.child(h_flex().w_full().h(height).flex_none().gap(THUMB.gap).items_start().children(row));
    row = []; used = height = 0;
  };
  const thumb = (i, k) => {
    const rel = view.thumb(pics[i]);
    const remote = !rel && view.machine && view.sdkData?.remoteV2;
    const pic = remote && view.pictureCache?.get(pics[i]);
    const failed = remote && (!pic || pic.retry);
    const size = view.thumbSize(pics[i]) ?? (failed ? { w: THUMB.w, h: 32 } : THUMB);
    const scale = Math.min(1, Math.min(available, THUMB.w) / size.w, THUMB.h / size.h);
    const tw = Math.max(1, Math.round(size.w * scale)), th = Math.max(1, Math.round(size.h * scale));
    if (used + tw > available) flush();
    // Keep native image decoding out of row measurement. Only the fitted frame
    // determines the hit area and reserves space above the next message.
    row.push(div().id(id + "-pic-" + k).relative().w(tw).h(th).flex_none().rounded(R.sm).overflow_hidden()
      .cursor_pointer().on_click((_e, cx) => view.openPreview(pics, i, cx))
      .child(rel ? image(rel).absolute().left(0).top(0).w(tw).h(th)
        : h_flex().size_full().bg(t.raised).justify_center().gap(6).child(icon("image", 18, t.dim))
          .when(remote && tw > 110, h => h.child(div().text_size(TS.meta()).text_color(t.muted)
            .child(failed ? "Retry preview" : "Loading image…")))));
    used += tw + THUMB.gap;
    height = Math.max(height, th);
  };
  const parts = pics.length ? imageParts(r.text, pics.length) : [{ text: r.text }];
  const skills = !sending && r.skillMarks;
  const ink = skills?.length && t.skillInk && !pics.length ? skillInk(r.text.trimEnd(), skills, plainMd) : null;
  pics.forEach((_, i) => { if (!parts.some(p => p.image === i)) thumb(i, "top" + i); });
  parts.forEach((p, i) => {
    if (p.image != null) thumb(p.image, i);
    else if (p.text.trim()) {
      const text = row.length ? p.text.replace(/^(?:[^\S\r\n]*(?:\r\n?|\n))+/, "") : p.text;
      flush();
      body.child(plain(view, id + "-" + i, text.trimEnd(), source, ink ? t.skillInk : t.messageText,
        { paragraphs: true, key: it.key, field: "body" + i, ink }));
    }
  });
  flush();
  const heading = h_flex().w_full().h(20).gap(8).text_color(t.prompt).text_size(13)
    .child(div().w(16).font_family(MONO()).font_weight(700).text_size(16).child("❯"))
    .child(div().font_weight(600).child("You"))
    .when(!sending && !!r.at, h => h.child(timestamp(t, r.at)))
    .when(!!skills?.length && !ink, h => h.child(div().id("skills-" + id).flex_none()
      .tooltip("Skill invoked · " + skills.map(x => r.text.slice(x.start, x.end)).join(", "))
      .child(icon("sparkles", 14, t.skillInk ?? t.accent))));
  const column = v_flex().w(w - left).min_w(0).rounded(5).bg(t.question).border_l_2().border_color(t.prompt)
    .pl(pad - 2).pr(right).pt(compact ? 6 : 10).pb(compact ? 8 : 12).gap(6)
    .child(heading).child(body);
  if (sending) column.child(h_flex().gap(6).text_size(TS.meta()).text_color(t.muted)
    .child(missing ? "Not confirmed" : r.state === "running" ? "Running…" : r.submitted ? (r.steer && w > 465 ? "Sent to terminal · waiting for the next step" : "Sent to terminal") : "Sending…")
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
    .child(svg("mods/timeline-terminal-chat/spark.svg").size(16))
    .child(div().font_weight(600).child(view.p.name))
    .when(!!at, h => h.child(timestamp(t, at)))
    .child(div().flex_1())
    .when(!!reply?.parts.length, h => h.child(controls(view, id, source, reply.parts.join("\n\n"), t, w >= 240, reply.keys)));
}

// Preserve a single native document. Selection events return visible text,
// while Copy/Quote above use the unmodified transcript.
function prose(view, it, t, id, source) {
  const text = it.md ?? "", md = prepOnce(it.inlineFiles?.markdown ?? text);
  const { family, weight } = messageFont(text, reading);
  const colored = t.codeInk && preparedInk(md);
  const body = TextView.markdown(id, colored || md).raw_html(!!colored)
    .font_family(family).font_weight(weight).w_full().text_size(bodySize()).line_height(leading())
    .text_color(colored ? t.codeInk : t.messageText);
  const links = it.inlineFiles;
  // A native TextView can deliver the release even with a menu over it.
  if (view.filePicker) body.on_link_click(() => {});
  else if (links) {
    const groups = view.fileGroups;
    const hit = view.fileIndex.get(it.key);
    const attached = () => groups === view.fileGroups && hit?.inline === links && view.fileIndex.get(it.key) === hit &&
      view.pageRows.some(row => row.key === it.key && row.md === hit.text);
    body.on_link_click((url, cx) => {
      if (!attached() || view.filePicker || view.preview || Date.now() - (view.previewShutAt ?? 0) < 500) return;
      const file = links.targets.get(url);
      if (!file) {
        // This handler replaces native URL opening for the whole paragraph.
        if (/^https?:\/\//i.test(url)) cx.open_url(url);
        return;
      }
      if (!file.choices) return openChatFile(file, view, cx, attached);
      view.filePicker = { file, attached, point: view.filePoint, offset: 0 };
      view.consoleFocus.focus();
      cx.notify();
    });
  }
  if (view.search?.query) highlightMatches(body, colored || md, colored ? "inline" : "markdown", view.search, it.key, "body");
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

// Only matched labels need a TextView. Leave the enclosing row in charge of clicks.
function label(view, it, id, text, field, tool) {
  if (!view.search?.query || !text || !matchRanges(text, view.search.query).length) return text;
  const md = plainMd(text);
  const el = TextView.markdown(id, md).raw_html(false).selectable(false);
  return highlightMatches(el, md, "literal", view.search, it.key, field, tool);
}

// The click may clear a native selection before mouse-up. Read the settled
// selection at activation time, including the short grace period in select().
function toolControls(view, key, source, raw, title, page, t) {
  const selected = () => [key + "-cmd", key + "-output"].includes(view.selection?.id) ? view.selection.text : null;
  const copy = selected() ? "Copy selection" : page.count > 80 || page.limited
    ? `Copy ${page.count}${page.limited ? " kept" : ""} ${page.count === 1 ? "line" : "lines"}` : "Copy";
  const quote = selected() ? "Quote selection" : page.quote && page.quote !== raw ? `Quote excerpt · lines ${page.range}` : "Quote in draft";
  return h_flex().flex_none()
    .child(action("quote-" + key, quote, t, cx => view.insertQuote(source, selected() || page.quote || title, cx))
      .child(svg("mods/timeline-terminal-chat/quote.svg").size(15)))
    .child(action("copy-" + key, copy, t, cx => view.copy(key, selected() || raw || title, cx))
      .child(icon(view.copied === key ? "check" : "copy", 13))
      .when(copy !== "Copy" && view.W >= 560, h => h.child(copy)));
}

function detail(view, tool, key, source, t, rowKey) {
  const x = tool.input ?? {}, output = outputOf(tool);
  const { title, output: raw } = toolFields(tool, view.p);
  const fail = tool.status === "error" || tool.status === "denied";
  const hit = view.search?.preview;
  const focused = hit?.tool === tool.id && hit?.field === "output" && view.search?.hits[view.search.at] === hit;
  const state = "output|" + tool.id, full = view.open.has(state);
  const page = outputPage(raw, output, full, focused ? hit : null, view.search?.query);
  if (focused && view.search.aim?.key === rowKey && view.search.aim.ratio != null) {
    view.search.aim.ratio = page.ratio;
    // Search can open this tool before its first native measurement. Allow
    // for the summary, command and footer as well as the output itself.
    view.search.aim.previewHeight = (page.visible + 5) * fs(20);
  }
  const command = (x.command ? "$ " : "") + title;
  const ink = !fail && !view.search?.query;
  const cmd = ink && (x.command || x.file_path || x.code) ? toolInk(command, true) : null;
  const diff = view.p?.sdk && tool.status === "ok" && output === tool.diff;
  const color = ink && !diff ? toolInk(page.excerpt) : null;
  const props = { small: true, key: rowKey, tool: tool.id };
  const open = view.open;
  const toggleOutput = cx => {
    if (view.open !== open) return;
    toggle(open, state);
    view.selection = null;
    // Don't follow a growing tail while reading line 80. Search owns a
    // separate open set, scroll handle and measurements until Esc.
    view.pinned = false;
    view.pageAnchor = view.firstKey;
    view.scrollTurn = null;
    view.scrollDirection = 0;
    if (focused) view.seek = { key: rowKey, ratio: page.ratio };
    else if (full) view.seek = { key: rowKey, after: true, y: view.list.viewport_size().height - 50 };
    cx.notify();
  };
  return v_flex().w_full().rounded(6).border_1().border_color(t.border).bg(C.code).overflow_hidden()
    .child(h_flex().w_full().gap(6).px(10).py(5)
      .child(div().flex_1().min_w(0).child(plain(view, key + "-cmd", command, source, cmd ? "#a8d5ff" : CODE_FG,
        { ...props, field: "title", ink: cmd })))
      .child(toolControls(view, key, source, raw, title, page, { ...t, muted: "#b8bac3", foreground: "#ffffff" })))
    .when(!!raw, v => v.child(v_flex().w_full().border_t_1().border_color(C.line).px(10).py(7)
      .child(plain(view, key + "-output", page.excerpt, source, fail ? C.del : color ? "#b9c0fa" : CODE_FG,
        { ...props, field: "output", skip: page.skip, ink: color, diff }))
      .when(!!page.note, d => d.child(h_flex().w_full().flex_wrap().gap(6).pt(6).text_size(TS.meta()).text_color("#adafbb")
        .when(!!page.button, h => h.child(action("more-" + key, full ? "Return to preview" : "Expand retained output", t, toggleOutput)
          .text_color("#a8d5ff").child(icon(full ? "chevron-up" : "chevron-down", 12)).child(page.button)))
        .child(div().min_w(0).child(page.note))))));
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
        .text_color(fail ? C.del : t.messageText).truncate().child(label(view, it, key + "-name", name, "name", tool.id))))
    .child(div().flex_1().min_w(0).font_family(reading.cjk).text_size(compact ? 12 : 13).line_height("20px")
      .text_color(fail ? C.del : t.muted).when(!fail && !run, d => d.truncate()).child(label(view, it, key + "-desc", description, "description", tool.id)))
    .when(!!tool.diff?.total && state === "ok" && !compact, h => h
      .child(div().text_size(12).text_color(C.add).child("+" + tool.diff.add))
      .child(div().text_size(12).text_color(C.del).child("−" + tool.diff.del)))
    .when(!!status && !compact, h => h.child(div().flex_none().font_family(MONO()).text_size(12)
      .text_color(fail ? C.del : run ? t.working : t.muted).child(status)))
    .child(chevron(key, open, t));
  return v_flex().w_full().min_w(0).child(row)
    .when(open, v => v.child(fade(view, "detail-" + key, detail(view, tool, key, source + " · " + name, t, it.key).mb(6))));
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
  const page = it.pageSize, start = Math.min(view.fileGroups.get(key) ?? 0, Math.floor((all.length - 1) / page) * page);
  // Position within the expanded page, including the rows before the
  // matching tool. The output ratio applies only to the current detail.
  const aim = view.search?.aim;
  if (open && aim?.key === key && aim.ratio != null) {
    const index = all.findIndex(t => t.id === view.search.preview?.tool);
    if (index >= start && index < start + page) {
      aim.head = 35 + (index - start) * 35;
      aim.tail = (Math.min(start + page, all.length) - index - 1) * 35;
    }
  }
  const move = (n, cx) => { view.fileGroups.set(key, n); cx.notify(); };
  return v_flex().w_full().gap(5).child(line).when(open, v => v.child(fade(view, "detail-" + id, v_flex().w_full()
    .border_1().border_color(t.border).rounded(7).px(5).py(2)
    .children(all.slice(start, start + page).map(tool => operation(view, it, tool, t, w - 12, source)))
    .when(all.length > page, b => b.child(h_flex().justify_end().gap(8).text_size(12).text_color(t.muted)
      .when(start > 0, h => h.child(action(key + "-prev", "Previous steps", t, cx => move(start - page, cx)).child("Previous")))
      .child((start + 1) + "–" + Math.min(start + page, all.length) + " of " + all.length)
      .when(start + page < all.length, h => h.child(action(key + "-next", "More steps", t, cx => move(start + page, cx)).child("Next"))))))));
}

// A sub-agent is another speaker in the current turn. Keep short answers
// selectable in place. For a long report only the header and preview toggle
// it, so selecting text in the expanded document never closes the report.
function agentReply(view, it, t, w, id, g) {
  const { r, key } = it;
  const who = r.from?.name || r.from?.address || "Sub-agent";
  const text = r.text || "";
  const indent = g.left + g.pad + (g.compact ? 8 : 17);
  const inset = g.compact ? 9 : 13;
  const width = w - indent - g.right - inset - 2;
  // Estimate a line using the reading font size. Keep very long paragraphs
  // out of the preview and let the native label ellipsize at the actual edge.
  const trimmed = text.trim();
  const em = Math.max(1, width / bodySize());
  let units = 0, end = 0;
  for (const ch of trimmed) {
    if (ch === "\n" || ch === "\r" || units >= em * 2) break;
    units += ch >= " " && ch <= "~" ? 0.6 : 1;
    end += ch.length;
  }
  const first = trimmed.slice(0, end);
  const more = end < trimmed.length || units > em;
  const open = more && view.open.has(key);
  const bodyId = id + "-body";
  const toggleReport = (_e, cx) => {
    if (view.selection?.id === bodyId) view.selection = null;
    disclose(view, key, id, cx);
  };
  const title = open ? "Show less" : "Show more";
  const color = t.agent ?? t.accent;
  const header = h_flex().id(id).w_full().h(20).items_center().gap(8).text_size(13)
    .when(more, h => h.cursor_pointer().hover(s => s.bg(t.hover)).tooltip(title + " · " + who).on_click(toggleReport))
    .child(icon("git-branch", 15, color).flex_none())
    .child(div().id("sender-" + id).min_w(0).truncate().font_weight(600).text_color(color).child(who))
    .when(!!r.at && width >= 260, h => h.child(timestamp(t, r.at).flex_none()))
    .child(div().flex_1())
    .when(more, h => h.child(h_flex().items_center().flex_none().gap(3).text_color(t.muted).text_size(12)
      .when(width >= 205, d => d.child(title)).child(icon(open ? "chevron-up" : "chevron-down", 12))));
  const inner = v_flex().id("agent-" + id).w_full().min_w(0).pl(inset).border_l_2()
    .border_color(t.agentLine ?? t.rule).gap(6).child(header);
  const ink = t.agentText ?? t.messageText;
  if (more && !open) {
    const { family, weight } = messageFont(first, reading);
    inner.child(div().id("preview-" + id).w_full().min_w(0).truncate().font_family(family).font_weight(weight)
      .text_size(bodySize()).line_height(leading()).text_color(ink).cursor_pointer().on_click(toggleReport)
      .child(label(view, it, bodyId + "-preview", first, "out0")));
  } else {
    const body = plain(view, bodyId, text, who, ink, { key, field: "out0" });
    inner.child(open ? fade(view, "detail-" + id, div().w_full().child(body)) : body);
  }
  return v_flex().w_full().pl(indent).pr(g.right).pt(2).pb(1).child(inner);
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
    .child(div().min_w(0).truncate().text_color(r.error ? C.del : t.messageText).font_family(sub ? reading.cjk : MONO()).child(label(view, it, id + "-title", title || "Report", "title")))
    .when(many, h => h.child(div().flex_none().font_family(MONO()).text_color(t.muted).child("×" + records.length)))
    .child(div().flex_1())
    .when(pending, h => h.child(missing ? icon("circle-alert", 14, C.del) : spinner(t))
      .when(w > 385, d => d.child(missing ? "Not confirmed" : r.submitted ? "Sent to terminal" : "Sending…")))
    .when(!pending && w > 385 && !!r.at, h => h.child(timestamp(t, r.at)))
    .when(expandable, h => h.child(chevron(id, open, t)));
  return v_flex().w_full().pl(geometry.left).gap(4)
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
          .when(!!text, box => box.child(plain(view, id + "-detail-" + idx, text, sub ? who : title, rec.error ? C.del : t.muted, { key: it.key, field: "out" + idx })));
      })))));
}

// Reserve one prompt and a reply while the previous byte range is read.
// The retry state occupies exactly the same space, including in a split pane.
export function historySkeleton(t, w, loading, retry, digits = 2) {
  const { left, pad, rail } = turnLayout(w, digits);
  const width = Math.max(24, w - left - 2 * pad);
  const bar = fraction => div().h(9).w(Math.round(width * fraction)).rounded(4).bg(t.muted).opacity(0.16);
  const status = h_flex().items_center().gap(7).text_size(TS.meta()).text_color(t.muted).h(28)
    .when(loading, row => row.child(icon("spinner", 13, t.muted).spin(900)).child("Loading earlier messages…"))
    .when(!!retry, row => row.id("history-retry").rounded(5).px(7).cursor_pointer().hover(b => b.bg(t.hover))
      .on_click((_e, cx) => retry(cx)).child(icon("refresh-cw", 13, t.accent)).child("Couldn't load history · Retry"));
  return v_flex().id("history-placeholder").relative().w(w).h(168).flex_none().pl(left).gap(10)
    .child(div().absolute().top(17).bottom(54).left(rail).w(1).bg(t.rule))
    .child(h_flex().h(37).w_full().pl(pad).items_center().bg(t.question).rounded(5).child(bar(0.48)))
    .child(v_flex().pl(pad).pt(3).gap(9).child(bar(0.87)).child(bar(0.72)).child(bar(0.36)))
    .child(h_flex().w_full().justify_center().child(status));
}

export function draw(view, it, t, w) {
  const { r, kind } = it, id = "log-" + idOf(it.key);
  const g = turnLayout(w, it.digits);
  const { left, pad, right, rail, compact } = g;
  const source = [view.addr, it.n ? "Turn " + number(it.n) : "", kind === "user" ? "You" : view.p.name].filter(Boolean).join(" · ");
  const event = it.role === "event" && kind !== "divider";
  const question = !event && (kind === "user" || kind === "pending");
  const before = it.pageStart ? 0 : event ? 13 : question ? 25 : it.first ? 17 : kind === "file" || kind === "file-page" ? 0 : 11;
  const box = v_flex().w_full().relative().min_w(0).pt(before);
  const active = it.turnKey != null && view.hoverRail === it.turnKey;
  if (it.connectUp || it.connectDown) {
    // A report at the top of a clipped page starts its rail at the header.
    box.child(div().absolute().w(1).left(rail).top(it.connectUp ? 0 : before + (event ? 21 : compact ? 31 : 37))
      .bottom(it.connectDown ? 0 : 7).bg(t.rule)
      .child(div().id("rail-" + id).size_full().bg(t.prompt).opacity(active ? 1 : 0).transition("opacity", 140)));
  }
  if (kind === "hc" && !r.notice && r.text?.trim()) box.child(agentReply(view, it, t, w, id, g));
  else if (event) box.child(eventRow(view, it, t, w, id, g));
  else if (question) box.child(prompt(view, it, t, w, g, id, source));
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

// The footer expands in the transcript. An inline mention instead anchors
// the same choices at the click without changing the reader's scroll range.
export function fileChoices(view, t) {
  const picker = view.filePicker;
  const { file, point, attached, offset } = picker;
  const live = () => view.filePicker === picker && attached();
  const show = (start, cx) => {
    if (view.filePicker !== picker) return;
    view.filePicker = start == null ? null : { ...picker, offset: start };
    cx.notify();
  };
  const close = cx => show(null, cx);
  const count = file.choices.length;
  const width = Math.min(265, Math.max(1, view.W - 10));
  const x = point ? point.x / view.z : view.W / 2, y = point ? point.y / view.z : view.H / 2;
  const left = Math.max(5, Math.min(view.W - width - 5, x - 12));
  // Size the page to the larger free side so it doesn't cover the link
  // that opened it, even in a short split. Prefer below when both fit.
  const header = 45, row = 38, pager = 24, gap = 16;
  const above = y - gap - 5, below = view.H - y - gap - 5, room = Math.max(above, below);
  const size = count <= 4 && header + row * count <= room ? count :
    Math.max(1, Math.min(4, Math.floor((room - header - pager) / row)));
  const height = header + row * size + (count > size ? pager : 0);
  const top = Math.max(5, below >= height ? y + gap : y - height - gap);
  const id = "file-picker";
  const card = v_flex().id(id).w(width).p(6)
    .rounded(R.card).bg(t.popover).border_1().border_color(LOOK.color.lineStrong).shadow_lg()
    .on_mouse_down_out((_e, cx) => close(cx))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().w_full().h(31).gap(6).pl(4).text_size(TS.meta()).text_color(t.foreground)
      .child(icon("files", 13, t.dim)).child(fileLabel(baseName(file.mention) + fileAt(file)).font_weight(600))
      .child(div().flex_1())
      .when(width >= 210, h => h.child(div().flex_none().text_color(t.dim).child(`${count} locations`)))
      .child(action(id + "-close", "Close (Esc)", t, close).child(icon("x", 13))));
  locationList(card, file, t, { w: width - 14, id, start: offset, size, show, popup: true }, (choice, cx) => {
    if (!live()) return;
    close(cx);
    openChatFile(choice, view, cx, attached);
  });
  return Popup.new("file-locations", div().size(1)).absolute().left(left).top(top).anchor("top_left").content(card);
}

const fileAt = f => f.line ? ":" + f.line + (f.endLine ? "–" + f.endLine : "") : "";
const fileLabel = s => div().min_w(0).truncate().text_ellipsis_middle().child(s);

function fileRow(view, it, t, w, id) {
  const f = it.file;
  const at = fileAt(f);
  const name = baseName(f.path ?? f.mention) + at;
  const groups = view.fileGroups, currentPage = groups.get(it.origin);
  const attached = () => groups === view.fileGroups && groups.get(it.origin) === currentPage &&
    view.fileIndex.get(it.origin)?.files.includes(f) && view.pageRows.some(row => row.key === it.origin);
  if (!f.choices) {
    return div().w_full().child(action(id, f.path + at, t, cx => openChatFile(f, view, cx, attached))
      .max_w(w).text_color(t.accent).child(icon("file-text", 13))
      .child(fileLabel(name)).child(fileLabel(f.folder).text_color(t.dim)).child(icon("external-link", 12)));
  }

  // Expansion and paging belong to this particular verified set. A replacement
  // set with the same mention starts closed and invalidates old callbacks.
  const key = "locations|" + it.key, page = groups.get(key);
  const expanded = page?.file === f;
  const live = () => attached() && groups.get(key) === page;
  const show = (offset, cx) => {
    if (!live() || view.preview || Date.now() - (view.previewShutAt ?? 0) < 500) return;
    if (offset == null) groups.delete(key);
    else {
      groups.set(key, { file: f, offset });
      if (!expanded) stage(view, ["detail-" + id], cx);
    }
    cx.notify();
  };
  const count = f.choices.length;
  const row = v_flex().w_full().min_w(0)
    .child(action(id, `Choose a location for ${f.mention}${at}`, t, cx => show(expanded ? null : 0, cx))
      .max_w(w).text_color(t.accent).when(w >= 150, h => h.child(icon("files", 13)))
      .child(fileLabel(name)).child(div().flex_none().text_color(t.muted).child(w >= 235 ? `${count} locations` : String(count)))
      .child(chevron(id, expanded, t)));
  if (!expanded) return row;
  const list = v_flex().w_full().min_w(0).pl(7).border_l_1().border_color(t.rule);
  locationList(list, f, t, { w: w - 8, id, start: page.offset, size: 4, show },
    (choice, cx) => openChatFile(choice, view, cx, live));
  return row.child(fade(view, "detail-" + id, list));
}

function locationList(list, f, t, { w, id, start, size, show, popup }, pick) {
  const count = f.choices.length, at = fileAt(f), end = Math.min(count, start + size);
  for (let i = start; i < end; i++) {
    const choice = f.choices[i];
    // Include the enclosing folder for terse paths such as implement/01.
    const folder = popup && !choice.folder.includes("/") ?
      choice.path.split("/").slice(-3, -1).filter(Boolean).join(" / ") : choice.folder;
    list.child(action(id + "-choice-" + i, choice.path + at, t, cx => pick(choice, cx))
      .max_w(Math.max(1, w)).text_color(t.foreground)
      .when(popup, h => h.w_full().h(38).px(9).gap(9))
      .when(w >= 140, h => h.child(icon("folder", 13, t.dim)))
      .child(fileLabel(folder).when(popup, d => d.flex_1())).child(icon("external-link", 12, t.dim)));
  }
  if (count > size) list.child(h_flex().gap(4).items_center().text_color(t.muted).text_size(TS.meta())
    .when(popup, h => h.w_full().justify_between())
    .when(popup && start === 0, h => h.child(div().w(23)))
    .when(start > 0, h => h.child(action(id + "-before", "Previous locations", t, cx => show(Math.max(0, start - size), cx)).child(icon("chevron-left", 13))))
    .child(fileLabel(`${start + 1}–${end}/${count}`))
    .when(end < count, h => h.child(action(id + "-after", "More locations", t, cx => show(end, cx)).child(icon("chevron-right", 13))))
    .when(popup && end === count, h => h.child(div().w(23))));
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
  if (kind === "file") return fileRow(view, it, t, w, id);
  if (kind === "md") return prose(view, it, t, id, source);
  if (kind === "code") {
    const block = v_flex().w_full().py(5);
    if (!isMermaid(it.p) || !view.diagrams) return block.child(codeBlock(view, it, t, w, source));
    const key = "mmd:" + r.key + ":" + it.i;
    const d = { ...it, src: view.open.has(key), state: view.diagrams.peek(it.p.code, diagramColors())?.state ?? "wait" };
    return block.child(diagramHead(view, d, t).id(id + "-diagram").cursor_pointer().on_click((_e, cx) => { toggle(view.open, key); cx.notify(); }))
      .child(d.src ? codeBlock(view, { ...it, under: true }, t, w, source) : diagramBody(view, d, t, w, source));
  }
  if (kind === "working") return h_flex().gap(6).text_color(t.muted).text_size(TS.meta()).child(spinner(t)).child("Working…");
  return div().w_full().py(5).text_size(TS.meta()).text_color(t.dim).child(label(view, it, id, r.text ?? "", "body"));
}

/** A fenced block keeps one Copy action regardless of its reading mode. */
function codeBlock(view, it, t, w, source) {
  const p = it.p, id = `${it.r.key}:${it.i}`;
  const syntax = !it.under && !plainCode(p.lang);
  const selecting = view.selectingCode.has(it.key);
  const compact = w < 177, copied = view.copied === id;
  const card = it.under ? v_flex().w_full().rounded_b(R.md).border_l_1().border_r_1().border_b_1() : v_flex().w_full().rounded(R.md).border_1();
  return card.border_color(t.border).bg(C.code).overflow_hidden()
    .child(h_flex().h(28).px(compact ? 6 : 12).gap(5).items_center().border_b_1().border_color(t.border).text_size(TS.meta()).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(it.under ? "Source" : p.lang || "code"))
      .when(syntax, h => h.child(action("select-code-" + id, selecting ? "Show syntax colours (Esc)" : "Select text", t, cx => view.toggleCode(it.key, cx))
        .min_w(compact ? 24 : 64).justify_center()
        .when(selecting, b => b.bg("#21324e").text_color("#b9d4ff"))
        .child(selecting ? icon("check", 12) : svg("mods/timeline-terminal-chat/select-text.svg").size(12).flex_none())
        .when(!compact, b => b.child(selecting ? "Done" : "Select"))))
      .child(action("copy-code-" + id, "Copy all code", t, cx => view.copy(id, p.code, cx))
        .min_w(compact ? 24 : 57).justify_center()
        .child(icon(copied ? "check" : "copy", 12)).when(!compact, b => b.child(copied ? "Copied" : "Copy"))))
    .child(codeLines(view, it, source, p.code, t, w, view.search, syntax ? p.lang : null));
}

const previewLength = rows => rows.reduce((n, row, i) =>
  n + (i && !row.indent ? 1 : 0) + row.runs.reduce((s, run) => s + run.text.length, 0), 0);

// A match may span syntax tokens or soft wraps. Split just those runs,
// keeping the language colours and the original code used by Copy.
function codeMarks(text, query, active) {
  // An excerpt can start inside an earlier occurrence of a repeating term,
  // or end in the middle of a very long one. Anchor to the full-source hit.
  const ranges = matchRanges(active < 0 ? text : text.slice(0, active), query);
  if (active >= 0 && active < text.length && query) {
    const end = Math.min(active + query.length, text.length);
    ranges.push({ start: active, end });
    for (const r of matchRanges(text.slice(end), query)) ranges.push({ start: end + r.start, end: end + r.end });
  }
  // A repeated letter in a minified file can yield thousands of contiguous
  // highlights. Paint each uninterrupted background only once.
  const marks = [];
  for (const r of ranges) {
    const last = marks.at(-1);
    if (last?.end === r.start && last.start !== active && r.start !== active) last.end = r.end;
    else marks.push(r);
  }
  return marks;
}

// Split only the painted runs at match boundaries. Offsets count the source
// characters, never the visual wrap or the spaces occupied by a tab.
function syntaxLines(rows, marks, active, size) {
  let pos = 0, index = 0;
  // Herdr uses a 13 px monospace face for selectable fences by default.
  // Keep the 12 px syntax font but give it the same baseline spacing.
  const lineHeight = Math.round(scaled(13, reading.size / 14) * reading.leading);
  return v_flex().w_full().min_w(0).px(14).py(14.5).font_family(reading.code).font_weight(reading.weight)
    .text_size(size).line_height(`${lineHeight}px`).text_color(CODE_FG)
    .children(rows.map(({ runs, indent }, i) => {
      if (i && !indent) pos++;
      const line = h_flex().w_full().min_w(0).items_start().flex_wrap();
      if (!runs.length) line.child(" ");
      for (const run of runs) {
        const start = pos, end = start + run.text.length;
        while (pos < end) {
          while (marks[index]?.end <= pos) index++;
          const mark = marks[index], inside = mark && mark.start <= pos;
          const stop = Math.min(end, inside ? mark.end : mark?.start ?? end);
          line.child(div().min_w(0).text_color(C.syntax[run.kind] ?? CODE_FG)
            .when(!!inside, d => d.bg(mark.start === active ? activeMark : otherMark))
            .child(run.text.slice(pos - start, stop - start)));
          pos = stop;
        }
      }
      return line;
    }));
}

function selectableCode(view, id, source, text, marks, active, size) {
  // Use a fence longer than any possible closing fence in the excerpt.
  // Never interpret the agent's markup, links or embedded images.
  let length = 3;
  for (const m of text.matchAll(/~{3,}/g)) length = Math.max(length, m[0].length + 1);
  const fence = "~".repeat(length), prefix = length + 1;
  const el = TextView.markdown(id, fence + "\n" + text + "\n" + fence)
    .raw_html(false).selectable(true).scrollable(false).w_full().min_w(0)
    .font_family(reading.code).font_weight(reading.weight).text_size(size).line_height(`${size * reading.leading}px`).text_color(CODE_FG);
  for (const r of marks) el.highlight_range(prefix + r.start, prefix + r.end, r.start === active ? activeMark : otherMark);
  return select(view, el, id, source, { text, prefix });
}

// Both modes use the same preview and original UTF-16 offsets. Changing
// modes must not change which part of a long file is visible or searchable.
function codeLines(view, it, source, code, t, w, search, lang) {
  const key = it.key, id = "log-" + idOf(key);
  const size = scaled(LOOK.reading.codeSize, reading.size / 14);
  // Allow the same two insets and mono advance as the native selection.
  const cols = Math.max(8, Math.floor((w - 30) / (size * 0.6)));
  let { rows, clipped } = codePreview(code, lang, cols, CODE_LINES);
  let start = 0, active = -1;
  if (search?.query || search?.preview?.key === key) {
    const current = search.hits[search.at], hit = current ?? search.preview;
    const at = hit?.key === key ? hit.offset : -1;
    const query = search.query;
    // Preserve the preview limits even when the match is deep in a minified file.
    if (clipped && at >= 0 && at + Math.max(1, query.length) > previewLength(rows)) {
      // Keep the lines leading up to the match when space permits. Limit
      // the look-back for minified files so the target still fits on screen.
      const lower = Math.max(0, at - Math.min(4096, cols * 20));
      let cursor = code.lastIndexOf("\n", at - 1) + 1;
      for (let i = 0; i < 20 && cursor > 0; i++) {
        const prev = code.lastIndexOf("\n", cursor - 2) + 1;
        if (prev < lower || prev >= cursor) break;
        cursor = prev;
      }
      start = cursor < lower ? Math.max(0, at - cols * 2) : cursor;
      if (/[\uDC00-\uDFFF]/.test(code[start])) start--;
      rows = codePreview(code.slice(start), lang, cols, CODE_LINES).rows;
      // Give up leading context before truncating the match itself.
      if (at > start && at + query.length > start + previewLength(rows)) {
        start = at;
        rows = codePreview(code.slice(start), lang, cols, CODE_LINES).rows;
      }
    }
    if (current?.key === key) active = at - start;
    if (active >= 0 && search.aim?.key === key && search.aim.ratio != null) {
      let end = 0;
      for (const [i, row] of rows.entries()) {
        if (i && !row.indent) end++;
        for (const run of row.runs) end += run.text.length;
        if (end > active) { search.aim.ratio = (i + 0.5) / rows.length; break; }
      }
    }
  }
  const text = clipped ? code.slice(start, start + previewLength(rows)) : code;
  const marks = search?.query ? codeMarks(text, search.query, active) : [];
  return v_flex().w_full().min_w(0)
    .child(lang && !view.selectingCode.has(key) ? syntaxLines(rows, marks, active, size)
      : selectableCode(view, id, source, text, marks, active, size))
    .when(clipped, v => v.child(div().px(12).py(6).text_size(TS.meta()).text_color(t.dim).child("… Preview shortened · Copy includes all code")));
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
function diagramBody(view, it, t, w, source) {
  const e = view.diagrams.want(it.p.code, diagramColors());
  const card = v_flex().w_full().rounded_b(R.md).border_l_1().border_r_1().border_b_1().border_color(t.border).bg(C.code).overflow_hidden();
  if (e?.state === "ok" && it.state === "ok") {
    const rel = view.thumb(e.path, true);
    const size = fitDiagram(e.w, e.h, w - 30, DIAGRAM_H);
    return card.items_center().p(14).id(idOf("preview-" + it.key)).cursor_pointer()
      .on_click((_e, cx) => view.openPreview([e.path], 0, cx, "Mermaid", { [e.path]: { w: e.w, h: e.h } }))
      .child(rel ? image(rel).w(size.w).h(size.h) : div().w(size.w).h(size.h));
  }
  const text = e?.state === "text" && e.ascii ? e.ascii : it.p.code;
  return card
    .when(e?.state === "text", (v) => v.child(div().px(14).pt(10).text_size(TS.meta()).text_color(t.dim).child(`Not drawn: ${e.error}`)))
    .child(codeLines(view, it, source, text, t, w));
}

export { clock, baseName };
