// Never run the local collector for a remote session.
import { nodeBin } from "../../nodebin.js";
import { remoteExec } from "../../remote-exec.js";
import { appHome, home, readTextFile, exec, window } from "herdr";
import { readSaved } from "./usage.js";
import { createCollector } from "./collector.js";

const slash = s => s.replace(/\\/g, "/").replace(/\/+$/, "");
const names = ["timeline-terminal-chat", "terminal-chat", "agent-console", "threads-chat", "agent-chat"];
const folder = (name = names[0]) => `${slash(appHome())}/data/${name}`;
let controller;
const relay = () => controller ??= createCollector(names[0], locate);
export const loadOwnSwitch = again => relay().load(again);
export const setOwnSwitch = on => relay().set(on);
export const syncRelay = (...args) => relay().sync(...args);
export const relayResult = () => relay().result();
export const usageOption = () => relay().option();
export const usageKey = () => relay().key();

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
  const node = window()?.platform === "macos" ? await nodeBin() : "node";
  const runners = [["python3", "py"], ["python", "py"]];
  if (node) runners.unshift([node, "cjs"]);
  if (window()?.platform === "windows") runners.push(["powershell", "ps1", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  for (const [cmd, ext, ...flags] of runners) {
    const script = `${root}/mods/timeline-terminal-chat/providers/claude/usage-relay.${ext}`;
    const query = ext === "ps1" ? ["-Folder", "--config-dir"] : ["--config-dir"];
    const out = await exec(cmd, [...flags, script, ...query], { timeout: 8000 }).catch(() => null);
    if (out?.code !== 0) continue;
    const dir = slash(out.stdout.trim() || home() + "/.claude");
    if (!/^(?:[A-Za-z]:)?\//.test(dir) || /[\r\n]/.test(dir)) throw new Error("Claude’s configuration folder must be an absolute path.");
    const bin = cmd === "node" || ext !== "cjs" ? cmd : `"${cmd.replace(/["$`\\]/g, "\\$&")}"`;
    const command = [bin, ...flags, `"${script}"`, `"${folder()}/usage"`].join(" ");
    return { path: dir + "/settings.json", command };
  }
  throw new Error("The usage relay needs Node.js, Python or PowerShell and an installed Timeline.");
}
