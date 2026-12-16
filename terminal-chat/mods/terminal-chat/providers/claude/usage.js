// Chat mode's usage: the context the conversation fills, and the 5-hour and 7-day limits.
// The context comes from the log (the last reply's tokens). The limits only reach Claude Code's
// status line command, so with "Usage limits in chat" on the chat puts its relay
// (usage-relay.cjs, .py or .ps1 beside this file) in front of that command: the relay saves what
// Claude Code hands it, one file per session, and passes the same text on to the person's own
// status line, whose output is the screen's as before. Only `statusLine` in Claude's settings.json
// changes; the rest of the file stays byte for byte, and turning the switch off puts the old
// value back as it was written. No imports but meter.js: tests/chat.test.mjs runs these rules.
import { level } from "../../meter.js";

/** Claude Code keeps this much of the window free: room for the summary it writes (at most 20K
 *  output tokens) and a 13K buffer. /context shows the two together as "Autocompact buffer". */
export const COMPACT_RESERVE = 33000;

// Provider IDs can wrap the same name, e.g. us.anthropic.claude-opus-4-8 or
// claude-sonnet-4-5@20250929. Don't mistake a date for a minor version.
const MODEL = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?\b/;
function modelKey(model) {
  const id = String(model ?? "").toLowerCase().replace(/\[1m\]$/, "");
  return MODEL.exec(id)?.[0] ?? id;
}

/** A native 1M window has a different default from the optional [1m] on 4.6. */
function nativeMillion(model) {
  const m = MODEL.exec(String(model ?? "").toLowerCase());
  if (!m) return false;
  const major = Number(m[2]), minor = Number(m[3] ?? 0);
  if (m[1] === "opus") return major > 4 || (major === 4 && minor >= 7);
  if (m[1] === "haiku") return major > 5 || (major === 5 && minor >= 5);
  return m[1] === "fable" || major >= 5;
}

/** The context window: what the status line said (exact), else from the model and what's used.
 *  A native 1M model, a model named with [1m], or more used than
 *  200K fits, mean 1M; so does a share on the screen ("context 20%") only 1M explains. */
export function contextWindow({ saved = null, model = null, used = null, screenPct = null } = {}) {
  const exact = saved?.context_window?.context_window_size;
  if (Number.isFinite(exact) && exact > 0) return exact;
  if (nativeMillion(model) || /\[1m\]/i.test(String(model ?? ""))) return 1000000;
  if (Number.isFinite(used) && used > 200000) return 1000000;
  if (Number.isFinite(used) && Number.isFinite(screenPct) && screenPct > 0 && used / (screenPct / 100) > 400000) return 1000000;
  return 200000;
}

/** Files in precedence order. A per-model /autocompact wins within its file, and an
 *  explicit "auto" stops the search even when a lower scope specifies a number. */
export function compactSetting(settings, model) {
  const key = modelKey(model);
  for (const file of Array.isArray(settings) ? settings : [settings]) {
    const models = file?.modelSettings ?? {};
    const own = models[key] ?? Object.entries(models).find(([k]) => modelKey(k) === key)?.[1];
    if (own?.autoCompactWindow === "auto") return null;
    for (const v of [own?.autoCompactWindow, file?.autoCompactWindow]) {
      if (Number.isFinite(v) && v >= 100000) return v;
    }
  }
  return null;
}

/** The context in numbers: { used, window, pct, compactAt, left } (left: tokens until auto-compact). */
export function contextInfo(used, window, setting = null, { model, version } = {}) {
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0) return null;
  // https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds
  // Older clients and sessions resumed above 400K can run to 1M. The transcript
  // can't distinguish every raised limit, so estimate from the last reply.
  const [major, minor, patch] = String(version).split(".").map((v) => parseInt(v, 10));
  const older = major < 2 || (major === 2 && (minor < 1 || (minor === 1 && patch < 334)));
  const auto = nativeMillion(model) && !older && used <= 400000 ? 400000 : window;
  const compactAt = Math.max(0, Math.min(window, setting ?? auto) - COMPACT_RESERVE);
  return { used, window, pct: Math.min(100, Math.round(used / window * 100)), compactAt, left: Math.max(0, compactAt - used) };
}


/** A limit as the card shows it: { pct, level, resetsAt (ms), passed }, or null when absent. */
export function limitOf(x, now = Date.now()) {
  const pct = Number(x?.used_percentage);
  if (!Number.isFinite(pct)) return null;
  const r = Number(x?.resets_at);
  // resets_at is in seconds; a number in milliseconds is taken as it is.
  const resetsAt = Number.isFinite(r) && r > 0 ? (r < 1e11 ? r * 1000 : r) : null;
  const passed = resetsAt != null && resetsAt <= now;
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return { pct: p, level: level(p), resetsAt, passed };
}

/** A saved status line file: { at, session, window, five, seven } (five/seven: limitOf), or null. */
export function readSaved(text, now = Date.now()) {
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { return null; }
  if (!j || typeof j !== "object") return null;
  return {
    at: Number(j.at) || null,
    session: j.session_id ?? null,
    context_window: j.context_window ?? null,
    five: limitOf(j.rate_limits?.five_hour, now),
    seven: limitOf(j.rate_limits?.seven_day, now),
  };
}

// ---------------------------------------------------------------- Claude's settings.json

export { relayParts, isRelay, relayCommand, ownCommand, members, wrapSettings, migrateSettings, unwrapSettings } from "./status-line.js";
