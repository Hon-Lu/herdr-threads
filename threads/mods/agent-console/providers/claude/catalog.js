// Agent Console merges known interactive commands with a local folder scan.
// Marking commands that open in the terminal follows stablyai/orca (MIT).

/** Built-in commands that open a screen in the terminal, with what they do. `bare`: only
 *  without arguments (with one, /model sonnet just sets it). */
const TERMINAL = [
  ["resume", "Pick a past conversation to continue"],
  ["rewind", "Go back to an earlier point in this conversation"],
  ["permissions", "See and change what Claude may do without asking"],
  ["hooks", "See and change hooks"],
  ["memory", "Edit Claude's memory files"],
  ["status", "Version, model, account and connections"],
  ["login", "Sign in with another account"],
  ["logout", "Sign out"],
  ["theme", "Change the terminal's colors"],
  ["ide", "Connect an editor"],
  ["plugin", "Add and manage plugins"],
  ["add-dir", "Add a folder Claude may work in", true],
  ["tasks", "Background tasks"],
  ["export", "Save this conversation to a file or the clipboard", true],
  ["doctor", "Check the installation"],
  ["help", "Commands and shortcuts"],
  ["feedback", "Send feedback"],
  ["statusline", "Set up the status line"],
  ["terminal-setup", "Set up Shift+Enter for new lines"],
  ["btw", "Ask a side question without adding it to the conversation"],
  ["privacy-settings", "Privacy settings"],
  ["model", null, true],
  ["config", null, true],
  ["mcp", null, true],
  ["effort", null, true],
  ["output-style", null, true],
  ["agents", null],
];
/** Interactive Claude Code commands. A bare command can open a native picker. */
const INTERACTIVE = [
  ["access", "View the verification programs your account is in", true],
  ["artifacts", "Browse your published and shared artifacts", true],
  ["autofix-pr", "Monitor and autofix any issues with the current PR"],
  ["background", "Send this session to the background and free the terminal"],
  ["branch", "Create a branch of the current conversation at this point"],
  ["bug", "Report a bug or share your session", true],
  ["cd", "Move this session to a new working directory", false, "<path>"],
  ["changelog", "View release notes", true],
  ["chrome", "Open Claude in Chrome settings", true],
  ["copy", "Copy the last response to the clipboard (/copy 2 for the one before)", false, "[n]"],
  ["design-login", "Authorize design-system access for /design-sync", true],
  ["desktop", "Continue the current session in Claude Desktop"],
  ["diff", "Toggle the diff panel showing uncommitted changes", true],
  ["exit", "Exit the CLI"],
  ["fork", "Copy this conversation into a new background session"],
  ["install-github-app", "Set up Claude GitHub Actions for a repository", true],
  ["install-slack-app", "Install the Claude Slack app", true],
  ["keybindings", "Open your keyboard shortcuts file"],
  ["mobile", "Show a QR code to download the Claude mobile app", true],
  ["plan", "Turn on plan mode or view the plan"],
  ["powerup", "Learn Claude Code features in short lessons", true],
  ["radio", "Listen to Claude FM lo-fi radio", true],
  ["rate-limit-options", "Manage usage limits and upgrade options", true],
  ["remote-control", "Control this session from your phone or claude.ai/code", true],
  ["remote-env", "Choose the default environment for cloud agents", true],
  ["scroll-speed", "Adjust mouse wheel scroll speed", true],
  ["skills", "List available skills", true],
  ["stickers", "Check Claude Code sticker availability", true],
  ["subtask", "Send a subagent off with your full context", false, "<task>"],
  ["teleport", "Resume a cloud session here", true],
  ["tui", "Set the terminal UI renderer (classic | fullscreen)", "bare", "[classic|fullscreen]"],
  ["upgrade", "Upgrade your plan for higher rate limits", true],
  ["voice", "Toggle voice mode"],
  ["web-setup", "Set up cloud sessions with your GitHub account", true],
  ["ship", "Open a pull request if there is none, then watch it until it is merged or closed"],
  ["steward", "Watch this branch's open pull request and handle what comes up"],
];
const TERMINAL_MAP = new Map([
  ...TERMINAL.map(([n, d, bare]) => [n, { description: d, bare: Boolean(bare) }]),
  ...INTERACTIVE.filter((x) => x[2]).map(([n, d, screen]) => [n, { description: d, bare: screen === "bare" }]),
]);

/** Whether a command opens a screen in the terminal: `/model` does, `/model sonnet` doesn't. */
export function opensInTerminal(name, args = "") {
  const t = TERMINAL_MAP.get(String(name ?? "").replace(/^\//, ""));
  if (!t) return false;
  return t.bare ? !String(args ?? "").trim() : true;
}

/** Where a command comes from, as the menu's badge: Built-in, Personal, Project, a plugin's name. */
function sourceOf(c) {
  if (c.builtin) return "Built-in";
  const end = String(c.descriptionEnding ?? "").trim();
  if (/^\(user\)$/.test(end)) return "Personal";
  if (/^\(project\)$/.test(end)) return "Project";
  const plug = /^\(([^)]+)\)/.exec(String(c.description ?? ""));
  if (plug) return plug[1];
  if (/:/.test(c.name)) return c.name.split(":")[0];
  return "App";
}
// A bundled skill (claude-api, claude-in-chrome…) is built in but carries the short line the
// terminal's menu shows (`menuDescription`); a built-in command has none.
const cleanDescription = (c) => String(c.menuDescription || c.description || "").replace(/^\([^)]+\)\s*/, "").replace(/\s*\((user|project)\)\s*$/, "").trim();
const isSkill = (c) => !c.builtin || Boolean(c.menuDescription);
// Built-ins the answer has that the terminal's menu doesn't show.
const HIDDEN = new Set(["heapdump", "workflow-launch-exec", "design-consent", "design-revoke"]);
// An MCP server's prompt: "gitnexus:detect_impact (MCP)", typed as /gitnexus:detect_impact.
const MCP = /\s*\(MCP\)$/;

/**
 * Normalize commands for the menu: { commands: [{ name, description, hint, source,
 * skill, terminal, aliases }], models: [{ value, label, description, efforts }], agents, version }.
 * Built-ins that only run in the terminal are added (marked `terminal`).
 */
export function parseCatalog(answer) {
  const a = answer ?? {};
  const seen = new Set();
  const commands = [];
  for (const c of a.commands ?? []) {
    if (!c?.name || c.name.startsWith("__") || HIDDEN.has(c.name) || /^\(removed\)|^Renamed to /.test(c.description ?? "")) continue;
    const mcp = MCP.test(c.name), name = c.name.replace(MCP, "");
    if (seen.has(name)) continue;
    seen.add(name);
    commands.push({ name, description: cleanDescription(c), hint: c.argumentHint ?? "", source: mcp ? "MCP" : sourceOf(c), skill: !mcp && isSkill(c),
      terminal: TERMINAL_MAP.has(name) && !TERMINAL_MAP.get(name).bare, aliases: c.aliases ?? [] });
  }
  for (const [name, description] of TERMINAL) {
    if (seen.has(name) || !description) continue;
    seen.add(name);
    commands.push({ name, description, hint: "", source: "Built-in", skill: false, terminal: true, aliases: [] });
  }
  for (const [name, description, screen, hint] of INTERACTIVE) {
    if (seen.has(name)) continue;
    commands.push({ name, description, hint: hint ?? "", source: "Built-in", skill: false, terminal: screen === true, aliases: [] });
  }
  const models = (a.models ?? []).map((m) => ({ value: m.value, label: m.displayName ?? m.value, description: m.description ?? "", efforts: m.supportedEffortLevels ?? [] }));
  return { commands, models, agents: (a.agents ?? []).map((x) => ({ name: x.name, description: x.description ?? "" })), version: a.claude_code_version ?? null, mode: a.current_permission_mode ?? null };
}

// Prompt-based bundled skills have no SKILL.md on disk. The host filters
// these by its settings, including Chrome integration, before advertising them.
const bundled = new Map([
  ["batch", "Plan and run a change across several files"],
  ["claude-api", "Build with the Claude API and Anthropic SDKs"],
  ["code-review", "Review code changes"],
  ["debug", "Investigate a problem with this session"],
  ["loop", "Run a prompt on a recurring schedule", "[interval] <prompt>"],
  ["claude-in-chrome", "Browse and interact with Chrome pages"],
].map(([name, description, hint]) => [name, { description, hint: hint ?? "" }]));
export const bundleNames = [...bundled.keys()].join(",");

const identifier = s => typeof s === "string" && s.length <= 256 && /^[\p{L}\p{N}_+.-]+(?::[\p{L}\p{N}_+.-]+)*$/u.test(s);
const menuText = s => typeof s === "string" ? s.replace(/[\x00-\x1f\x7f]/g, " ").trim() : "";

/** Normalize only display fields. Keep the source and full invocation name for
 * plugins, and distinguish legacy file commands from mid-sentence skills. */
export function scannedCommands(rows) {
  const found = [];
  for (const row of Array.isArray(rows) ? rows.slice(0, 512) : []) {
    if (!Array.isArray(row)) continue;
    const [kind, source, file, id, description, hint] = row;
    if (kind === "bundled") {
      if (bundled.has(file)) found.push({ name: file, source: "Built-in", skill: true, ...bundled.get(file) });
      continue;
    }
    if (!["command", "skill", "sync"].includes(kind) || !identifier(source) || !identifier(id)) continue;
    const prefix = kind === "sync" ? "anthropic-skills:" : ["Personal", "Project"].includes(source) ? "" : source + ":";
    const name = id.startsWith(prefix) ? id : prefix + id;
    const aliases = kind === "skill" && !prefix && identifier(file) && file !== name ? [file] : [];
    found.push({ name, description: menuText(description), hint: menuText(hint), source, skill: kind !== "command", aliases });
  }
  return found;
}

const keyOf = s => s.normalize("NFKC").replace(/[\s\u200b-\u200f\ufeff]/g, "").replace(/[‐-―−]/g, "-").toLowerCase();

/** A synced skill uses its short name only when no other command owns it.
 * Keep the full name searchable, and deduplicate repeated installations. */
export function withFound(catalog, found = []) {
  if (!catalog) return catalog;
  const have = new Set(catalog.commands.map(c => keyOf(c.name))), add = [];
  const occupied = new Set(have);
  for (const item of found) {
    if (!item.name || item.source === "claude.ai") continue;
    for (const alias of [item.name, ...item.aliases ?? []]) occupied.add(keyOf(alias.split(":").at(-1)));
  }
  for (const item of found) {
    let { name, aliases = [] } = item;
    if (!name || have.has(keyOf(name))) continue;
    const short = name.split(":").at(-1);
    if (item.source === "claude.ai" && !occupied.has(keyOf(short)) && !have.has(keyOf(short))) {
      aliases = [name];
      name = short;
    } else if (item.skill && name.includes(":") && !have.has(keyOf(short)) && item.source !== "claude.ai") {
      aliases = [short];
    }
    have.add(keyOf(name));
    add.push({ name, description: String(item.description ?? ""), hint: item.hint ?? "", source: item.source,
      skill: Boolean(item.skill), terminal: false, aliases });
  }
  return add.length ? { ...catalog, commands: [...catalog.commands, ...add] } : catalog;
}

/** A SKILL.md's or command file's name and description from its frontmatter (the folder scan). */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

/** Built-ins plus commands and skills discovered without starting another agent. */
export function fallbackCatalog(found = []) {
  const BUILTIN = [
    ["clear", "Start a new conversation with empty context", "[name]"], ["compact", "Free up context by summarizing the conversation", "<instructions>"],
    ["context", "Show current context usage", ""], ["model", "Set the AI model", "<model>"], ["effort", "Set the model's effort level", "<low|medium|high|xhigh|max>"],
    ["rename", "Rename this conversation", "[name]"], ["usage", "Session cost and plan usage", ""], ["init", "Write a CLAUDE.md for this project", ""],
    ["review", "Review a pull request", ""], ["security-review", "Security review of pending changes", ""],
  ];
  // These are stable CLI aliases, not a claim about what the account can use.
  // The session can add exact IDs it has actually used. Never probe for models.
  const models = [
    { value: "default", displayName: "Default" },
    { value: "opus", displayName: "Opus", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
    { value: "sonnet", displayName: "Sonnet", supportedEffortLevels: ["low", "medium", "high"] },
    { value: "haiku", displayName: "Haiku" },
  ];
  return parseCatalog({ models, commands: [
    ...BUILTIN.map(([name, description, argumentHint]) => ({ name, description, argumentHint, builtin: true })),
    ...found.map((f) => ({ name: f.name, description: `${f.description ?? ""}${f.source === "Project" ? " (project)" : f.source === "Personal" ? " (user)" : ""}`, descriptionEnding: f.source === "Project" ? " (project)" : f.source === "Personal" ? " (user)" : "" })),
  ] });
}



