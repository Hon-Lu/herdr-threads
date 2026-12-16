// Scan commands on the terminal's machine without starting another CLI.
import { appHome, exec, readTextFile, home } from "herdr";
import { readdir } from "fs/promises";
import { isClaude, buildTimeline, askQuestions, askAnswers, modelLabel } from "./claude/parse.js";
import { backgroundTasks } from "./claude/tasks.js";
import { parseDialog, dialogOn, background, backgroundActivity, spinner, statusLine, dialogKind, promptBody, optionLabel } from "./claude/live.js";
import * as send from "./claude/send.js";
import { fallbackCatalog, withFound, frontmatter, opensInTerminal, bundleNames, scannedCommands } from "./claude/catalog.js";
import { Log, findSession } from "./claude/reader.js";
import { nodeBin } from "../nodebin.js";
import { remoteExec } from "../remote-exec.js";
import { compactWindow } from "./claude/compact.js";
import { contextWindow, contextInfo } from "./claude/usage.js";
import { usageOption, usageKey, readUsage, syncRelay, relayResult, setOwnSwitch, loadOwnSwitch } from "./claude/relay.js";

const slash = (p) => String(p).replace(/\\/g, "/");

async function scanCommands(cwd, machine = null) {
  const dir = `${slash(appHome())}/mods/timeline-terminal-chat/providers/claude`;
  const scripts = [`${dir}/commands.cjs`, `${dir}/commands.py`];
  const args = [cwd, bundleNames];
  if (machine != null) {
    // Only trusted helper code travels to the agent host. All variable data is
    // passed as arguments. A failed remote scan must never fall back to this PC.
    const [node, python] = await Promise.all(scripts.map(file => readTextFile(file)));
    const r = await remoteExec(machine, node, python, args);
    return r.code === 0 ? scannedCommands(JSON.parse(r.stdout)) : [];
  }
  const node = await nodeBin();
  for (const tool of [node, "python3", "python"].filter(Boolean)) {
    const script = tool === node ? [scripts[0]] : ["-I", scripts[1]];
    const r = await exec(tool, [...script, ...args], { timeout: 8000 }).catch(() => null);
    if (r?.code === 0) return scannedCommands(JSON.parse(r.stdout));
  }

  // A Windows host with only the PowerShell log reader still gets its local files.
  const found = [];
  for (const [root, source] of [[`${slash(home())}/.claude`, "Personal"], [`${slash(cwd)}/.claude`, "Project"]]) {
    for (const name of (await readdir(`${root}/skills`).catch(() => null)) ?? []) {
      if (name.startsWith(".") || name.toLowerCase() === "synced") continue;
      const fm = frontmatter(await readTextFile(`${root}/skills/${name}/SKILL.md`).catch(() => null));
      if (fm["user-invocable"] === "false") continue;
      if (fm.name || fm.description) found.push(["skill", source, name, fm.name || name, fm.description ?? "", fm["argument-hint"] ?? ""]);
    }
    for (const name of (await readdir(`${root}/commands`).catch(() => null)) ?? []) {
      if (name.startsWith(".") || !/\.md$/i.test(name)) continue;
      const fm = frontmatter(await readTextFile(`${root}/commands/${name}`).catch(() => null));
      if (fm["user-invocable"] === "false") continue;
      found.push(["command", source, name, name.slice(0, -3), fm.description ?? "", fm["argument-hint"] ?? ""]);
    }
  }
  return scannedCommands(found);
}

export const claude = {
  id: "claude",
  /** What the chat calls the agent ("Message Claude", "Claude has exited…"). */
  name: "Claude",
  /** Whether a terminal or agent runs this provider's program (Herdr's app or program, else what
   *  runs in front). */
  owns: isClaude,

  // The conversation: where its log is, the log read a piece at a time, the log as a timeline.
  findSession,
  Log,
  buildTimeline,
  backgroundTasks,
  askQuestions,
  askAnswers,
  modelLabel,

  // The screen: a question it asks, its spinner, its status lines, what is typed at its prompt.
  screen: { parseDialog, dialogOn, background, backgroundActivity, spinner, statusLine, dialogKind, promptBody, optionLabel },

  // Typing into it: messages, commands, answers, keys (each takes io: { hc, pause }).
  send,

  // The / menu: its commands and skills.
  commands: { scan: scanCommands, fallback: fallbackCatalog, withFound, opensInTerminal },

  usage: { contextWindow, contextInfo, compactWindow, option: usageOption, key: usageKey, read: readUsage,
    sync: syncRelay, result: relayResult, setOwn: setOwnSwitch, loadOwn: loadOwnSwitch },
};
