// Synthetic Claude Code records. No terminal, project files or model required.
import assert from "node:assert/strict";
import { test } from "node:test";
import { backgroundTasks } from "../threads/mods/timeline-terminal-chat/providers/claude/tasks.js";

const t = Date.parse("2026-12-15T10:00:00Z");
const at = offset => new Date(t + offset).toISOString();
const call = (id, name, input = {}) => ({ type: "assistant", timestamp: at(0),
  message: { content: [{ type: "tool_use", id, name, input }] } });
const receipt = (id, toolUseResult = {}, is_error = false) => ({ type: "user", timestamp: at(1000),
  message: { content: [{ type: "tool_result", tool_use_id: id, is_error }] }, toolUseResult });
const shell = [call("launch", "Bash", { description: "Check files", command: "private" }),
  receipt("launch", { backgroundTaskId: "sh", backgroundOutputPath: "private" })];
const xml = (id, tool, status) => "<task-notification>\n<task-id>" + id + "</task-id>\n" +
  (tool ? "<tool-use-id>" + tool + "</tool-use-id>\n<output-file>private</output-file>\n" : "") +
  (status ? "<status>" + status + "</status>\n" : "") + "<summary>Report</summary>\n</task-notification>";
const queued = prompt => ({ type: "attachment", timestamp: at(3000),
  attachment: { type: "queued_command", commandMode: "task-notification", prompt } });
const notice = text => ({ type: "user", timestamp: at(3000), promptSource: "system",
  origin: { kind: "task-notification" }, message: { content: [{ type: "text", text }] } });

test("a tool request is not a launch, and a successful launch is not a completion", () => {
  const requested = call("bg", "PowerShell", { command: "private", run_in_background: true });
  assert.deepEqual(backgroundTasks([requested]), []);
  assert.deepEqual(backgroundTasks([requested, receipt("bg", { backgroundTaskId: "ps" }, true)]), []);
  assert.deepEqual(backgroundTasks([requested, receipt("bg", { stdout: "started" })]), []);
  const tasks = backgroundTasks([...shell, requested, receipt("bg", { backgroundTaskId: "ps" })]);
  assert.deepEqual(tasks, [
    { id: "sh", kind: "shell", name: "Check files", started: t, status: "running", ended: null },
    { id: "ps", kind: "shell", name: "", started: t, status: "running", ended: null },
  ]);
  assert.ok(!JSON.stringify(tasks).includes("private"));
});

test("parallel tasks close independently through both notification formats, including duplicate deliveries", () => {
  const start = [...shell, call("m", "Monitor", { description: "Watch changes" }), receipt("m", { taskId: "monitor" }),
    call("a", "Agent", { description: "Review" }), receipt("a", { agentId: "agent", status: "async_launched", isAsync: true })];
  const done = xml("sh", "launch", "completed");
  const records = [...start, queued(done), notice(done), notice(xml("monitor", "m", "failed")),
    notice(xml("agent", "a", "killed")), ...start];
  const result = backgroundTasks(records);
  assert.deepEqual(result.map(x => [x.kind, x.status, x.ended]), [
    ["shell", "completed", t + 3000], ["monitor", "failed", t + 3000], ["agent", "stopped", t + 3000],
  ]);
  assert.deepEqual(backgroundTasks(records), result);
  assert.deepEqual(backgroundTasks([queued(done)]), []);
  assert.deepEqual(backgroundTasks([shell[1]])[0], { id: "sh", kind: "shell", name: "", started: t + 1000, status: "running", ended: null });
});

test("a stop needs a successful matching receipt and monitor expiry is distinct from ordinary events", () => {
  const stop = call("s", "TaskStop", { task_id: "sh" });
  for (const tail of [[stop], [stop, receipt("s", {}, true)], [stop, receipt("other")]])
    assert.equal(backgroundTasks([...shell, ...tail])[0].status, "running");
  assert.equal(backgroundTasks([...shell, stop, receipt("s")])[0].status, "stopped");
  const monitor = [call("m", "Monitor"), receipt("m", { taskId: "watch" })];
  const event = body => queued(xml("watch", "", "").replace("</task-notification>", "<event>" + body + "</event>\n</task-notification>"));
  assert.equal(backgroundTasks([...monitor, event("Monitor expired in the docs")])[0].status, "running");
  assert.equal(backgroundTasks([...monitor, event("[Monitor expired after 5m with no events emitted.]")])[0].status, "stopped");
});

test("only the local shell's own manual background receipt counts", () => {
  const line = (uuid, content) => ({ type: "user", rowSource: "local", promptId: "same", uuid, message: { content } });
  const request = line("input", "<bash-input>private</bash-input>");
  const result = { ...line("receipt", "<bash-stdout>Command was manually backgrounded by user with ID: job. Output is being written to: private.</bash-stdout><bash-stderr></bash-stderr>"), parentUuid: "input" };
  assert.deepEqual(backgroundTasks([request, result]), [
    { id: "job", kind: "shell", name: "", started: null, status: "running", ended: null },
  ]);
  for (const change of [{ parentUuid: "wrong" }, { promptId: "other" }, { rowSource: "recorded" }])
    assert.deepEqual(backgroundTasks([request, { ...result, ...change }]), []);
  assert.deepEqual(backgroundTasks([result]), []);
});

test("untrusted text, sidechains and mismatched tool IDs cannot finish a live job", () => {
  const body = xml("sh", "launch", "failed");
  const user = { type: "user", message: { content: body } };
  const wrong = [user, { ...user, promptSource: "user" }, { ...notice(body), isSidechain: true },
    queued(xml("sh", "other", "failed")), queued(xml("other", "launch", "failed")),
    queued("See " + body), queued(body + " pasted"), queued(xml("sh", "", "").replace("Report", "<status>failed</status>")),
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: body } }];
  assert.equal(backgroundTasks([...shell, ...wrong])[0].status, "running");
});

test("ordinary project tasks, synchronous agents and arbitrary tool results are not background work", () => {
  assert.deepEqual(backgroundTasks([null, {}, call("a", "Agent"), receipt("a", { status: "completed", agentId: "a1" }),
    call("b", "TaskCreate"), receipt("b", { taskId: "1" }), receipt("other", { taskId: "2" }),
    { ...shell[1], isSidechain: true }]), []);
  const start = [call("m", "mcp__demo__build", { description: "private parameter" }),
    receipt("m", { backgroundTaskId: "external" })];
  const [mcp] = backgroundTasks(start);
  assert.equal(mcp.kind, "mcp");
  assert.equal(mcp.name, "");
});

test("tail-only receipts retain structured identity without borrowing the wrong call's title", () => {
  const agent = receipt("a", { agentId: "reviewer", description: "Peer review", isAsync: true });
  const monitor = receipt("m", { taskId: "watch", persistent: false, timeoutMs: 30000 });
  const unnamed = receipt("t", { backgroundTaskId: "other" });
  const records = [call("u", "Bash", { description: "Unrelated" }), agent, monitor, unnamed];
  assert.deepEqual(backgroundTasks(records).map(x => [x.kind, x.name]), [
    ["agent", "Peer review"], ["monitor", ""], ["task", ""],
  ]);
  const ambiguous = { ...agent, message: { content: [...agent.message.content, ...monitor.message.content] } };
  assert.deepEqual(backgroundTasks([ambiguous]), []);
  const copied = [call("cmd", "Bash", { command: "private", description: "Run private" }),
    receipt("cmd", { backgroundTaskId: "copy" })];
  assert.equal(backgroundTasks(copied)[0].name, "");
});

test("a failed request, failed stop, or unrelated message cannot silently replace task state", () => {
  const stop = call("s", "TaskStop", { task_id: "sh" });
  assert.deepEqual(backgroundTasks([shell[0], receipt("launch", { backgroundTaskId: "sh", status: "failed" })]), []);
  assert.equal(backgroundTasks([...shell, stop, receipt("s", { status: "failed" })])[0].status, "running");
  const unexpected = queued(xml("sh", "launch", "unrecognized"));
  assert.equal(backgroundTasks([...shell, unexpected])[0].status, "unknown");
  const done = notice(xml("sh", "launch", "completed"));
  assert.equal(backgroundTasks([...shell, unexpected, done])[0].status, "completed");
  assert.equal(backgroundTasks([...shell, done, unexpected])[0].status, "completed");
});
