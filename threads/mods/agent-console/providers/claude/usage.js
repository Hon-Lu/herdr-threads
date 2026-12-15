// Context and usage snapshots, plus reversible edits to Claude Code’s status line.
/** Claude Code keeps this much of the window free: room for the summary it writes (at most 20K
 *  output tokens) and a 13K buffer. /context shows the two together as "Autocompact buffer". */
export const COMPACT_RESERVE = 33000;



/** The context window: what the status line said (exact), else from the model and what's used.
 *  Claude 5 models (the status line says 1M for them), a model named with [1m], or more used than
 *  200K fits, mean 1M; so does a share on the screen ("context 20%") only 1M explains. */
export function contextWindow({ saved = null, model = null, used = null, screenPct = null } = {}) {
  const exact = saved?.context_window?.context_window_size;
  if (Number.isFinite(exact) && exact > 0) return exact;
  if (/\[1m\]/i.test(String(model ?? ""))) return 1000000;
  const gen = /claude-(?:opus|sonnet|haiku|fable)-(\d+)/i.exec(String(model ?? ""));
  if (gen && Number(gen[1]) >= 5) return 1000000;
  if (Number.isFinite(used) && used > 200000) return 1000000;
  if (Number.isFinite(used) && Number.isFinite(screenPct) && screenPct > 0 && used / (screenPct / 100) > 400000) return 1000000;
  return 200000;
}

/** The context in numbers: { used, window, pct, compactAt, left } (left: tokens until auto-compact). */
export function contextInfo(used, window) {
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0) return null;
  const compactAt = Math.max(0, window - COMPACT_RESERVE);
  return { used, window, pct: Math.min(100, Math.round(used / window * 100)), compactAt, left: Math.max(0, compactAt - used) };
}

// Missing data is distinct from Claude reporting zero. Older relays can write
// numeric strings, and resets_at may be Unix seconds or milliseconds.
function number(value) {
  return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
}

export function limitOf(value) {
  const pct = number(value?.used_percentage);
  if (!Number.isFinite(pct)) return null;
  const reset = number(value.resets_at);
  const ms = reset < 1e11 ? reset * 1000 : reset;
  const resetsAt = ms > 0 && ms <= 8.64e15 ? ms : null;
  return { pct: Math.min(100, Math.max(0, Math.round(pct))), resetsAt };
}

export function readSaved(text, session) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!session || j?.session_id !== session) return null;
  return {
    session, at: Number(j.at) || 0, context_window: j.context_window ?? null,
    five: limitOf(j.rate_limits?.five_hour), seven: limitOf(j.rate_limits?.seven_day),
  };
}

// Recognise a relay only at the beginning of the command. Embedded references
// to a script in the user's own command are not evidence that we installed it.
const wrapper = /^(?:node|python3?|powershell(?:\s+-\w+(?:\s+Bypass)?)+)\s+"([^"]+?[\\/]mods[\\/])((?:agent-console|terminal-chat|agent-chat)[\\/]providers[\\/]claude|threads-chat|agent-chat)[\\/]usage-relay\.(?:cjs|py|ps1)"\s+("[^"]+"|\S+)(\s+--quiet|\s+\|\s+[\s\S]+)?$/i;

export function relayParts(command) {
  const m = wrapper.exec(String(command ?? "").trim());
  if (!m) return null;
  const name = m[2].split(/[\\/]/)[0].toLowerCase();
  const root = m[1].replace(/\\/g, "/").slice(0, -6);
  const data = m[3].replace(/^"|"$/g, "").replace(/\\/g, "/");
  return { root, name, data, suffix: m[4] ?? "" };
}
export const isRelay = command => !!relayParts(command);

/** The command to put in statusLine: the relay, then (piped, so it runs in the shell Claude Code
 *  uses, as before) the person's own command. Grouped in ( ) when it chains commands itself. */
export function relayCommand(relay, original) {
  const own = String(original ?? "").trim();
  if (!own) return `${relay} --quiet`;
  return `${relay} | ${/[|&;]/.test(own) ? `(${own})` : own}`;
}

/** Recover the downstream command if the original settings snapshot was lost. */
export function ownCommand(command) {
  const suffix = relayParts(command)?.suffix.trim();
  if (!suffix?.startsWith("|")) return null;
  const rest = suffix.slice(1).trim();
  return /^\(.*\)$/s.test(rest) && /[|&;]/.test(rest) ? rest.slice(1, -1) : rest;
}

// Where a JSON value ends, from its first character; -1 when it doesn't parse that far.
function valueEnd(text, i) {
  const c = text[i];
  if (c === '"') {
    for (let j = i + 1; j < text.length; j++) { if (text[j] === "\\") j++; else if (text[j] === '"') return j + 1; }
    return -1;
  }
  if (c === "{" || c === "[") {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      const d = text[j];
      if (d === '"') { const e = valueEnd(text, j); if (e < 0) return -1; j = e - 1; }
      else if (d === "{" || d === "[") depth++;
      else if (d === "}" || d === "]") { depth--; if (depth === 0) return j + 1; }
    }
    return -1;
  }
  const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
  return m ? i + m[0].length : -1;
}
const lastOf = (list, key) => { for (let i = list.length - 1; i >= 0; i--) if (list[i].key === key) return list[i]; return null; };
const skipWs = (text, i) => { while (i < text.length && /\s/.test(text[i])) i++; return i; };

/** The top-level members of a JSON object's text, in order: { key, start, colon, vStart, vEnd }
 *  (start: the key's quote). null when the text isn't one object. */
export function members(text) {
  try { JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return null; }
  let i = skipWs(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (text[i] !== "{") return null;
  const out = [];
  i = skipWs(text, i + 1);
  if (text[i] === "}") return skipWs(text, i + 1) === text.length ? { list: out, open: text.indexOf("{"), close: i } : null;
  for (;;) {
    if (text[i] !== '"') return null;
    const kEnd = valueEnd(text, i);
    if (kEnd < 0) return null;
    let key;
    try { key = JSON.parse(text.slice(i, kEnd)); } catch { return null; }
    const colon = skipWs(text, kEnd);
    if (text[colon] !== ":") return null;
    const vStart = skipWs(text, colon + 1);
    const vEnd = valueEnd(text, vStart);
    if (vEnd < 0) return null;
    out.push({ key, start: i, vStart, vEnd });
    i = skipWs(text, vEnd);
    if (text[i] === ",") { i = skipWs(text, i + 1); continue; }
    if (text[i] === "}") return skipWs(text, i + 1) === text.length ? { list: out, open: text.indexOf("{"), close: i } : null;
    return null;
  }
}

// The file's own way of writing: its line ending and the indent of a top-level member.
function styleOf(text, m) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const first = m.list[0];
  let indent = "  ";
  if (first) { const ls = text.lastIndexOf("\n", first.start); indent = text.slice(ls + 1, first.start); if (/\S/.test(indent)) indent = ""; }
  return { nl, indent };
}
// A value written as the file writes: nested lines indented one more step than the member.
function writeValue(value, { nl, indent }) {
  const step = indent || "  ";
  return JSON.stringify(value, null, step).split("\n").join(nl + indent);
}

/** Claude's settings with the relay in statusLine. Returns { text, original } (original: the old
 *  value's text exactly as written, or null when there was none), or { error }, or { same: true }
 *  when the relay is in already. Nothing else in the file changes. */
export function wrapSettings(text, relay) {
  const src = text ?? "";
  if (!src.trim()) {
    const value = { type: "command", command: relayCommand(relay, null) };
    return { text: `{\n  "statusLine": ${writeValue(value, { nl: "\n", indent: "  " })}\n}\n`, original: null, created: true };
  }
  const m = members(src);
  if (!m || m.list.filter(x => x.key === "statusLine").length > 1) return { error: "Claude’s settings.json is invalid or has duplicate statusLine entries. No changes made." };
  const style = styleOf(src, m);
  const at = lastOf(m.list, "statusLine");
  if (at) {
    let old;
    try { old = JSON.parse(src.slice(at.vStart, at.vEnd)); } catch { return { error: "statusLine in Claude's settings.json can't be read" }; }
    if (old && typeof old === "object" && isRelay(old.command)) return { same: true };
    if (old != null && (old.type !== "command" || typeof old.command !== "string")) return { error: "Unsupported Claude Code status line. No changes made." };
    if (/usage-relay\.(?:cjs|py|ps1)\b/i.test(old?.command ?? "")) return { error: "Unrecognized status line relay. No changes made." };
    const own = old?.command ?? null;
    const value = old && typeof old === "object" ? { ...old, type: "command", command: relayCommand(relay, own) } : { type: "command", command: relayCommand(relay, null) };
    return { text: src.slice(0, at.vStart) + writeValue(value, style) + src.slice(at.vEnd), original: src.slice(at.vStart, at.vEnd) };
  }
  const value = writeValue({ type: "command", command: relayCommand(relay, null) }, style);
  const last = m.list.at(-1);
  if (!last) return { text: src.slice(0, m.close) + `${style.nl}${style.indent || "  "}"statusLine": ${value}${style.nl}` + src.slice(m.close), original: null };
  return { text: src.slice(0, last.vEnd) + `,${style.nl}${style.indent}"statusLine": ${value}` + src.slice(last.vEnd), original: null };
}

/** Change only the runner and destination. Keep its entire pipe exactly as
 * written, including shell quoting, command chains and --quiet arguments. */
export function migrateSettings(text, relay) {
  const root = members(text);
  if (!root || root.list.filter(x => x.key === "statusLine").length !== 1) throw new Error("Ambiguous Claude status line.");
  const line = lastOf(root.list, "statusLine");
  const value = members(text.slice(line.vStart, line.vEnd));
  if (!value || value.list.filter(x => x.key === "command").length !== 1) throw new Error("Ambiguous status line command.");
  const at = lastOf(value.list, "command");
  const start = line.vStart + at.vStart, end = line.vStart + at.vEnd;
  const parts = relayParts(JSON.parse(text.slice(start, end)));
  if (!parts?.suffix) throw new Error("Unrecognized status line relay.");
  return text.slice(0, start) + JSON.stringify(relay + parts.suffix) + text.slice(end);
}

/** Claude's settings with statusLine as it was: `original` its old text (null: there was none;
 *  undefined: not known, so taken out of the relay command). Returns { text }, { same: true }
 *  when the relay isn't there (the person changed it since: theirs stays), or { error }. */
export function unwrapSettings(text, original) {
  const src = text ?? "";
  const m = members(src);
  if (!m || m.list.filter(x => x.key === "statusLine").length > 1) return { error: "Claude’s settings.json is invalid or has duplicate statusLine entries. No changes made." };
  const at = lastOf(m.list, "statusLine");
  if (!at) return { same: true };
  let now;
  try { now = JSON.parse(src.slice(at.vStart, at.vEnd)); } catch { return { same: true }; }
  if (!now || typeof now !== "object" || !isRelay(now.command)) return { same: true };
  if (original === undefined) {
    const own = ownCommand(now.command);
    if (own) {
      const value = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, k === "command" ? own : v]));
      return { text: src.slice(0, at.vStart) + writeValue(value, styleOf(src, m)) + src.slice(at.vEnd) };
    }
    original = null;
  }
  if (original != null) return { text: src.slice(0, at.vStart) + original + src.slice(at.vEnd) };
  // There was none: the member goes, with the comma that joined it.
  const i = m.list.indexOf(at);
  if (i > 0) return { text: src.slice(0, m.list[i - 1].vEnd) + src.slice(at.vEnd) };
  if (m.list.length > 1) return { text: src.slice(0, at.start) + src.slice(m.list[1].start) };
  return { text: src.slice(0, m.open + 1) + src.slice(m.close) };
}
