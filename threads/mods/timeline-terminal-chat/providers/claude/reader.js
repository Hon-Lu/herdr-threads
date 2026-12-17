// Reading a Claude Code session log a piece at a time. A log can pass 100 MB, and Herdr can only
// read a whole file (readTextFile stops at 1 MiB), so a small helper program reads a byte range:
// node, else Python, else PowerShell on Windows (found once, at the first read). It returns whole
// lines only, with pasted images' data emptied out (the chat shows a chip for them). The view
// keeps where the loaded part starts and ends, reads only what was added at the end, and reads
// earlier parts when the person scrolls up.
import { hc, exec, readTextFile, appHome, home, window } from "herdr";
import { nodeBin } from "../../nodebin.js";
import { readdir } from "fs/promises";
import { projectSlug, parseLines } from "./parse.js";
import { attachArgument, attachedSession, localWorkers } from "./attached.js";
import { remoteRange, remoteSession } from "./remote.js";

const CHUNK = 1 << 20;          // 1 MiB a read
const MOST = 32 * CHUNK;        // raw bytes before the helper strips pictures and caps exec output
// The helpers are files beside this one (read.cjs, read.py, read.ps1), run by their path: a long
// program passed inline (node -e) is the kind of command virus scanners flag.
const HERE = () => `${appHome().replace(/\\/g, "/")}/mods/timeline-terminal-chat/providers/claude`;

// Found once and kept; only a found helper is kept: a search still running when the mod reloads
// belongs to the stopped build and never ends, and this module can outlive that build.
let tool = null;          // { name, run(args) }

async function works(cmd, args, want = "ok") {
  try { const r = await exec(cmd, args, { timeout: 8000 }); return r.code === 0 && r.stdout.trim() === want; } catch { return false; }
}

/** The helper to read with, found once: node, python3, python, then PowerShell on Windows. */
async function helper() {
  if (tool) return tool;
  return (async () => {
    const dir = HERE();
    const node = await nodeBin();
    if (node) return (tool = { name: "node", run: (a) => exec(node, [`${dir}/read.cjs`, ...a], { timeout: 20000 }) });
    for (const py of ["python3", "python"]) {
      if (await works(py, ["-c", "print('ok')"])) return (tool = { name: py, run: (a) => exec(py, [`${dir}/read.py`, ...a], { timeout: 20000 }) });
    }
    if (window()?.platform === "windows") {
      return (tool = { name: "powershell", run: (a) => exec("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${dir}/read.ps1`, ...a], { timeout: 20000 }) });
    }
    return { name: null, run: async () => ({ code: 1, stdout: "", stderr: "no helper" }) };
  })();
}

/** One range read: { size, from, to, records } (from/to: the bytes of the whole lines read). */
async function readRange(path, mode, a, b, machine, initial = CHUNK) {
  const h = machine == null ? await helper() : { run: args => remoteRange(machine, args) };
  for (let max = initial; max <= MOST; max *= 2) {
    const r = await h.run([path, mode, String(a), String(b), String(max)]).catch(() => null);
    if (r?.code !== 0) return null;
    const nl = r.stdout.indexOf("\n");
    const [size, from, to] = r.stdout.slice(0, nl).trim().split(" ").map(Number);
    if (nl < 0 || ![size, from, to].every(Number.isSafeInteger) || from < 0 || from > to || to > size) return null;
    if (machine != null && mode === "before" && to !== b) return null; // file changed while reading history
    // A part with no whole line (one long line): read more, unless there is nothing more.
    const atEdge = mode === "after" ? to > from || a + max >= size : to > from || (mode === "tail" ? size <= max : b <= max);
    if (atEdge) return { size, from, to, records: parseLines(r.stdout.slice(nl + 1)) };
  }
  return null;
}

// A terminal address and a cwd can both be reused. Only the foreground process's own
// registration identifies a running session. Never infer one from other files in that folder.
const observed = new Map();
export async function findSession(pid, known = null, cwd = null, machine = null, terminal = null) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const direct = terminal && attachArgument(terminal, pid);
  const remote = machine == null ? null : await remoteSession(machine, pid, direct, cwd).catch(error => {
    if (error?.code === "NO_RUNTIME") throw error;
    return null;
  });
  if (machine != null && !remote) return null;
  const root = remote ? remote.root : home() + "/.claude";
  let s = remote?.session;
  if (!remote) {
    try { s = JSON.parse(await readTextFile(root + "/sessions/" + pid + ".json")); } catch { if (!direct) return null; }
  } else if (s?.pid !== pid && !direct) return null;
  const normalize = (x) => {
    if (remote && remote.platform !== "windows") return String(x).replace(/\/+$/, "");
    const path = String(x).replace(/\\/g, "/").replace(/\/+$/, "");
    return /^[A-Za-z]:/.test(path) ? path.toLowerCase() : path;
  };
  if (s?.parkedJobId || direct) {
    if (remote && !terminal?.address?.startsWith(machine + "/")) return null;
    const workers = remote ? remote.workers ?? [] : await localWorkers(root, readdir, readTextFile);
    s = await attachedSession(s, terminal, workers, cwd, pid, normalize, hc);
  }
  if (!s || (s.pid != null && s.pid !== pid) || (s.kind && s.kind !== "interactive")) return null;
  if (typeof s.sessionId !== "string" || !/^[\w-]{1,128}$/.test(s.sessionId)) return null;
  if (typeof s.cwd !== "string" || !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(s.cwd)) return null;
  if (remote && ((remote.platform === "windows") !== /^[A-Za-z]:/.test(s.cwd) || /[\x00-\x1f]/.test(s.cwd))) return null;
  if (cwd && normalize(cwd) !== normalize(s.cwd)) return null;
  const id = s.sessionId, dir = root.replace(/\/$/, "") + "/projects/" + projectSlug(s.cwd);
  // The first prompt may predate the project folder. Native Herdr can return
  // just the OS error (including a localized message), without Node's code.
  const names = remote ? null : await readdir(dir).catch((error) => {
    const missing = error?.code === "ENOENT" || (!error?.code && /\(os error (?:2|3)\)$/.test(error?.message ?? ""));
    return missing ? [] : null;
  });
  if (!remote && !Array.isArray(names)) return null;
  const found = remote ? (s.workerPid ? s.found : remote.found) : names.includes(id + ".jsonl");
  const path = found ? dir + "/" + id + ".jsonl" : null;
  // A new Claude prompt can precede its first log. A known transcript disappearing
  // or changing folders is different: keep it unavailable until the file is back.
  const key = JSON.stringify([machine, pid, id]);
  const same = (known?.machine ?? null) === machine && known?.pid === pid && known.id === id;
  const previous = same && known.path ? known.path : observed.get(key);
  if (previous && previous !== path) return null;
  if (path) observed.set(key, path);
  const session = { id, pid, cwd: s.cwd, name: s.name ?? null, dir, path };
  if (s.workerPid) session.workerPid = s.workerPid;
  if (remote) Object.assign(session, { machine, root, home: remote.home, platform: remote.platform });
  return session;
}

/** One session's log as loaded so far. */
export class Log {
  constructor(path, machine = null) {
    this.path = path;
    this.machine = machine;
    this.records = [];
    this.start = null;    // byte where the loaded part starts (0: the whole log is in)
    this.end = null;      // byte after its last whole line
    this.size = 0;
    this.prepended = 0;   // loading history leaves the cursor at the tail unchanged
  }

  get lastRecordId() { return this.records.at(-1)?.uuid; }
  indexOfRecord(id) { return this.records.findLastIndex(r => r.uuid === id); }

  /** The last part of the log, the first time. */
  async open(since) {
    let r = await readRange(this.path, "tail", 0, 0, this.machine);
    if (!r) throw new Error("Couldn't open the conversation log");
    // A large attachment can push its entire prompt out of the tail, leaving
    // only the reply. Try one bounded read from the last known line boundary.
    // Never lose the visible tail if the extra read fails or the log shrinks.
    if (Number.isSafeInteger(since) && since >= 0 && since < r.from) {
      const recent = await readRange(this.path, "after", since, 0, this.machine, r.to - since);
      if (recent?.from === since && recent.to >= r.to) r = recent;
    }
    Object.assign(this, { prepended: 0, records: r.records, start: r.from, end: r.to, size: r.size });
    return true;
  }

  /** What was added since the last read; true when something was. */
  async more(since) {
    if (this.end == null) return this.open(since);
    const r = await readRange(this.path, "after", this.end, 0, this.machine);
    if (!r) throw new Error("Couldn't read the conversation log");
    // A smaller file is a new one (rewritten): start over.
    if (r.size < this.end) return this.open();
    this.size = r.size;
    if (r.to <= this.end) return false;
    this.records.push(...r.records);
    this.end = r.to;
    return true;
  }

  /** The part before what is loaded; the number of records added at the front. */
  async older() {
    if (!this.start) return 0;
    const { start, records } = this;
    const r = await readRange(this.path, "before", 0, start, this.machine);
    // A concurrent tail read can reopen a truncated log while SSH is pending.
    if (!r || records !== this.records || this.start !== start || r.to !== start || r.from >= start) return 0;
    this.records.unshift(...r.records);
    this.prepended += r.records.length;
    this.start = r.from;
    return r.records.length;
  }
}

export const helperName = () => tool?.name ?? null;
