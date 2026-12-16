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

export { relayParts, isRelay, relayCommand, ownCommand, members, wrapSettings, migrateSettings, unwrapSettings } from "./status-line.js";
