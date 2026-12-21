// Herdr can keep the launch program after Claude exits. A foreground shell takes precedence.
const SHELL = /(^|[\\/])-?(powershell|pwsh|cmd|bash|sh|zsh|fish|nu)(\.exe)?$/i;
const CLAUDE = /(^|[\\/])claude(\.exe)?$/i;
const NODE = /(^|[\\/])node(\.exe)?$/i;

// Native Claude Code can use its version as the process name. Only the executable in argv[0]
// identifies it in that case. A directory called "claude" or a Node command is insufficient.
export function claudeProcess(foreground) {
  const name = foreground?.name ?? "";
  return CLAUDE.test(name) || (!SHELL.test(name) && CLAUDE.test(foreground?.argv?.[0] ?? ""));
}

// The tab's agent can supply the identity when the terminal has no process details or runs Node.
export function allowsClaude(k) {
  if ([k?.app, k?.status?.app, k?.report?.app].some(app => app && app !== "claude-code")) return false;
  const fg = k?.foreground;
  if (!fg?.name) return !SHELL.test(fg?.argv?.[0] ?? "");
  return NODE.test(fg.name) || claudeProcess(fg);
}

// A standalone terminal or an hc get response needs its own evidence of Claude.
export function isClaude(k) {
  return allowsClaude(k) && (k?.app === "claude-code" || k?.status?.app === "claude-code" ||
    k?.report?.app === "claude-code" || k?.program?.key === "claude" || claudeProcess(k?.foreground));
}
