// Claude Code has one statusLine per config. The views own their display
// switches independently and share only this local collection/restore protocol.
// install.ps1 copies this file and status-line.js into both standalone packages.
import { appHome, layoutOptions, readTextFile, writeTextFile, window, checking } from "herdr";
import { mkdir } from "fs/promises";
import { relayParts, ownCommand, wrapSettings, unwrapSettings, migrateSettings } from "./status-line.js";

const TIMELINE = "timeline-terminal-chat", CHAT = "terminal-chat";
const legacy = { [TIMELINE]: ["agent-console"], [CHAT]: ["threads-chat", "agent-chat"] };
const optionKey = id => id === TIMELINE ? "timeline_usage_limits" : "usage_limits";
const slash = s => s.replace(/\\/g, "/").replace(/\/+$/, "");
const folder = name => `${slash(appHome())}/data/${name}`;
const options = name => folder(name) + "/options.json";
const state = () => folder("threads-claude-usage") + "/relay.json";
const samePath = (a, b) => window()?.platform === "windows"
  ? slash(a).toLowerCase() === slash(b).toLowerCase() : slash(a) === slash(b);

function object(text) {
  const j = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("Expected a JSON object.");
  return j;
}

async function readOption(id) {
  for (const name of [id, ...legacy[id]]) {
    const text = await readTextFile(options(name));
    if (text != null) return object(text).usage_limits === true;
  }
  return false;
}

// A second window can finish the same transition between our read and write.
async function writeOnce(file, after, before) {
  try { await writeTextFile(file, after, before); }
  catch (error) { if (await readTextFile(file) !== after) throw error; }
}

async function writeOption(id, on) {
  const file = options(id), before = await readTextFile(file);
  const obj = before == null ? {} : object(before);
  if (obj.usage_limits === on || (before == null && !on && !await readOption(id))) return;
  await mkdir(folder(id), { recursive: true });
  await writeOnce(file, JSON.stringify({ ...obj, usage_limits: on }, null, 2), before);
}

async function oldRecord(name) {
  const text = await readTextFile(folder(name) + "/usage/relay.json");
  return text == null ? null : object(text);
}

// Use a saved value only when the status line itself is still what was written.
// A change elsewhere in settings.json must survive. If the user changed the
// downstream command or its options, preserve that version instead.
function restore(text, line, record) {
  const expected = record?.wrote && object(record.wrote).statusLine;
  const matches = expected && JSON.stringify(line) === JSON.stringify(expected);
  const original = matches ? record.original : undefined;
  if (original != null) JSON.parse(original);
  const result = unwrapSettings(text, original);
  if (result.error) throw new Error(result.error);
  const unwrapped = result.text ?? text;
  // Restore whitespace too, but never use the whole backup if another field
  // differs, even if the recovery file was edited out of band.
  if (matches && text === record.wrote && typeof record.before === "string" &&
      JSON.stringify(object(record.before.trim() || "{}")) === JSON.stringify(object(unwrapped))) return record.before;
  return unwrapped;
}

function verifiedRelay(command) {
  const parts = relayParts(command);
  return parts?.suffix && samePath(parts.root, appHome()) &&
    samePath(parts.data, folder(parts.name) + "/usage") && !relayParts(ownCommand(command));
}

async function apply(id, locate, on, peerOn) {
  const previous = await readTextFile(state());
  let record = previous == null ? null : object(previous);
  if (!record) {
    for (const name of [id, ...legacy[id], id === CHAT ? TIMELINE : CHAT, ...legacy[id === CHAT ? TIMELINE : CHAT]]) {
      const old = await oldRecord(name);
      if (old && !old.disabled) { record = old; break; }
    }
  }
  const active = on || peerOn;
  if (!active && (!record || record.disabled)) return { ok: true };
  const { path, command } = await locate();
  if (record?.settings && !record.disabled && !samePath(record.settings, path)) {
    throw new Error("Claude’s configuration folder changed. Restore the original folder before changing usage limits.");
  }
  const current = await readTextFile(path);
  const line = current?.trim() ? object(current).statusLine : null;
  const parts = relayParts(line?.command);
  if (parts) {
    if (!verifiedRelay(line.command)) {
      throw new Error("Claude’s status line points to another or nested relay. No changes made.");
    }
    if (!record?.wrote || object(record.wrote).statusLine?.command !== line.command) {
      const old = await oldRecord(parts.name);
      if (old?.settings && samePath(old.settings, path) && old.wrote && object(old.wrote).statusLine?.command === line.command) record = old;
    }
    // Keep a working collector in place even when the view that installed it
    // is disabled. The final switch is responsible for undoing the change.
    if (active && (parts.name === CHAT || parts.name === TIMELINE) &&
        record?.wrote && record.settings && !record.disabled && samePath(record.settings, path) &&
        object(record.wrote).statusLine?.command === line.command &&
        (parts.name === id || await readTextFile(slash(appHome()) + "/mods/" + parts.name + "/mod.json") != null)) {
      return { ok: true, path };
    }
  } else if (active && record?.wrote && !record.disabled) {
    throw new Error("Claude’s status line changed. Turn both usage limits off and on to use the new command.");
  }
  const before = parts ? restore(current, line, record) : current;
  const dir = folder("threads-claude-usage");
  await mkdir(dir, { recursive: true });
  if (!active) {
    if (parts && before !== current) await writeOnce(path, before, current);
    await writeOnce(state(), JSON.stringify({ disabled: true }), previous);
    return { ok: true, path, restored: !!parts };
  }

  const wrapped = wrapSettings(before, command);
  if (wrapped.error || wrapped.same) throw new Error(wrapped.error || "Unexpected nested status line relay.");
  const wrote = parts ? migrateSettings(current, command) : wrapped.text;
  if (current === wrote && previous != null && record.wrote === wrote) return { ok: true, path };
  const next = JSON.stringify({ settings: path, before, original: wrapped.original, wrote });
  // Herdr reads text up to 1 MiB. Keep a readable backup before changing the
  // command. The two compare-and-swap writes reject concurrent file edits.
  if (encodeURIComponent(next).replace(/%../g, ".").length > 1048576) throw new Error("Claude’s settings are too large to back up safely.");
  try { await writeTextFile(state(), next, previous); }
  catch (error) {
    // A competing package can choose another runner. Accept only a complete,
    // matching transaction and never replay a stale edit to the user's file.
    const winner = object(await readTextFile(state()) ?? "{}");
    if (winner.settings && samePath(winner.settings, path) && winner.before === before && winner.wrote &&
        verifiedRelay(object(winner.wrote).statusLine?.command) && await readTextFile(path) === winner.wrote) {
      return { ok: true, path };
    }
    throw error;
  }
  if (wrote !== current) {
    try { await writeTextFile(path, wrote, current); }
    catch (e) {
      await writeTextFile(state(), previous ?? JSON.stringify(record ?? { disabled: true }), next).catch(() => null);
      throw e;
    }
  }
  return { ok: true, path };
}

export function createCollector(id, locate) {
  const peer = id === CHAT ? TIMELINE : CHAT;
  const option = name => {
    const value = layoutOptions()?.[optionKey(name)];
    return typeof value === "boolean" ? value : null;
  };
  let own = null, revision = 0, applied = null, running = null, last = null;
  const key = () => JSON.stringify([option(id) ?? own, option(peer)]);
  async function load(again = false) {
    if (!again && own != null) return own;
    const rev = revision, result = await readOption(id);
    if (rev === revision) own = result;
    return own;
  }
  async function set(on) {
    await writeOption(id, Boolean(on));
    revision++;
    return own = Boolean(on);
  }

  // A removed view can cancel a pending task without resolving its promise.
  function sync(done, force = false, finished) {
    if (checking()) return Promise.resolve(null);
    if (running?.finished?.()) running = applied = last = null;
    if (running) return running.promise;
    if (!force && last && key() === applied) return Promise.resolve(last);
    const job = running = { finished };
    job.promise = (async () => {
      do {
        applied = key();
        let on = option(id);
        try {
          if (on == null) on = await load();
          else if (own !== on) await set(on);
          const peerOption = option(peer);
          const both = option(id) != null && peerOption != null;
          const installed = both || await readTextFile(slash(appHome()) + "/mods/" + peer + "/mod.json") != null;
          const peerOn = installed && (peerOption ?? await readOption(peer));
          if (both) await writeOption(peer, peerOn);
          if (key() !== applied) continue;
          last = { ...await apply(id, locate, on, peerOn), on };
        } catch (e) { last = { error: e?.message ?? String(e), on }; }
        done?.(last);
      } while (key() !== applied);
      return last;
    })().finally(() => { if (running === job) running = null; });
    return job.promise;
  }
  return { load, set, sync, key, option: () => option(id), own: () => own, result: () => last };
}
