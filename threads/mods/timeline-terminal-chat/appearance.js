import { LOOK } from "./look.js";
import { fontFrom } from "./rich.js";

const hundredth = n => Math.round((n + Number.EPSILON) * 100) / 100;

// A saved override may outlive a font installation. Leave missing values
// unset so the defaults still respond to pane width and available families.
export function normalizeReading(value, installed) {
  const prefs = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return prefs;
  const { size, weight, leading } = value;
  if (value.follow === true) prefs.follow = true;
  for (const field of ["latin", "cjk", "code"]) {
    const family = value[field];
    if (typeof family === "string" && family.trim() && installed?.has(family)) prefs[field] = family;
  }
  if (Number.isInteger(size) && size >= 11 && size <= 24) prefs.size = size;
  if (Number.isInteger(weight) && weight >= 300 && weight <= 700 && weight % 100 === 0) prefs.weight = weight;
  if (Number.isFinite(leading) && leading >= 1.3 && leading <= 2.2) prefs.leading = hundredth(leading);
  return prefs;
}

export function resolveAppearance(s, mode, installed, width, prefs = {}) {
  const base = LOOK.reading;
  const uiSize = width < 810 ? 14 : base.uiSize;
  const style = { ...base, uiSize, uiWeight: base.weight };
  if (mode === "terminal" || prefs?.follow === true) {
    const { size, weight } = fontFrom(s);
    const family = s?.font_family || base.tool;
    Object.assign(style, { latin: family, cjk: family, code: family, tool: family, size, weight, cjkWeight: weight });
    style.line = hundredth(size * base.leading);
  } else {
    const custom = normalizeReading(prefs, installed);
    const available = (...names) => names.find(name => installed?.has(name)) ?? names.at(-1);
    style.latin = custom.latin ?? available(base.latin, "Helvetica Neue", "Geist");
    style.cjk = custom.cjk ?? available(base.cjk, "Microsoft JhengHei UI", "PingFang TC", "Noto Sans CJK TC", style.latin);
    style.code = custom.code ?? available(base.code, base.tool);
    style.weight = style.cjkWeight = custom.weight ?? base.weight;
    style.size = custom.size ?? base.size;
    // Auto uses 24 px lines at 14 px. Code has its own default spacing.
    style.leading = custom.leading ?? base.leading;
    style.line = custom.leading == null ? Math.round(style.size * 1.72) : hundredth(style.size * style.leading);
  }
  return { ...style, key: JSON.stringify(style) };
}

// Only the console in Threads dark gets these reading surfaces. Other themes
// keep their own foreground / background pairs, especially on light canvases.
export function consoleTheme(t) {
  const { text, canvas, bubble } = LOOK.reading;
  return t.canvas?.toLowerCase() === "#111113"
    ? { ...t, canvas, messageText: text, messageBubble: bubble, inlineInk: LOOK.color.highlight, codeInk: LOOK.color.codeInline, skillInk: LOOK.color.skill,
        agent: LOOK.color.agent, agentLine: LOOK.color.agentLine, agentText: LOOK.color.agentText,
        question: "#1e1e23", prompt: "#9ec1fc", author: "#f0a47c", rule: "#373943" }
    : { ...t, messageText: t.foreground, messageBubble: t.popover, question: t.raised, prompt: t.accent, author: t.foreground, rule: t.border };
}

// One native TextView has one family. Keep a whole paragraph, table or list
// together so selection, links and Markdown layout still work.
const CJK = /[\p{Script=Han}\u3100-\u312f\u3000-\u303f\uff01-\uff60]/u;
export function messageFont(text, style) {
  return CJK.test(text) ? { family: style.cjk, weight: style.cjkWeight }
    : { family: style.latin, weight: style.weight };
}

// Use the whole pane. Leave room for the native scrollbar at the right edge.
export function readingColumn(pane) {
  const inset = pane <= 670 ? 10 : LOOK.reading.inset;
  return { inset, w: Math.max(1, pane - 2 * inset) };
}

// The gutter occupies a fixed width, independent of transcript contents.
// At high turn counts, add room for all digits without shifting individual replies.
export function turnLayout(w, digits = 2) {
  const compact = w <= 650;
  const extra = Math.max(0, digits - 2) * 8;
  const left = (compact ? 33 : 46) + extra;
  const pad = compact ? 11 : 15;
  return { compact, left, pad, right: compact ? 8 : pad, rail: (compact ? 12 : 16) + extra / 2 };
}

// Files are inserted after pagination, so attach them to their originating
// row here. One pair of controls belongs to the visible response, including
// its text before/after tools. Never serialize the display markup to the draft.
export function presentPage(items, minDigits = 2) {
  let parent, reply;
  const digits = Math.max(minDigits, String(items.reduce((n, it) => Math.max(n, it.n || 0), 0)).length);
  return items.map((it, i) => {
    const file = it.kind === "file" || it.kind === "file-page";
    const row = file && parent
      ? { ...it, n: parent.n, role: parent.role, turnKey: parent.turnKey,
          connectUp: parent.n > 0, connectDown: parent.connectDown }
      : { ...it };
    if (file && parent) parent.connectDown = parent.n > 0;
    if (row.kind === "pending" && !row.r.images?.length && (row.r.fromPicker || (!row.r.skill && /^[!/]/.test(row.r.text)))) {
      row.role = "event";
    }
    parent = row;
    row.digits = digits;
    row.pageStart = i === 0;
    if (row.role === "assistant") {
      if (row.first || !reply) reply = { parts: [], keys: [] };
      row.reply = reply;
      if (row.kind === "md" || row.kind === "code") {
        const body = row.p?.md ?? row.md ?? row.p?.code;
        if (body) { reply.parts.push(body); reply.keys.push(row.key); }
      }
    } else reply = null;
    return row;
  });
}
