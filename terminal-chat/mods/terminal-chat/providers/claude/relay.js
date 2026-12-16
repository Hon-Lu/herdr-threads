// Agent Chat owns its display switch. Claude Code has just one status line.
import { exec, appHome, home, readTextFile, window } from "herdr";
import { nodeBin } from "../../nodebin.js";
import { createCollector } from "./collector.js";
import { readSaved } from "./usage.js";

const slash = (p) => String(p).replace(/\\/g, "/");
const HERE = () => `${slash(appHome())}/mods/terminal-chat/providers/claude`;
const DATA = () => `${slash(appHome())}/data/terminal-chat`;
/** Where the relay keeps one file per session (<session id>.json). */
export const usageDir = () => `${DATA()}/usage`;
let controller;
const relay = () => controller ??= createCollector("terminal-chat", locate);
export const loadOwnSwitch = again => relay().load(again);
export const setOwnSwitch = on => relay().set(on);
export const syncRelay = (...args) => relay().sync(...args);
export const relayResult = () => relay().result();
export const layoutSwitch = () => relay().option() != null;
export const limitsOn = () => relay().option() ?? relay().own();
export const ownSwitch = () => relay().own();

// Match the complete session id before comparing latest snapshots in this installation.
export async function readUsage(session) {
  if (!/^[a-zA-Z0-9_-]+$/.test(session ?? "") || /^relay$/i.test(session)) return null;
  const names = ["terminal-chat", "timeline-terminal-chat", "agent-console", "threads-chat", "agent-chat"];
  const texts = await Promise.all(names.map(name => readTextFile(`${slash(appHome())}/data/${name}/usage/${session}.json`).catch(() => null)));
  const valid = texts.map(text => ({ text, value: readSaved(text) })).filter(x => x.value?.session === session);
  return valid.sort((a, b) => b.value.at - a.value.at)[0]?.text ?? null;
}

// The program the relay runs with, found once: node, python3, python, then PowerShell on Windows
// (the same order as reader.js). `command` is what Claude Code runs; `ask` runs it here.
let runner = null;
async function works(cmd, args, want) {
  try { const r = await exec(cmd, args, { timeout: 8000 }); return r.code === 0 && (want == null || r.stdout.trim() === want); } catch { return false; }
}
async function findRunner() {
  if (runner) return runner;
  const dir = HERE();
  const node = await nodeBin();
  if (node) {
    // An absolute macOS path goes into a shell command as well as direct exec arguments.
    const bin = node === "node" ? node : `"${node.replace(/["$`\\]/g, "\\$&")}"`;
    return (runner = { command: (d) => `${bin} "${dir}/usage-relay.cjs" "${d}"`, ask: (a) => exec(node, [`${dir}/usage-relay.cjs`, ...a], { timeout: 8000 }) });
  }
  for (const py of ["python3", "python"]) {
    if (await works(py, ["-c", "print('ok')"], "ok")) {
      return (runner = { command: (d) => `${py} "${dir}/usage-relay.py" "${d}"`, ask: (a) => exec(py, [`${dir}/usage-relay.py`, ...a], { timeout: 8000 }) });
    }
  }
  if (window()?.platform === "windows") {
    const ps = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
    return (runner = { command: (d) => `powershell ${ps.join(" ")} "${dir}/usage-relay.ps1" "${d}"`, ask: (a) => exec("powershell", [...ps, `${dir}/usage-relay.ps1`, ...a], { timeout: 8000 }) });
  }
  return null;
}

/** Claude's user settings: CLAUDE_CONFIG_DIR's when set where Herdr runs, else ~/.claude's.
 *  The card can reuse a successful lookup. Installing the relay always checks again. */
let userFile = null;
export async function settingsPath(r, required = false) {
  if (!r && userFile) return userFile;
  r ??= await findRunner();
  const out = r ? await r.ask(["--config-dir"]).catch(() => null) : null;
  if (required && out?.code !== 0) throw new Error("Unable to verify Claude’s configuration folder.");
  const dir = out?.code === 0 ? out.stdout.trim() : "";
  const path = `${slash(dir || `${home()}/.claude`)}/settings.json`;
  if (out?.code === 0) userFile = path;
  return path;
}

async function locate() {
  if (/["$`%\r\n]/.test(appHome())) throw new Error("Unsupported characters in the Herdr folder path.");
  const r = await findRunner();
  if (!r) throw new Error("Saving the limits needs Node.js, Python or PowerShell.");
  const path = await settingsPath(r, true);
  if (!/^(?:[A-Za-z]:)?\//.test(path) || /[\r\n]/.test(path)) throw new Error("Claude’s configuration folder must be an absolute path.");
  return { path, command: r.command(usageDir()) };
}
