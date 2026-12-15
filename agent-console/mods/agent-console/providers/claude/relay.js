import { remoteExec } from "../../remote-exec.js";
// The layout switch wins. Standalone panes follow the same preference on disk.
// Older installations keep their own snapshots and restoration records. Read
// them in place, writing only the new console's data and the verified settings.
import { appHome, home, layoutOptions, readTextFile, writeTextFile, exec, window, checking } from "herdr";
import { mkdir } from "fs/promises";
import { readSaved, relayParts, ownCommand, wrapSettings, unwrapSettings, migrateSettings } from "./usage.js";

const slash = s => s.replace(/\\/g, "/").replace(/\/+$/, "");
const names = ["agent-console", "terminal-chat", "threads-chat", "agent-chat"];
const folder = (name = names[0]) => `${slash(appHome())}/data/${name}`;
const options = name => folder(name) + "/options.json";
const state = name => folder(name) + "/usage/relay.json";
const samePath = (a, b) => window()?.platform === "windows"
  ? slash(a).toLowerCase() === slash(b).toLowerCase() : slash(a) === slash(b);

function object(text) {
  const j = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("Expected a JSON object.");
  return j;
}

export function usageOption() {
  const value = layoutOptions()?.usage_limits;
  return typeof value === "boolean" ? value : null;
}

let own = null, revision = 0;
export async function loadOwnSwitch(again = false) {
  if (!again && own != null) return own;
  const rev = revision;
  let result = false;
  for (const name of names) {
    const text = await readTextFile(options(name));
    if (text == null) continue;
    result = object(text).usage_limits === true;
    break;
  }
  if (rev === revision) own = result;
  return own;
}

export async function setOwnSwitch(on) {
  const before = await readTextFile(options());
  const j = before == null ? {} : object(before);
  const want = Boolean(on);
  if (j.usage_limits !== want) {
    await mkdir(folder(), { recursive: true });
    await writeTextFile(options(), JSON.stringify({ ...j, usage_limits: want }, null, 2), before);
  }
  revision++;
  return own = want;
}

// Read only the session snapshot produced by the agent host's own relay.
// A remote Console must never install a status line or borrow client quota.
async function remoteUsage(machine, session) {
  const node = String.raw`
const fs = require("fs"), path = require("path");
const dir = process.env.HERDR_APP_HOME || path.join(process.env.HOME || require("os").homedir(), ".config", "herdr-app");
const data = [];
for (const name of process.argv.slice(2)) {
  const p = path.join(dir,"data",name,"usage",process.argv[1]+".json");
  try { const s=fs.statSync(p); if(s.isFile() && s.size<65536) data.push(fs.readFileSync(p,"utf8")); } catch {}
}
console.log(JSON.stringify(data));
`;
  const py = String.raw`
import sys,os,json
base=os.environ.get("HERDR_APP_HOME") or os.path.join(os.environ.get("HOME") or os.path.expanduser("~"), ".config","herdr-app")
data=[]
for name in sys.argv[2:]:
    p=os.path.join(base,"data",name,"usage",sys.argv[1]+".json")
    try:
        if os.path.isfile(p) and os.path.getsize(p)<65536:
            with open(p,encoding="utf8") as f: data.append(f.read())
    except (OSError,UnicodeError): pass
print(json.dumps(data))
`;
  const r = await remoteExec(machine, node, py, [session, ...names]);
  const rows = r.code === 0 ? JSON.parse(r.stdout).map(s => readSaved(s, session)) : [];
  return rows.filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null;
}

export async function readUsage(session, option, machine = null) {
  // Standalone follows the host's existing relay without touching either
  // machine's settings. An explicit layout opt-out still suppresses reads.
  const on = option ?? (machine != null || await loadOwnSwitch(true));
  if (!on || !/^[a-zA-Z0-9_-]+$/.test(session ?? "") || /^relay$/i.test(session)) return { on, saved: null };
  if (machine != null) return { on, saved: await remoteUsage(machine, session) };
  // Compare complete snapshots. A newer one can legitimately omit a limit.
  const rows = await Promise.all(names.map(async name => {
    const text = await readTextFile(`${folder(name)}/usage/${session}.json`).catch(() => null);
    return readSaved(text, session);
  }));
  return { on, saved: rows.filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null };
}

// Use the relay itself for detection. An unavailable script must never replace
// a working command. A custom CLAUDE_CONFIG_DIR overrides the default.
async function locate() {
  const root = slash(appHome());
  if (/["$`%\r\n]/.test(root)) throw new Error("Unsupported characters in the Herdr folder path.");
  const runners = [["node", "cjs"], ["python3", "py"], ["python", "py"]];
  if (window()?.platform === "windows") runners.push(["powershell", "ps1", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  for (const [cmd, ext, ...flags] of runners) {
    const script = `${root}/mods/agent-console/providers/claude/usage-relay.${ext}`;
    const query = ext === "ps1" ? ["-Folder", "--config-dir"] : ["--config-dir"];
    const out = await exec(cmd, [...flags, script, ...query], { timeout: 8000 }).catch(() => null);
    if (out?.code !== 0) continue;
    const dir = slash(out.stdout.trim() || home() + "/.claude");
    if (!/^(?:[A-Za-z]:)?\//.test(dir) || /[\r\n]/.test(dir)) throw new Error("Claude’s configuration folder must be an absolute path.");
    const command = [cmd, ...flags, `"${script}"`, `"${folder()}/usage"`].join(" ");
    return { path: dir + "/settings.json", command };
  }
  throw new Error("The usage relay needs Node.js, Python or PowerShell and an installed Agent Console.");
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

async function apply(on) {
  const previous = await readTextFile(state());
  let record = previous == null ? null : object(previous);
  if (!record) {
    for (const name of names.slice(1)) {
      const text = await readTextFile(state(name));
      if (text != null) { record = object(text); break; }
    }
  }
  // Default off must not start helpers or inspect the person's Claude files.
  if (!on && (!record || record.disabled)) return { ok: true };
  const { path, command } = await locate();
  if (record?.settings && !record.disabled && !samePath(record.settings, path)) {
    throw new Error("Claude’s configuration folder changed. Restore the original folder before changing usage limits.");
  }
  const current = await readTextFile(path);
  const line = current?.trim() ? object(current).statusLine : null;
  const parts = relayParts(line?.command);
  if (parts) {
    if (!samePath(parts.root, appHome()) || !samePath(parts.data, folder(parts.name) + "/usage") ||
        !parts.suffix || relayParts(ownCommand(line.command))) {
      throw new Error("Claude’s status line points to another or nested relay. No changes made.");
    }
    if (parts.name !== names[0]) {
      const legacy = await readTextFile(state(parts.name));
      const old = legacy == null ? null : object(legacy);
      if (old?.settings && samePath(old.settings, path)) record = old;
    }
  } else if (on && record?.wrote && !record.disabled) {
    throw new Error("Claude’s status line changed. Turn usage limits off and on to use the new command.");
  }

  const before = parts ? restore(current, line, record) : current;
  if (!on) {
    await mkdir(folder() + "/usage", { recursive: true });
    if (parts && before !== current) await writeTextFile(path, before, current);
    // A disabled marker supersedes any old records without deleting backups.
    await writeTextFile(state(), JSON.stringify({ disabled: true }), previous);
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
  await mkdir(folder() + "/usage", { recursive: true });
  await writeTextFile(state(), next, previous);
  if (wrote !== current) {
    try { await writeTextFile(path, wrote, current); }
    catch (e) {
      await writeTextFile(state(), previous ?? JSON.stringify(record ?? { disabled: true }), next).catch(() => null);
      throw e;
    }
  }
  return { ok: true, path };
}

let applied = null, running = null, last = null;
export const relayResult = () => last;

// Serialise updates, including an off request while an on request is running.
// A failure remains visible until the next switch change or an explicit retry.
export function syncRelay(done, force = false, finished) {
  if (checking()) return Promise.resolve(null);
  // Herdr cancels a removed view's task without settling its promise. A new
  // view must recheck the files in case only part of the update completed.
  if (running?.finished?.()) running = applied = last = null;
  if (running) return running.promise;
  const desired = () => usageOption() ?? own;
  if (!force && last && desired() === applied) return Promise.resolve(last);
  const job = running = { finished };
  job.promise = (async () => {
    do {
      let on = desired();
      try {
        if (on == null) on = await loadOwnSwitch();
        if (usageOption() != null && (on || await loadOwnSwitch() !== on)) await setOwnSwitch(on);
        applied = on;
        last = { ...await apply(on), on };
      } catch (e) {
        applied = on;
        last = { error: e?.message ?? String(e), on };
      }
      done?.(last);
    } while (desired() !== applied);
    return last;
  })().finally(() => { if (running === job) running = null; });
  return job.promise;
}
