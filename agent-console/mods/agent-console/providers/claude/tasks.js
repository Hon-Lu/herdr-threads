// The Claude transcript is a window into a single session. Rebuild on each
// changed window so prepending an older request can fill in a missing name.
// A tool returning successfully only confirms the launch, not the job's exit.
const idOf = value => typeof value === "string" && /^[\w.:-]{1,256}$/.test(value) ? value : null;
const timeOf = value => {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};
const textOf = content => typeof content === "string" ? content :
  Array.isArray(content) && content.length === 1 && content[0]?.type === "text" && typeof content[0].text === "string"
    ? content[0].text : "";

function description(input) {
  if (typeof input?.description !== "string") return "";
  const line = input.description.split(/[\r\n]/, 1)[0].trim();
  if (!line || /[\x00-\x1f\x7f]/.test(line) || [input.command, input.prompt].some(x => typeof x === "string" && x.trim() && line.includes(x.trim()))) return "";
  return line.length <= 120 ? line : line.slice(0, 119).replace(/[\ud800-\udbff]$/, "") + "…";
}

function launch(call, result) {
  if (!result) return null;
  const tool = call?.name;
  if (result.backgroundTaskId) {
    const shell = tool === "Bash" || tool === "PowerShell" || (!tool && result.backgroundOutputPath);
    return { id: idOf(result.backgroundTaskId), kind: shell ? "shell" : tool?.startsWith("mcp__") ? "mcp" : "task" };
  }
  if (tool === "Monitor" || (!tool && typeof result.persistent === "boolean" && Number.isFinite(result.timeoutMs)))
    return { id: idOf(result.taskId), kind: "monitor" };
  if (result.isAsync === true || result.status === "async_launched") {
    if (result.agentId && (!tool || tool === "Agent" || tool === "Task"))
      return { id: idOf(result.agentId), kind: "agent" };
    return { id: idOf(result.taskId), kind: tool?.startsWith("mcp__") ? "mcp" : "task" };
  }
  return null;
}

// Do not interpret XML examples in ordinary prompts or nested tool output.
// Only the leading metadata can end a job. Result text may itself contain tags.
function notification(rec) {
  const a = rec.type === "attachment" ? rec.attachment : null;
  const origin = a?.origin ?? rec.origin;
  if (rec.promptSource === "user" || origin?.kind === "user") return null;
  if (a) {
    if (a.type !== "queued_command" || a.commandMode !== "task-notification") return null;
  } else {
    if (rec.type !== "user") return null;
    if (rec.promptSource !== "system" && origin?.kind !== "task-notification" && !rec.isMeta) return null;
  }
  const text = textOf(a ? a.prompt : rec.message?.content).trim();
  if (!text.endsWith("</task-notification>")) return null;
  const head = /^<task-notification>\s*<task-id>([\w.:-]+)<\/task-id>\s*(?:<tool-use-id>([\w.:-]+)<\/tool-use-id>\s*)?(?:<output-file>[^<]*<\/output-file>\s*)?/.exec(text);
  if (!head) return null;
  const body = text.slice(head[0].length);
  const status = /^<status>(\w+)<\/status>/.exec(body)?.[1];
  const expired = !status && /^<summary>[^<]*<\/summary>\s*<event>\s*\[Monitor expired after\b/.test(body);
  return { id: head[1], tool: head[2], status, expired };
}

export function backgroundTasks(records) {
  const calls = new Map(), jobs = new Map();
  const start = (id, kind, name, started, tool) => {
    if (!id || jobs.has(id)) return;
    jobs.set(id, { tool, task: { id, kind, name, started, ended: null, status: "running" } });
  };
  const finish = (job, status, at) => {
    if (!job || (job.task.status !== "running" && job.task.status !== "unknown")) return;
    job.task.status = status;
    job.task.ended = at;
  };
  let manual;
  for (const rec of records) {
    if (!rec || rec.isSidechain) continue;
    const content = rec.message?.content;
    const blocks = Array.isArray(content) ? content : [];
    if (rec.type === "assistant") {
      for (const b of blocks) {
        if (b?.type !== "tool_use" || !idOf(b.id) || typeof b.name !== "string") continue;
        calls.set(b.id, { name: b.name, input: b.input, at: timeOf(rec.timestamp) });
      }
      continue;
    }
    const note = notification(rec);
    if (note) {
      const job = jobs.get(note.id);
      if (!job || (note.tool && job.tool && note.tool !== job.tool)) continue;
      const { status } = note;
      const at = timeOf(rec.timestamp);
      if (status === "failed" || status === "completed") finish(job, status, at);
      else if (["killed", "stopped", "cancelled", "canceled", "expired"].includes(status) ||
        (job.task.kind === "monitor" && note.expired)) finish(job, "stopped", at);
      else if (status && status !== "running") finish(job, "unknown", null);
      continue;
    }
    if (rec.type !== "user") continue;
    // A local ! command moved to the background with Ctrl+B has no tool_use.
    // Require the matching shell input and its direct, local receipt.
    if (rec.rowSource === "local" && rec.promptId && typeof content === "string") {
      if (content.startsWith("<bash-input>") && rec.uuid) manual = rec;
      else if (manual && rec.promptId === manual.promptId && rec.parentUuid === manual.uuid) {
        const match = /^<bash-stdout>Command was manually backgrounded by user with ID: ([\w-]+)\. Output is being written to: /.exec(content);
        if (match) start(match[1], "shell", "", timeOf(manual.timestamp) ?? timeOf(rec.timestamp), null);
        manual = null;
      }
    }
    const result = rec.toolUseResult;
    if (result?.interrupted || result?.is_error || result?.error || result?.status === "failed") continue;
    const results = blocks.filter(b => b?.type === "tool_result");
    for (const b of results) {
      const tool = idOf(b.tool_use_id);
      if (!tool || b.is_error) continue;
      const call = calls.get(tool);
      const at = timeOf(rec.timestamp);
      if (["TaskStop", "KillShell", "KillBash"].includes(call?.name)) {
        const target = idOf(call.input?.task_id ?? call.input?.shell_id);
        finish(jobs.get(target), "stopped", at);
        continue;
      }
      // toolUseResult belongs to the record, not to every parallel result.
      if (results.length !== 1) continue;
      const job = launch(call, result);
      if (!job?.id) continue;
      const name = job.kind === "agent" ? description(call?.input) || description(result)
        : job.kind === "shell" || job.kind === "monitor" ? description(call?.input) : "";
      start(job.id, job.kind, name, call?.at ?? at, tool);
    }
  }
  return Array.from(jobs.values(), job => job.task);
}
