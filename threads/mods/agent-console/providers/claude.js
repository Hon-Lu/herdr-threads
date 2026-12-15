// Local Claude Code sessions only. Scan commands on disk without starting a second CLI.
import { readTextFile, home } from "herdr";
import { readdir } from "fs/promises";
import { isClaude, buildTimeline, askQuestions, askAnswers, modelLabel } from "./claude/parse.js";
import { parseDialog, dialogOn, background, spinner, statusLine, dialogKind, promptBody, optionLabel } from "./claude/live.js";
import * as send from "./claude/send.js";
import { fallbackCatalog, withFound, frontmatter, opensInTerminal } from "./claude/catalog.js";
import { Log, findSession } from "./claude/reader.js";
import { contextWindow, contextInfo } from "./claude/usage.js";
import { usageOption, readUsage, syncRelay, relayResult, setOwnSwitch, loadOwnSwitch } from "./claude/relay.js";

const slash = (p) => String(p).replace(/\\/g, "/");

async function scanCommands(cwd) {
  const found = [];
  for (const [root, source] of [[`${slash(home())}/.claude`, "Personal"], [`${slash(cwd)}/.claude`, "Project"]]) {
    for (const name of (await readdir(`${root}/skills`).catch(() => null)) ?? []) {
      const fm = frontmatter(await readTextFile(`${root}/skills/${name}/SKILL.md`).catch(() => null));
      if (fm.name || fm.description) found.push({ name: fm.name || name, description: fm.description ?? "", hint: fm["argument-hint"] ?? "", source, skill: true });
    }
    for (const name of (await readdir(`${root}/commands`).catch(() => null)) ?? []) {
      if (!/\.md$/i.test(name)) continue;
      const fm = frontmatter(await readTextFile(`${root}/commands/${name}`).catch(() => null));
      found.push({ name: name.replace(/\.md$/i, ""), description: fm.description ?? "", hint: fm["argument-hint"] ?? "", source });
    }
  }
  return found;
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
  askQuestions,
  askAnswers,
  modelLabel,

  // The screen: a question it asks, its spinner, its status lines, what is typed at its prompt.
  screen: { parseDialog, dialogOn, background, spinner, statusLine, dialogKind, promptBody, optionLabel },

  // Typing into it: messages, commands, answers, keys (each takes io: { hc, pause }).
  send,

  // The / menu: its commands and skills.
  commands: { scan: scanCommands, fallback: fallbackCatalog, withFound, opensInTerminal },

  usage: { contextWindow, contextInfo, option: usageOption, read: readUsage,
    sync: syncRelay, result: relayResult, setOwn: setOwnSwitch, loadOwn: loadOwnSwitch },
};
