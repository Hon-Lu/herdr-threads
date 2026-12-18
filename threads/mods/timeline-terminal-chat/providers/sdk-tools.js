// Translate a structured SDK operation into the existing Timeline ledger.
// A pending operation lives only in the permission card until it has a decision.
import { shortPath } from "../text.js";

export const developmentNames = [
  "Read", "Write", "Edit", "Bash", "Grep", "Glob", "Skill", "Agent",
  "AskUserQuestion", "EnterPlanMode", "ExitPlanMode",
];

export function developmentTool(name) {
  return typeof name === "string" && (developmentNames.includes(name) ||
    (name.length <= 160 && /^mcp__[a-zA-Z0-9_.-]+__[a-zA-Z0-9_.-]+$/.test(name)));
}

function kind(name) {
  if (name === "Read") return "read";
  if (name === "Bash") return "bash";
  if (name === "Edit" || name === "Write") return "edit";
  if (name === "Grep" || name === "Glob") return "search";
  if (name === "Skill") return "skill";
  if (name === "Agent") return "agent";
  if (name.startsWith("mcp__")) return "mcp";
  return "other";
}

function detail(name, input) {
  if (name === "Bash") return input.command;
  if (name === "Grep" || name === "Glob") return [input.pattern, shortPath(input.path)].filter(Boolean).join(" · ");
  if (name === "Skill") return input.skill && "/" + input.skill;
  if (name === "Agent") return input.description;
  if (name === "AskUserQuestion") return input.questions?.[0]?.question || input.description;
  if (name === "EnterPlanMode") return "Start planning";
  if (name === "ExitPlanMode") return "Review plan";
  return shortPath(input.file_path);
}

export function sdkToolStep(tool, turnUuid) {
  if (tool.status === "pending") return null;
  const { name, input, at, ended } = tool;
  const read = name === "Read";
  // The ledger describes stopped tools as unfinished operations on a closed turn.
  const status = tool.status === "interrupted" ? "running" : tool.status;
  let target = detail(name, input);
  if (!target && status === "denied") target = tool.output;
  if (read && (input.offset != null || input.limit != null)) {
    const start = input.offset ?? 1;
    target += input.limit != null ? " · lines " + start + "–" + (start + input.limit - 1) : " · line " + start + "+";
  }
  if (name === "Edit" && input.replace_all) target += " · all matches";
  const lines = tool.output ? tool.output.replace(/\r\n?/g, "\n").split("\n") : [];
  const id = turnUuid + "-" + tool.id;
  return { kind: "tool", key: id, tool: {
    id, name: name === "AskUserQuestion" ? "Ask" : name, kind: kind(name),
    ...(status === "ok" && tool.diff?.lines?.length ? { diff: tool.diff } : {}),
    target: target || "", input, status, at, end: ended,
    output: { lines, total: lines.length },
  } };
}
