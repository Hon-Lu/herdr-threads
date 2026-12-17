// Translate a structured SDK operation into the existing Timeline ledger.
// A pending operation lives only in the permission card until it has a decision.
import { shortPath } from "../text.js";

export function sdkToolStep(tool, turnUuid) {
  if (tool.status === "pending") return null;
  const { name, input, at, ended } = tool;
  const read = name === "Read";
  // The ledger describes stopped tools as unfinished operations on a closed turn.
  const status = tool.status === "interrupted" ? "running" : tool.status;
  let target = name === "Bash" ? input.command : shortPath(input.file_path);
  if (!target && status === "denied") target = tool.output;
  if (read && (input.offset != null || input.limit != null)) {
    const start = input.offset ?? 1;
    target += input.limit != null ? " · lines " + start + "–" + (start + input.limit - 1) : " · line " + start + "+";
  }
  if (name === "Edit" && input.replace_all) target += " · all matches";
  const lines = tool.output ? tool.output.replace(/\r\n?/g, "\n").split("\n") : [];
  const id = turnUuid + "-" + tool.id;
  return { kind: "tool", key: id, tool: {
    id, name, kind: name === "Bash" ? "bash" : read ? "read" : "edit", target, input, status, at, end: ended,
    output: { lines, total: lines.length },
  } };
}
