// node tests/console-controller.test.mjs
// Run the real controller and Claude adapter with deterministic Herdr, input and filesystem doubles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { messageFont, turnLayout, presentPage, normalizeReading, resolveAppearance } from "../threads/mods/timeline-terminal-chat/appearance.js";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";
import { ledger, pageOf, quoted } from "../threads/mods/timeline-terminal-chat/ledger.js";
import { ScrollRange } from "../threads/mods/timeline-terminal-chat/scroll.js";
import * as sent from "../threads/mods/timeline-terminal-chat/sent.js";
import * as menus from "../threads/mods/timeline-terminal-chat/menus.js";
import * as content from "../threads/mods/timeline-terminal-chat/content.js";
import * as send from "../threads/mods/timeline-terminal-chat/providers/claude/send.js";
import { Activity } from "../threads/mods/timeline-terminal-chat/activity.js";
import { backgroundTasks } from "../threads/mods/timeline-terminal-chat/providers/claude/tasks.js";
import * as screen from "../threads/mods/timeline-terminal-chat/providers/claude/live.js";
import { projectSlug, isClaude, buildTimeline, modelLabel } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { fallbackCatalog, opensInTerminal, withFound } from "../threads/mods/timeline-terminal-chat/providers/claude/catalog.js";
import { pastedPath, clipboardCommand, DraftPictures } from "../threads/mods/timeline-terminal-chat/draft-pictures.js";
import { wantedKeys, KEYS, keyContext, bindings } from "../threads/mods/timeline-terminal-chat/keys.js";

const source = (file) => readFileSync(new URL("../threads/mods/timeline-terminal-chat/" + file, import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace("export default class", "class").replace(/^export /gm, "");
const load = (file, host, name) => new Function(...Object.keys(host), source(file) + "\nreturn " + name + ";")(...Object.values(host));
const prompt = (text = "") => "─".repeat(40) + "\n❯ " + text + "\n" + "─".repeat(40);
const user = (uuid, text) => ({ type: "user", uuid, message: { content: text } });
const home = () => "C:/Users/demo";
const cwd = "C:\\Demo";
const registration = (pid, id) => ({ pid, sessionId: id, cwd, kind: "interactive" });
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("Only the foreground PID can identify a local session, even with several in one folder", async () => {
  const a = registration(19, "one"), b = registration(20, "two");
  const files = new Map([["19.json", a], ["20.json", b]]);
  const logFiles = ["one.jsonl", "two.jsonl"];
  const reads = [];
  let readable = true;
  const find = load("providers/claude/reader.js", {
    home, projectSlug,
    readTextFile: async (path) => { reads.push(path); return JSON.stringify(files.get(path.split("/").at(-1))); },
    readdir: async (path) => { reads.push(path); if (!readable) throw new Error("permission denied"); return logFiles; },
  }, "findSession");
  assert.equal(await find("../19"), null);
  assert.equal(reads.length, 0);
  assert.equal(await find(21, null, cwd), null);
  files.delete("20.json");
  assert.equal(await find(21, null, cwd), null);
  assert.deepEqual(reads, Array(2).fill(home() + "/.claude/sessions/21.json"));
  files.set("20.json", b);
  const session = await find(19, null, "c:/demo/");
  assert.equal(session.pid, 19);
  assert.equal(session.path, home() + "/.claude/projects/C--Demo/one.jsonl");
  assert.equal(await find(19, session, "C:/another"), null);
  logFiles.shift();
  assert.equal(await find(19, session), null);
  assert.equal(await find(19), null);
  a.sessionId = "two";
  assert.ok((await find(19)).path.endsWith("two.jsonl"));
  a.sessionId = "one";
  assert.equal(await find(19), null, "resuming an old session cannot turn a lost log into a new one");
  a.sessionId = "fresh";
  readable = false; assert.equal(await find(19), null); readable = true;
  assert.equal((await find(19)).path, null);
  for (const bad of [{ sessionId: "../../unsafe" }, { kind: "background" }, { pid: 20 }, { cwd: "\\\\remote\\share" }]) {
    files.set("19.json", { ...a, ...bad });
    assert.equal(await find(19), null);
  }
});

function editor(options = {}) {
  let value = { text: "", tokens: [] }, range = { start: 0, end: 0 };
  const handlers = new Map();
  return {
    placeholder: options.placeholder,
    replace_with_token(token) {
      const { start, end } = range, shift = token.text.length - (end - start);
      const tokens = value.tokens.filter(s => s.range.end <= start || s.range.start >= end).map(s =>
        s.range.end <= start ? s : { token:s.token, range:{start:s.range.start+shift,end:s.range.end+shift} });
      tokens.push({ token, range:{ start, end:start + token.text.length } });
      value = { tokens, text:value.text.slice(0,start) + token.text + value.text.slice(end) };
      range = { start:start+token.text.length,end:start+token.text.length };
    },
    set_auto_grow() {}, on(key, handler) { handlers.set(key, handler); }, fire(key, ...args) { handlers.get(key)(...args); },
    focus() {}, value: () => value.text, content: () => structuredClone(value),
    set_value(v) { value = typeof v === "string" ? { text: v, tokens: [] } : structuredClone(v); },
    selected_range: () => ({ ...range }), set_selected_range(r) { range = { ...r }; },
  };
}

async function fixture(store = new Map()) {
  const tasks = [];
  const f = {
    store, requests: [], actions: [], lookups: [], scanHosts: [],
    id: "one", status: "idle", screen: prompt(), writes: [], reads: [], notifications: [], scans: [], exposed: 0,
    log: { one: [user("a", "first message")], two: [user("b", "second message")] },
    term: { address: "t1", cwd, state: "live", foreground: { name: "claude.exe", cwd, pid: 19 }, program: { key: "claude" } },
  };
  const activeTab = () => f.tab ?? "local";
  const terminals = () => f.missing ? [] : [f.term, f.remote].filter(Boolean).map(k => ({ ...k, status: f.status }));
  const details = addr => ({ ...terminals().find(k => k.address === addr), status: { app: "claude-code", state: f.status }, ...f.override });
  const cx = {
    stop_propagation() {}, notify() {}, timer: { after() {} }, sleep: async () => {},
    spawn(fn) { tasks.push(fn(cx)); },
  };
  const provider = {
    name: "Claude", send, screen, buildTimeline, modelLabel, backgroundTasks,
    commands: {
      fallback: fallbackCatalog, withFound, opensInTerminal,
      scan: async (dir, machine) => {
        f.scans.push(dir); f.scanHosts.push(machine ?? null);
        return [{ name: machine ?? "local", skill: true, source: "Project" }];
      },
      ask: () => assert.fail("must never launch a separate Claude"),
    },
    findSession: async (pid, _known, dir, machine) => {
      f.reads.push("session"); f.lookups.push({ pid, dir, machine });
      if (f.preflight) await f.preflight;
      if (pid !== 19 || !f.id) return null;
      const source = machine ? f.remoteLog : f.log;
      const remote = machine ? { machine, root: "C:/Remote/.claude", home: "C:/Remote", platform: "windows" } : {};
      return { id: f.id, pid, cwd, dir: "logs", path: source?.[f.id] ? f.id : null, ...remote, ...f.sessionOverride };
    },
    Log: class {
      constructor(path, machine) { this.path = path; this.machine = machine; this.records = []; }
      async more() {
        if (f.readError) throw new Error("log unavailable");
        if (this.machine && f.remoteRead) await f.remoteRead;
        const rows = (this.machine ? f.remoteLog : f.log)[this.path];
        const changed = this.records.length !== rows.length;
        this.records = [...rows]; this.end = this.size = rows.length;
        return changed;
      }
    },
  };
  const host = {
    Activity, ...sent, ...menus, ...content, quoted, wantedKeys, KEYS, keyContext, home, appHome: home,
    pastedPath, clipboardCommand, window: () => ({ platform: f.platform ?? "windows" }), fileProbe: () => path => f.probe(path),
    View: class {}, TextareaState: { new: editor }, Diagrams: class {}, exec: () => assert.fail("unexpected helper"), notify: (n) => f.notifications.push(n),
    terminals, activeTab, agents: () => f.agents ?? [], panes: () => f.panes ?? [],
    layout: () => null, findNode: () => null,
    machines: () => f.machines ?? [],
    spaces: () => f.spaces ?? [{ id: "space", machine: null, active: true, tabs: [{ id: activeTab(), active: true }] }],
    run: (...args) => f.actions.push(args), props: () => ({}), closeOverlay() {},
    watchFolder: dir => f.watchFolder(dir),
    shared: (key) => store.get(key), setShared: (key, value) => store.set(key, value),
    providerOf: (...candidates) => candidates.some(isClaude) ? provider : null,
    hc: async (args) => {
      f.requests.push(args);
      if (args[0] === "get") {
        f.reads.push("get");
        if (f.beforeGet) f.beforeGet();
        return { code: 0, stdout: JSON.stringify(details(args.at(-1))) };
      }
      if (args[0] === "read") { f.reads.push("read"); return { code: 0, stdout: f.screen }; }
      f.writes.push(args);
      if (args[0] === "put" && f.put) return f.put(args);
      if (args[0] === "send" && f.paste) await f.paste;
      if (args[0] === "interrupt" && f.interruptOutcome) return { code: 0, stdout: JSON.stringify({ outcome: f.interruptOutcome }) };
      return f.failSend && args[0] === "send" ? { code: 1, stderr: f.sendError } : { code: 0 };
    },
  };
  const Console = load("main.js", host, "TimelineTerminalChat");
  const view = new Console();
  view.reset(null);
  Object.assign(view, {
    where: { terminal: "t1" }, p: provider, single: editor(), tokenN: 0,
    toTerminal() { f.exposed++; },
  });
  view.makeInputs();
  f.finish = async () => { while (tasks.length) await tasks.shift(); };
  f.step = async () => { view.screenAt = 0; await view.step(cx); };
  f.key = (key, extra) => view.keyDown({ key, ...extra }, cx);
  f.submit = (text) => { view.setText(text, cx); view.submit(cx); };
  await f.step(); await f.finish();
  assert.equal(view.sourceReady(), true);
  return Object.assign(f, { view, cx });
}

// The same terminal, pane, PID, project and session IDs exist on both machines.
// Only Herdr's qualified addresses and the origin of a session distinguish them.
async function remoteFixture() {
  const f = await fixture(), v = f.view;
  f.remote = { ...structuredClone(f.term), address: "loop/t1", machine: "loop" };
  f.remoteLog = { one: [user("a", "remote message")], two: [user("b", "other remote message")] };
  f.machines = [{ name: "loop", layout: "ready" }];
  f.spaces = [];
  f.panes = [];
  f.agents = [];
  for (const machine of [null, "loop"]) {
    const prefix = machine ? machine + "/" : "";
    const tab = prefix + "local", space = prefix + "space", pane = prefix + "pane", address = prefix + "t1";
    f.spaces.push({ id: space, machine, tabs: [{ id: tab, active: true }] });
    f.panes.push({ tab, pane, terminal: address, app: "claude-code" });
    f.agents.push({ address, space, tab, pane, app: "claude-code", focused: true });
  }
  f.select = tab => {
    f.tab = tab;
    for (const space of f.spaces) space.active = space.tabs[0].id === tab;
  };
  f.select("loop/local");
  f.store.set("threads.chat", { local: "t1", "loop/local": "loop/t1" });
  v.where = { follow: "threads.chat", stack: "view", child: "console", back: "main" };
  f.requests.length = 0;
  await f.step(); await f.finish();
  assert.equal(v.sourceReady(), true);
  assert.equal(v.addr, "loop/t1");
  return f;
}

const approvalScreen = command => ["─".repeat(40), "Bash command", command, "Do you want to proceed?",
  "❯ 1. Yes", "  2. No", "Enter to confirm · Esc to cancel"].join("\n");

async function remoteAction(f, action) {
  const v = f.view;
  if (action === "stop") f.status = "working";
  if (action === "approve") { f.status = "blocked"; f.screen = approvalScreen("node --test"); }
  await f.step(); await f.finish();
  if (action === "approve") v.dialogAt = 0;
  return () => {
    if (action === "stop") v.stopTurn(f.cx);
    if (action === "approve") v.answerOption(1, f.cx);
    if (action === "mode") v.cycleMode(f.cx);
    if (action === "send") f.submit("only for loop");
  };
}

test("SSH history, skill scans, usage and idle polling stay on the selected host without a local watch", async () => {
  const f = await remoteFixture(), v = f.view, usage = [];
  assert.deepEqual(v.tl.history, ["remote message"]);
  assert.equal(v.log.machine, "loop");
  assert.deepEqual(f.lookups.at(-1), { pid: 19, dir: cwd, machine: "loop" });
  assert.deepEqual(f.scanHosts, [null, "loop"], "a local skill cache cannot satisfy the same remote cwd");
  f.watchFolder = () => assert.fail("watchFolder must never receive a remote directory");
  v.loop = {}; v.watch(f.cx); await f.finish(); v.loop = null;
  assert.equal(v.watching, null);
  v.p.usage = { option: () => true, read: async (...args) => { usage.push(args); return {}; } };
  f.remoteLog.one.push(user("new", "received remotely"));
  v.readAt = 0;
  await f.step(); await f.finish();
  assert.deepEqual(v.tl.history, ["remote message", "received remotely"]);
  assert.deepEqual(usage, [["one", true, "loop"]]);
  v.log.start = 100;
  Object.assign(v, { searchInput: editor(), searchList: {}, list: {} });
  v.openSearch(f.cx);
  assert.notEqual(v.search.history, v.log);
  assert.equal(v.search.history.machine, "loop");
  assert.equal(v.search.history.path, v.log.path);
});

const footer = counts => prompt() + "\n  ⏵⏵ auto mode on" + (counts ? " · " + counts : "");
const runningShell = id => [
  { type: "assistant", uuid: id + "call", message: { content: [{ type: "tool_use", name: "Bash", id, input: { description: "Run tests" } }] } },
  { type: "user", uuid: id + "result", message: { content: [{ type: "tool_result", tool_use_id: id, content: "started" }] },
    toolUseResult: { backgroundTaskId: id } },
];
const taskFailure = id => ({ type: "attachment", uuid: id + "fail", attachment: { type: "queued_command", commandMode: "task-notification",
  prompt: `<task-notification><task-id>${id}</task-id><status>failed</status></task-notification>` } });

test("the task card never types into SSH, and Esc closes it before it could stop work", async () => {
  const f = await remoteFixture(), v = f.view;
  f.remoteLog.one.push(...runningShell("sh"));
  f.status = "working";
  f.screen = "✽ Undulating… (4m 32s · ↓ 21.4k tokens)\n" + footer("1 shell, 1 monitor · esc to interrupt");
  await f.step();
  assert.equal(v.status, "working");
  assert.equal(v.activity.label, "1 shell, 1 monitor");
  assert.deepEqual(v.activity.details().map(x => x.name), ["Run tests"]);
  v.setText("original", f.cx);
  v.toggleActivity(f.cx);
  assert.equal(v.menu.kind, "activity");
  assert.equal(v.wantedKeys().has("escape"), true);
  f.key("escape");
  assert.equal(v.menu, null);
  assert.equal(v.text(), "original");
  assert.deepEqual(f.writes, []);
  f.submit("wait for me");
  await f.step(); await f.finish();
  assert.deepEqual(v.queue().map(m => m.text), ["wait for me"]);
  assert.equal(v.canSteer(v.queue()[0]), true);
  assert.deepEqual(f.writes, []);
  f.screen = footer("1 shell, 1 monitor");
  await f.step(); await f.finish();
  assert.equal(v.status, "idle");
  assert.equal(v.activity.count, 2);
  assert.deepEqual(f.writes, [["send", "loop/t1", "wait for me"]]);
});

test("the same terminal id on SSH and locally cannot exchange counts, names or drafts", async () => {
  const f = await remoteFixture(), v = f.view;
  f.screen = footer("1 shell");
  f.remoteLog.one.push(...runningShell("remote")); v.dirty = true;
  await f.step();
  v.setText("remote draft", f.cx);
  v.toggleActivity(f.cx);
  f.screen = ""; await f.step();
  assert.equal(v.activity.stale, true);
  assert.equal(v.activity.count, 1);
  assert.deepEqual(v.activity.details(), []);
  f.select("local"); f.screen = footer("1 shell"); await f.step();
  assert.equal(v.menu, null);
  assert.equal(v.text(), "");
  assert.deepEqual(v.activity.details(), []);
  f.select("loop/local"); await f.step();
  assert.equal(v.activity.stale, false);
  assert.equal(v.activity.details()[0].id, "remote");
  assert.equal(v.text(), "remote draft");
  v.toggleActivity(f.cx);
  f.machines = []; await f.step();
  assert.equal(v.menu, null);
  assert.equal(v.activity, null);
  f.machines = [{ name: "loop", layout: "ready" }];
  f.screen = footer(""); await f.step();
  assert.equal(v.activity.visible, false);
  assert.equal(v.text(), "remote draft");
  f.screen = footer("1 shell"); await f.step();
  assert.deepEqual(v.activity.details(), [], "a new count cannot resurrect the stopped shell");
  assert.deepEqual(f.writes, []);
});

test("a delayed remote screen is dropped even after switching to the same address again", async () => {
  const f = await remoteFixture(), v = f.view;
  let resume;
  const original = v.p.send;
  v.p.send = { ...original, readScreen: () => new Promise(resolve => { resume = resolve; }) };
  const pending = f.step(); await turn();
  v.p.send = original;
  f.select("local"); await f.step();
  f.select("loop/local"); f.screen = footer("1 monitor"); await f.step();
  resume(footer("23 shells")); await pending;
  assert.equal(v.activity.label, "1 monitor");
  assert.deepEqual(f.writes, []);
});

test("a new failure survives a tab switch until reviewed, without replaying old failures", async () => {
  const f = await remoteFixture(), v = f.view;
  f.remoteLog.two.push(...runningShell("old"), taskFailure("old"), ...runningShell("now"));
  f.id = "two"; v.remoteVerifiedAt = 0;
  f.screen = footer("1 shell"); await f.step();
  assert.equal(v.activity.failed.length, 0);
  f.remoteLog.two.push(taskFailure("now")); v.dirty = true;
  f.screen = footer(""); await f.step();
  assert.equal(v.activity.count, 0);
  assert.equal(v.activity.visible, true);
  f.select("local"); await f.step();
  assert.equal(v.activity.visible, false);
  f.select("loop/local"); await f.step();
  assert.deepEqual(v.activity.failed.map(t => t.id), ["now"]);
  v.toggleActivity(f.cx);
  f.remoteLog.two.push(...runningShell("later"), taskFailure("later")); v.dirty = true;
  await f.step();
  f.key("escape");
  assert.deepEqual(v.activity.failed.map(t => t.id), ["later"]);
  v.toggleActivity(f.cx); f.key("escape");
  assert.equal(v.activity.visible, false);
  f.remoteLog.two.push(taskFailure("later")); v.dirty = true; await f.step();
  assert.equal(v.activity.visible, false);
  assert.deepEqual(f.writes, []);
});

test("launch receipts refresh the screen promptly and completion closes an open card", async () => {
  const f = await fixture(), v = f.view;
  f.log.one.push(...runningShell("sh")); f.screen = footer("1 shell"); v.dirty = true;
  await v.step(f.cx);
  assert.equal(v.activity.count, 1);
  v.toggleActivity(f.cx);
  f.screen = footer(""); v.screenAt = Date.now() - 3200;
  await v.step(f.cx);
  assert.equal(v.activity.visible, false);
  assert.equal(v.menu, null);
  assert.deepEqual(f.writes, []);
});

test("a launch receipt can precede the first painted count, including an idle SSH prompt", async () => {
  const f = await remoteFixture(), v = f.view;
  f.remoteLog.one.push(...runningShell("sh")); v.dirty = true; f.screen = footer("");
  await v.step(f.cx);
  assert.equal(v.activity.visible, false);
  f.screen = footer("1 shell"); v.screenAt = Date.now() - 1500;
  await v.step(f.cx);
  assert.equal(v.activity.details()[0]?.name, "Run tests");
  f.screen = footer(""); await f.step();
  f.select("local"); await f.step();
  f.select("loop/local"); f.screen = footer("1 shell"); await f.step();
  assert.deepEqual(v.activity.details(), []);
});

test("a remote resume with the same PID and shell count refreshes the session before merging names", async () => {
  const f = await remoteFixture(), v = f.view;
  f.remoteLog.one.push(...runningShell("before")); v.dirty = true;
  f.screen = footer("1 shell"); await f.step();
  assert.equal(v.activity.details()[0].id, "before");
  v.toggleActivity(f.cx);
  f.id = "two"; f.remoteLog.two.push(...runningShell("after"));
  v.remoteVerifiedAt = Date.now() - 2100;
  v.screenAt = Date.now() - 2100;
  f.status = "working";
  await v.step(f.cx);
  assert.equal(v.activity.details()[0].id, "after");
  assert.equal(v.menu, null);
});

test("activity actions stay bound to the original session and never send task commands", async () => {
  const f = await remoteFixture(), v = f.view;
  f.screen = footer("1 shell"); await f.step();
  v.setText("draft", f.cx);
  const nodes = new Map(), el = recordElements(nodes);
  const { activityButton, activityCard } = load("composer.js", {
    LOOK, div: el, v_flex: el, h_flex: el, icon: el, Popup: { new: el }, shortPath: s => s,
  }, "{activityButton, activityCard}");
  v.H = 500;
  activityButton(v, {}, 190);
  nodes.get("bg-toggle").on_click({}, f.cx);
  activityCard(v, {}, 810);
  const delayedClick = nodes.get("bg-terminal").on_click;
  delayedClick({}, f.cx);
  assert.equal(f.exposed, 1);
  assert.equal(v.text(), "draft");
  assert.equal(v.menu, null);
  f.select("local"); await f.step();
  delayedClick({}, f.cx);
  assert.equal(f.exposed, 1);
  assert.deepEqual(f.writes, []);
});

test("Steer now goes to the remote foreground once while its shell and monitor stay visible", async () => {
  const f = await remoteFixture(), v = f.view;
  f.status = "working";
  f.screen = "✽ Undulating… (4m 32s · ↓ 21.4k tokens)\n" + footer("1 shell, 1 monitor · esc to interrupt");
  await f.step();
  f.submit("later");
  v.setText("priority", f.cx);
  v.toggleActivity(f.cx);
  v.submit(f.cx, { steer: true });
  await f.finish();
  assert.equal(v.menu, null);
  assert.equal(v.activity.count, 2);
  assert.deepEqual(v.queue().map(m => m.text), ["later"]);
  assert.deepEqual(f.writes, [["send", "loop/t1", "priority"]]);
});

test("native permission prompts take precedence over background details without losing the count", async () => {
  const f = await fixture(), v = f.view;
  f.screen = footer("1 background task"); await f.step();
  v.toggleActivity(f.cx);
  f.status = "blocked"; f.screen = approvalScreen("npm test"); await f.step();
  assert.equal(v.menu, null);
  assert.ok(v.dialog);
  assert.equal(v.activity.stale, true);
  assert.equal(v.activity.count, 1);
  v.toggleActivity(f.cx);
  assert.equal(v.menu, null);
  f.status = "idle"; f.screen = footer(""); await f.step();
  assert.equal(v.activity.visible, false);
  assert.deepEqual(f.writes, []);
});

test("a total alone never gets names from a different category or an ambiguous group", () => {
  const a = new Activity();
  a.read(backgroundTasks([...runningShell("a"), ...runningShell("b")]), true);
  for (const counts of ["1 background task", "1 shell", "3 shells"]) {
    a.observe(screen.backgroundActivity(footer(counts)));
    assert.equal(a.visible, true);
    assert.deepEqual(a.details(), []);
  }
  a.observe(screen.backgroundActivity(footer("2 shells")));
  assert.deepEqual(a.details().map(t => t.id), ["a", "b"]);
});

test("failed SSH reads cannot supply cached stdout as a live footer", async () => {
  const io = { hc: async () => ({ code: 1, stdout: footer("9 shells") }) };
  assert.equal(await send.readScreen(io, "loop/t1"), "");
});

test("SSH drafts and queues stay separate from the same PID and session on this computer", async () => {
  const f = await remoteFixture(), v = f.view;
  f.status = "working"; await f.step();
  f.submit("remote queue"); v.setText("remote draft", f.cx);
  f.select("local"); await f.step(); await f.finish();
  assert.equal(v.addr, "t1"); assert.deepEqual(v.tl.history, ["first message"]);
  assert.equal(v.text(), ""); assert.deepEqual(v.queue(), []);
  f.submit("local queue"); v.setText("local draft", f.cx);
  f.select("loop/local"); await f.step(); await f.finish();
  assert.equal(v.text(), "remote draft");
  assert.deepEqual(v.queue().map(m => m.text), ["remote queue"]);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "loop/t1", "remote queue"]]);
  f.select("local"); await f.step(); await f.finish();
  assert.deepEqual(f.writes.at(-1), ["send", "t1", "local queue"]);
  assert.equal(v.text(), "local draft");
  assert.deepEqual(v.pending_sends.map(m => m.text), ["local queue"]);
});

test("a late SSH log read cannot overwrite the local transcript or release its queue", async () => {
  const f = await remoteFixture(), v = f.view;
  let resume;
  f.remoteRead = new Promise(r => { resume = r; });
  f.remoteLog.one.push(user("late", "late remote record"));
  v.dirty = true;
  const pending = f.step(); await turn();
  f.select("local"); await f.step(); await f.finish();
  v.setText("local draft", f.cx);
  v.setQueue(["local queue"]);
  resume(); await pending; await f.finish();
  assert.deepEqual(v.tl.history, ["first message"]);
  assert.equal(v.text(), "local draft");
  assert.deepEqual(v.queue().map(m => m.text), ["local queue"]);
  assert.deepEqual(f.writes, []);
});

test("SSH pane props resolve on this client and Terminal focuses only the selected remote pane", async () => {
  const f = await remoteFixture(), v = f.view;
  delete v.toTerminal;
  v.openPane(f.agents[1]);
  assert.deepEqual(f.actions.pop(), ["pane.split", {
    direction: "right", pane: "loop/pane", mod: "timeline-terminal-chat", props: { terminal: "t1", relative: true },
  }]);
  f.select("local"); v.toTerminal();
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.store.get("threads.chat"), { local: "t1", "loop/local": "loop/t1" });
  f.select("loop/local"); v.toTerminal();
  assert.deepEqual(f.actions, [["layout.select", { stack: "view", child: "main" }], ["pane.focus", { pane: "loop/pane" }]]);
  assert.deepEqual(f.store.get("threads.chat"), { local: "t1" });
  v.where = { terminal: "t1", relative: true, pane: "loop/console" };
  f.panes.push({ tab: "loop/local", pane: "loop/console", mod: "timeline-terminal-chat" });
  await f.step();
  f.submit("pane message"); await f.finish();
  assert.deepEqual(f.writes, [["send", "loop/t1", "pane message"]]);
});

test("an unqualified standalone pane cannot silently bind the local t1 inside an SSH tab", async () => {
  const f = await remoteFixture(), v = f.view;
  f.panes = [{ tab: f.tab, pane: "loop/console", mod: "timeline-terminal-chat" }];
  v.where = { terminal: "t1", pane: "loop/console" };
  await v.tick(f.cx);
  f.submit("private to loop"); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.equal(v.sourceReady(), false);
});

test("a pane-less SSH Claude needs explicit ownership in the active space and tab", async () => {
  const f = await remoteFixture(), v = f.view;
  f.panes.pop();
  f.agents[1].pane = null;
  assert.equal(v.sourceReady(), true);
  f.submit("belongs to loop"); await f.finish();
  assert.deepEqual(f.writes, [["send", "loop/t1", "belongs to loop"]]);
  f.agents[1].space = "space";
  v.cycleMode(f.cx); await f.finish();
  assert.equal(v.sourceReady(), false);
  assert.equal(f.writes.length, 1);
});

const remoteWrites = {
  send: ["send", "loop/t1", "only for loop"],
  stop: ["interrupt", "--json", "--timeout", "2", "loop/t1"],
  approve: ["keys", "loop/t1", "1"],
  mode: ["keys", "loop/t1", "shift+tab"],
};
for (const [action, expected] of Object.entries(remoteWrites)) {
  test("SSH " + action + " verifies and acts on the qualified address only", async () => {
    const f = await remoteFixture(), act = await remoteAction(f, action);
    f.lookups.length = 0;
    f.override = { machine: undefined }; // hc get can omit this separate field.
    act(); await f.finish();
    assert.deepEqual(f.writes, [expected]);
    assert.ok(f.lookups.length > 0 && f.lookups.every(s => s.machine === "loop"));
    assert.ok(f.requests.every(args => args.includes("loop/t1") && !args.includes("t1")));
  });

  test("SSH " + action + " cannot cross a tab switch during the final session lookup", async () => {
    const f = await remoteFixture(), act = await remoteAction(f, action);
    let resume;
    f.preflight = new Promise(r => { resume = r; });
    f.lookups.length = 0;
    act(); await turn();
    assert.equal(f.lookups.at(-1)?.machine, "loop");
    f.preflight = null; f.select("local"); f.status = "idle"; f.screen = prompt();
    await f.step(); f.view.setText("local draft", f.cx);
    resume(); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.equal(f.view.text(), "local draft");
    assert.deepEqual(f.view.tl.history, ["first message"]);
  });
}

test("a late SSH registration cannot replace a newer session after switching away and back", async () => {
  const f = await remoteFixture(), v = f.view;
  const first = v.sess, findSession = v.p.findSession;
  let resume;
  v.p.findSession = () => new Promise(resolve => { resume = resolve; });
  v.remoteVerifiedAt = 0;
  const oldPoll = f.step(); await turn();
  v.p.findSession = findSession;
  f.select("local"); await f.step();
  f.select("loop/local"); f.id = "two"; await f.step();
  assert.equal(v.sess.id, "two");
  v.setText("new draft", f.cx);
  resume(first); await oldPoll; await f.finish();
  assert.equal(v.sess.id, "two");
  assert.deepEqual(v.tl.history, ["other remote message"]);
  assert.equal(v.text(), "new draft");
});

for (const action of ["approve", "mode", "stop"]) {
  test("SSH " + action + " cannot act on a replacement question during the final lookup", async () => {
    const f = await remoteFixture(), act = await remoteAction(f, action);
    let resume;
    f.preflight = new Promise(r => { resume = r; });
    f.lookups.length = 0;
    act(); await turn();
    assert.equal(f.lookups.at(-1)?.machine, "loop");
    f.status = "blocked";
    f.screen = approvalScreen("node --test another-suite");
    resume(); await f.finish();
    assert.deepEqual(f.writes, []);
  });
}

test("a delayed SSH interrupt never stops a subsequent prompt in the same session", async () => {
  const f = await remoteFixture(), v = f.view;
  f.submit("first"); await f.finish();
  f.remoteLog.one.push(user("first", "first"));
  f.status = "working"; await f.step();
  let resume;
  f.preflight = new Promise(r => { resume = r; });
  f.lookups.length = 0;
  v.stopTurn(f.cx); await turn();
  assert.equal(f.lookups.at(-1)?.machine, "loop");
  f.preflight = null;
  f.remoteLog.one.push(
    { type: "assistant", uuid: "answer", message: { content: [{ type: "text", text: "finished" }] } },
    user("second", "new prompt"),
  );
  v.dirty = true;
  await f.step();
  resume(); await f.finish();
  assert.deepEqual(f.writes, [["send", "loop/t1", "first"]]);
  assert.equal(v.interrupting, false);
});

test("SSH terminal IO rejects local or differently qualified targets before any host call", async () => {
  const f = await remoteFixture(), io = f.view.sourceIO(f.cx);
  f.requests.length = 0;
  for (const target of ["t1", "other/t1", "loop/t2"]) {
    for (const args of [
      ["get", "--json", target], ["read", target, "--lines", "0"], ["send", target, "private"],
      ["send", "--force", target, "private"], ["keys", target, "1"], ["interrupt", "--json", "--timeout", "2", target],
      ["put", "--json", target, "image.png"],
    ]) assert.notEqual((await io.hc(args)).code, 0);
  }
  assert.deepEqual(f.requests, []);
});

for (const problem of ["new draft", "approval"]) {
  test("SSH send stops when the final lookup overlaps a terminal change (" + problem + ")", async () => {
    const f = await remoteFixture(), act = await remoteAction(f, "send");
    let resume;
    f.preflight = new Promise(resolve => { resume = resolve; });
    f.lookups.length = 0;
    act(); await turn();
    assert.equal(f.lookups.at(-1)?.machine, "loop");
    // The terminal can redraw before the status changes from idle to blocked.
    f.screen = problem === "approval" ? approvalScreen("node --test") : prompt("work in progress");
    resume(); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.equal(f.view.text(), "only for loop");
  });
}

for (const stderr of ["connection lost", "blocked"]) {
  test("an SSH paste reporting " + stderr + " waits for a late receipt without automatic replay", async () => {
    const f = await remoteFixture(), v = f.view;
    f.failSend = true; f.sendError = stderr;
    f.submit("slow receipt"); await f.finish();
    assert.deepEqual(f.writes, [["send", "loop/t1", "slow receipt"]]);
    assert.equal(v.text(), "");
    assert.deepEqual(v.queue().map(m => m.text), ["slow receipt"]);
    assert.equal(v.queueUncertain(v.queue()[0]), true);
    f.failSend = false;
    v.setText("next draft", f.cx);
    await f.step(); await f.finish();
    assert.equal(f.writes.length, 1);
    f.remoteLog.one.push(user("receipt", "slow receipt"));
    v.readAt = 0;
    await f.step(); await f.finish();
    assert.equal(f.writes.length, 1);
    assert.equal(v.text(), "next draft");
    assert.deepEqual(v.queue(), []);
    assert.equal(v.note, null);
    assert.equal(v.tl.history.filter(text => text === "slow receipt").length, 1);
  });
}

test("SSH writes reject mismatched machine, address, process, registration and session root", async () => {
  for (const change of [
    f => { f.override = { machine: "elsewhere" }; },
    f => { f.override = { address: "t1" }; },
    f => { f.override = { foreground: { name: "claude.exe", pid: 20 } }; },
    f => { f.sessionOverride = { machine: null }; },
    f => { f.sessionOverride = { machine: "another" }; },
    f => { f.sessionOverride = { root: "C:/Different/.claude" }; },
    f => { f.id = "two"; },
    f => { f.id = null; },
  ]) {
    const f = await remoteFixture();
    change(f);
    f.submit("private"); await f.finish();
    f.status = f.view.status = "working";
    f.view.stopTurn(f.cx); await f.finish();
    assert.deepEqual(f.writes, [], String(change));
    assert.equal(f.view.text(), "private");
  }
});

test("a disconnected or mismatched SSH owner cannot reuse a cached session for writes", async () => {
  for (const change of [
    f => { f.machines[0].layout = "unavailable"; },
    f => { f.machines.length = 0; },
    f => { f.spaces[1].machine = "other"; },
    f => { f.spaces[1].id = "space"; },
    f => { f.panes[1].pane = "pane"; },
    f => { f.panes[1].tab = "local"; },
    f => { f.remote.machine = "other"; },
    f => { f.remote = null; },
    f => { f.store.set("threads.chat", { "loop/local": "t1" }); },
  ]) {
    const f = await remoteFixture();
    change(f);
    f.submit("must stay here"); f.view.cycleMode(f.cx);
    await f.finish();
    assert.deepEqual(f.writes, [], String(change));
    assert.equal(f.view.sourceReady(), false, String(change));
    assert.equal(f.view.text(), "must stay here");
  }
});

test("Folding from the last reply and reopening beside its prompt retain follow mode", async () => {
  const { view: v, cx, writes } = await fixture();
  const rows = [{kind:"user",key:"u"}, {kind:"reply",key:"a",text:"hello"}, {kind:"command",key:"m",name:"/model"}];
  v.pageRows = ledger(rows);
  const initial = v.folded;
  v.selection = { text:"hello" };
  v.toggleTurn(v.pageRows[1].turnKey, cx);
  assert.notEqual(v.folded, initial);
  assert.equal(v.selection, null);
  assert.ok(v.folded.has("u"));
  v.pageRows = ledger(rows, {folded:v.folded});
  assert.deepEqual(v.pageRows.map(x => x.kind), ["user", "command"]);
  v.toggleTurn(v.pageRows[1].turnKey, cx);
  assert.ok(v.folded.has("u"));
  v.seek = null;
  v.toggleTurn(v.pageRows[0].turnKey, cx);
  assert.equal(v.folded.size, 0);
  assert.equal(v.pinned, true);
  assert.equal(v.seek, "end");
  assert.deepEqual(writes, []);
});

test("Clicking a continued rail returns to the prompt, while folding an older turn keeps the page", async () => {
  const { view: v, cx } = await fixture();
  const rows = [{kind:"user",key:"u"}, {kind:"reply",key:"a",text:"hello"},
    {kind:"user",key:"v"}, {kind:"reply",key:"b",text:"world"}];
  v.pageRows = pageOf(ledger(rows), null, 3).rows;
  v.firstKey = v.pageRows[0].key;
  v.toggleTurn(v.pageRows[0].turnKey, cx);
  assert.equal(v.pageAnchor, "user|u");
  assert.equal(v.seek, "user|u");
  assert.equal(v.pinned, false);
  v.pageRows = pageOf(ledger(rows, {folded:v.folded}), v.pageAnchor).rows;
  v.firstKey = v.pageRows[0].key;
  v.toggleTurn("v", cx);
  assert.equal(v.pageAnchor, "user|u");
  assert.equal(v.seek, "user|v");
  assert.equal(v.pinned, false);
  assert.deepEqual([...v.folded], ["u", "v"]);
});

test("Initial load is read-only, only local and fallback commands are listed", async () => {
  const f = await fixture(), v = f.view;
  assert.deepEqual(f.scans, [cwd]);
  assert.deepEqual(v.tl.history, ["first message"]);
  v.setText("/", f.cx);
  assert.ok(v.menu.items.some((x) => x.name === "compact"));
  v.setText("/loc", f.cx);
  assert.equal(v.menu.items[0].name, "local");
  assert.deepEqual(f.writes, []);
});

test("A project skill stays a user prompt from submission through its command receipt", async () => {
  const f = await fixture(), v = f.view;
  f.submit("/local explain"); await f.finish();
  assert.equal(v.pending_sends[0].skill, true);
  assert.equal(v.pending_sends[0].command, true);
  f.log.one.push({ ...user("skill", "<command-message>local</command-message>\n<command-name>/local</command-name>\n<command-args>explain</command-args>"), origin: {kind:"human"} });
  await f.step();
  assert.equal(v.pending_sends.length, 0);
  assert.equal(v.rows.at(-1).kind, "user");
  assert.equal(v.rows.at(-1).text, "/local explain");
  assert.deepEqual(f.writes, [["send", "t1", "/local explain"]]);
});

test("Losing the terminal, session registration or transcript clears history and blocks writes", async () => {
  for (const lose of [
    (f) => { f.missing = true; }, (f) => { f.id = null; }, (f) => { f.readError = true; f.view.dirty = true; },
    (f) => { f.term.foreground.name = "powershell.exe"; }, (f) => { f.term.machine = "remote"; },
    (f) => { f.term.address = f.view.where.terminal = "remote/t1"; }, (f) => { f.term.state = "finished"; },
  ]) {
    const f = await fixture(), v = f.view;
    lose(f); await f.step();
    assert.equal(v.sourceReady(), false);
    assert.ok(v.sourceIssue);
    assert.deepEqual(v.rows, []);
    f.submit("must not leave"); v.stopTurn(f.cx); v.cycleMode(f.cx); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.equal(v.text(), "must not leave");
  }
});

test("Timeline accepts a terminal named 2.1.351 with argv[0] claude", async () => {
  const f = await fixture(), v = f.view;
  f.term.foreground = { name: "2.1.351", argv: ["claude", "--resume"], cwd, pid: 19 };
  await f.step(); await f.finish();
  assert.equal(v.sourceReady(), true);
  assert.equal(v.sourceIssue, null);
});

test("a stale Claude report cannot keep Timeline attached after returning to a shell", async () => {
  const f = await fixture(), v = f.view;
  f.term.report = { app: "claude-code" };
  f.term.foreground = { name: "zsh", argv: ["claude"], cwd, pid: 19 };
  await f.step(); await f.finish();
  assert.equal(v.sourceReady(), false);
  assert.deepEqual(v.rows, []);
  f.submit("keep this draft"); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.equal(v.text(), "keep this draft");
});

test("Timeline still accepts a Node foreground identified by a Claude report", async () => {
  const f = await fixture();
  delete f.term.program;
  f.term.report = { app: "claude-code" };
  f.term.foreground = { name: "node", argv: ["/usr/bin/node", "cli.js"], cwd, pid: 19 };
  await f.step(); await f.finish();
  assert.equal(f.view.sourceReady(), true);
});

test("Switching sessions in one process isolates drafts, queue, selection, pending and history", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  f.submit("queued");
  v.setText("draft\n", f.cx);
  v.selection = "old"; v.folded.add("abc"); v.pending_sends.push({ text: "old", position: 0 });
  v.stop();
  assert.equal(v.input.value(), "draft\n");
  assert.equal(v.sourceReady(), false);
  assert.deepEqual(f.writes, []);
  f.id = "two"; v.paused = false; await f.step();
  assert.equal(v.input.value(), "");
  assert.equal(v.selection, null); assert.equal(v.folded.size, 0);
  assert.deepEqual(v.tl.history, ["second message"]);
  assert.deepEqual(v.queue(), []); assert.deepEqual(v.pending_sends, []);
  v.setText("other", f.cx);
  f.id = "one"; await f.step();
  assert.equal(v.input.value(), "draft\n");
  assert.deepEqual(v.queue(), [{ text: "queued", images: [] }]);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "queued"]]);
  assert.equal(v.input.value(), "draft\n");
});

test("The first log can appear after the first message without resetting a new draft", async () => {
  const f = await fixture(), v = f.view;
  f.id = "fresh"; await f.step();
  assert.equal(v.sourceReady(), true); assert.equal(v.log, null);
  f.submit("hello"); await f.finish(); v.setText("next", f.cx);
  f.log.fresh = [user("new", "hello")]; await f.step();
  assert.deepEqual(v.tl.history, ["hello"]);
  assert.equal(v.pending_sends.length, 0); assert.equal(v.text(), "next");
  assert.deepEqual(f.writes, [["send", "t1", "hello"]]);
});

test("Writes recheck both live process and session, including the last Esc decision", async () => {
  for (const change of [
    (f) => { f.id = "two"; },
    (f) => { f.override = { address: "t2" }; },
    (f) => { f.override = { foreground: { name: "claude.exe", pid: 20 } }; },
    (f) => { f.override = { foreground: { name: "cmd.exe", pid: 19 } }; },
    (f) => { f.override = { machine: "remote" }; },
  ]) {
    const f = await fixture(), v = f.view;
    change(f);
    f.submit("private"); await f.finish();
    assert.deepEqual(f.writes, []); assert.equal(v.text(), "private");
    f.status = v.status = "working";
    v.stopTurn(f.cx); await f.finish();
    assert.deepEqual(f.writes, []);
  }
});

for (const create of [fixture, remoteFixture]) {
  const host = create === fixture ? "local" : "SSH";
  for (const timing of ["pasting", "sent", "first idle", "working"]) {
    test(host + " rapid Esc during " + timing + " stops only this turn and returns the text once", async () => {
      const f = await create(), v = f.view;
      const log = (f.remoteLog ?? f.log).one;
      const msg = "剛才打的字\nsecond line";
      let release;
      if (timing === "pasting") f.paste = new Promise(r => { release = r; });
      v.setText(msg, f.cx);
      const keys = promptKeys(f);
      keys.press("enter");
      await turn();
      if (timing === "first idle") await f.step();
      const started = async () => {
        log.push(user("received", msg));
        v.dirty = true; f.status = "working";
        await f.step(); await turn();
      };
      if (timing === "working") await started();
      for (let n = 0; n < 4; ++n) { keys.press("escape"); await turn(); }
      if (timing !== "working") {
        assert.deepEqual(f.writes, [["send", v.addr, msg]], "no key into an idle prompt or partially pasted text");
        await started();
      }
      assert.equal(f.writes.at(-1)[0], "interrupt", "do not wait for the send to resolve");
      release?.(); await f.finish();
      v.setText("typing next", f.cx);
      keys.press("escape"); await f.finish();
      log.push(user("interrupted", "[Request interrupted by user]"));
      v.dirty = true; f.status = "idle";
      await f.step(); await f.finish(); await f.step();
      assert.equal(v.text(), msg + "\ntyping next");
      assert.deepEqual(f.writes, [["send", v.addr, msg], ["interrupt", "--json", "--timeout", "2", v.addr]]);
      assert.ok(v.rows.some(r => r.key === "u:received"), "keep a real interruption in the transcript");
      assert.equal(v.awaitingReceipt(), false);
    });
  }
}

test("Submitting and changing status keep the native input that owns Esc and typing", async () => {
  const f = await fixture(), v = f.view;
  const input = v.input;
  v.setText("hello", f.cx);
  promptKeys(f).press("enter");
  assert.equal(v.input, input);
  await f.finish();
  f.status = "working"; await f.step();
  assert.equal(v.input, input);
  assert.equal(v.placeholderNow(), "working");
});

test("An authoritative working turn can be stopped while the app snapshot is still idle", async () => {
  const f = await fixture(), v = f.view;
  f.override = { turn: 4 };
  f.submit("original"); await f.finish();
  f.override.status = { state: "working", app: "claude-code" };
  f.interruptOutcome = "stopped";
  f.key("escape"); await f.finish();
  assert.deepEqual(f.writes.at(-1), ["interrupt", "--json", "--timeout", "2", "t1"]);
  f.override = { turn: 5 };
  await f.step(); await f.finish();
  assert.equal(v.text(), "original");
  assert.equal(v.pending_sends.length, 0);
});

test("An early Esc still reaches Core when the app misses the entire working state", async () => {
  const f = await remoteFixture(), v = f.view;
  f.override = { turn: 4 };
  f.submit("original"); await f.finish();
  f.key("escape"); await f.finish();
  assert.equal(f.writes.length, 1);
  v.setText("next\n", f.cx);
  f.override.status = { state: "working", app: "claude-code" };
  f.interruptOutcome = "stopped";
  await f.step(); await f.finish();
  assert.equal(f.writes.at(-1)[0], "interrupt");
  f.override = { turn: 5 };
  await f.step(); await f.finish();
  assert.equal(v.input.value(), "original\nnext\n");
  assert.equal(v.pending_sends.length, 0);
});

test("Stopping the first prompt can restore it before a new session creates a log", async () => {
  const f = await fixture(), v = f.view;
  f.id = "fresh";
  f.override = { turn: 0 };
  await f.step();
  assert.equal(v.log, null);
  f.submit("first"); await f.finish();
  f.status = "working"; await f.step();
  f.interruptOutcome = "stopped";
  f.key("escape"); await f.finish();
  f.status = "idle"; f.override.turn = 1;
  await f.step();
  assert.equal(v.text(), "first");
  assert.equal(v.awaitingReceipt(), false);
});

test("Esc before an SSH paste returns the draft immediately, even with a pending session read", async () => {
  const f = await remoteFixture(), v = f.view;
  let release;
  f.preflight = new Promise(r => { release = r; });
  v.setText("未送 [Image 1]", f.cx, ["C:/demo.png"]);
  v.submit(f.cx); await turn();
  f.key("escape"); f.key("escape");
  assert.equal(v.text(), "未送 [Image 1]");
  v.setText("changed", f.cx, []);
  release(); await f.finish();
  assert.equal(v.text(), "changed");
  assert.deepEqual(f.writes, []);
});

test("An early Esc expires at a different prompt, a new turn, or an intervening approval", async () => {
  for (const change of ["another user", "turn", "approval", "hidden", "session"]) {
    const f = await remoteFixture(), v = f.view;
    f.override = { turn: 5 };
    f.submit("mine"); await f.finish();
    f.key("escape"); await f.finish();
    if (change === "another user") f.remoteLog.one.push(user("other", "another prompt"));
    if (change === "turn") f.override.turn = 6;
    if (change === "approval") { f.status = "blocked"; f.screen = approvalScreen("ls"); await f.step(); f.screen = prompt(); }
    if (change === "hidden") { v.stop(); v.paused = false; }
    if (change === "session") f.id = "two";
    f.status = "working"; v.dirty = true;
    await f.step(); await f.finish();
    assert.deepEqual(f.writes, [["send", "loop/t1", "mine"]], change);
    assert.equal(v.text(), "");
  }
});

test("A delayed SSH lookup cannot interrupt after the cancellation expired", async () => {
  const f = await remoteFixture(), v = f.view;
  f.submit("mine"); await f.finish();
  f.status = "working"; await f.step();
  let release;
  f.preflight = new Promise(r => { release = r; });
  f.key("escape"); await turn();
  v.stopRequest.at -= 12000;
  release(); await f.finish();
  assert.deepEqual(f.writes, [["send", "loop/t1", "mine"]]);
});

test("An unsuccessful interrupt leaves the message sent and allows another deliberate Esc", async () => {
  const f = await fixture(), v = f.view;
  f.submit("mine"); await f.finish();
  f.status = "working"; await f.step();
  f.interruptOutcome = "still_working";
  f.key("escape"); await f.finish(); await f.step(); await f.finish();
  assert.equal(v.text(), "");
  assert.match(v.note, /stop/i);
  assert.equal(f.writes.length, 2);
  f.interruptOutcome = "stopped";
  f.key("escape"); await f.finish();
  assert.equal(f.writes.length, 3);
  f.status = "idle"; await f.step();
  assert.equal(v.text(), "mine");
});

test("A finished reply cannot be restored as if it were cancelled", async () => {
  const f = await fixture(), v = f.view;
  f.submit("mine"); await f.finish();
  f.log.one.push(user("r", "mine")); f.status = "working"; await f.step();
  f.key("escape"); await f.finish();
  f.log.one.push({ type: "assistant", uuid: "a", message: { content: [{ type: "text", text: "finished" }] } },
    user("i", "[Request interrupted by user]"));
  f.status = "idle"; await f.step(); await f.finish();
  assert.equal(v.text(), "");
});

test("Esc before final dispatch restores text, Esc while working interrupts exactly once", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.preflight = new Promise((r) => { resume = r; });
  f.submit("unsent"); await turn();
  assert.equal(f.key("escape"), true);
  resume(); await f.finish();
  assert.deepEqual(f.writes, []); assert.equal(v.text(), "unsent");
  f.status = "working"; await f.step();
  f.key("escape"); f.key("escape"); await f.finish();
  assert.deepEqual(f.writes, [["interrupt", "--json", "--timeout", "2", "t1"]]);
});

test("An in-flight send cannot act on or overwrite a newly bound session", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.preflight = new Promise((r) => { resume = r; });
  f.submit("unsent"); await turn();
  f.preflight = null; f.id = "two"; await f.step();
  v.setText("other draft", f.cx);
  resume(); await f.finish();
  assert.deepEqual(f.writes, []); assert.equal(v.text(), "other draft");
  f.id = "one"; await f.step();
  assert.equal(v.text(), "unsent");
});

// GPUI resolves bindings from the last render. A native caret move runs no
// change handler and no parent key-down. Key-up still reaches the wrapper.
function promptKeys({ view: v, cx }) {
  let dirty = true, flags, release, mouseUp;
  const actions = new Map();
  v.reading = { line: 24 };
  v.promptHeight = 29;
  const box = {
    key_context(ctx) { flags = ctx.split(" "); return this; },
    on_action(name, fn) { actions.set(name, fn); return this; },
    on_key_down() { return this; },
    on_key_up(fn) { release = fn; return this; },
    on_window_mouse_up(button, fn) { mouseUp = fn; return this; },
  };
  cx.notify = () => { dirty = true; };
  function render() { dirty = false; v.composerKeys(box); }
  function caret(start, end = start) { v.input.set_selected_range({ start, end }); }
  function bindingFor(key) {
    if (dirty) render();
    return bindings().find(b => b.keystroke === key && flags.some(flag => b.context === flag + " > Input"));
  }
  render();
  return {
    bindingFor,
    release(k) { release({ keystroke: k }, cx); },
    click(pos) { caret(pos); mouseUp?.({}, cx); },
    press(k, target, extra = {}) {
      const binding = !extra.native && bindingFor(k);
      if (binding) actions.get(binding.action)({}, cx);
      else if (["enter", "ctrl-enter", "shift-enter"].includes(k)) {
        // GPUI edits a multiline input before delivering its native submit event.
        const { start, end } = v.input.selected_range(), text = v.input.value();
        v.input.set_value(text.slice(0, start) + "\n" + text.slice(end));
        caret(start + 1);
        v.input.fire("change", {}, cx);
        v.input.fire("submit", { shift: k === "shift-enter", secondary: k === "ctrl-enter" }, cx);
      } else if (target != null) caret(target);
      if (extra.redraw || (dirty && !extra.held)) render();
      if (!extra.held) release?.({ keystroke: k, ...extra }, cx);
      return [v.histAt, v.input.selected_range().start];
    },
  };
}

test("Submit from mid-line preserves the entire draft locally and over SSH", async () => {
  for (const create of [fixture, remoteFixture]) {
    for (const [text, start, end] of [["ab", 1, 1], ["回頭補字再送出", 2, 4], ["一行\n\n再來 💡 ok", 9, 9]]) {
      const f = await create(), v = f.view;
      v.setText(text, f.cx);
      v.input.set_selected_range({ start, end });
      promptKeys(f).press("enter");
      await f.finish();
      assert.deepEqual(f.writes, [["send", v.addr, text]]);
    }
  }
});

test("Shift+Enter edits the text once, then Enter queues it and Ctrl+Enter steers it intact", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setText("上下", f.cx);
  v.input.set_selected_range({ start: 1, end: 1 });
  const keys = promptKeys(f);
  keys.press("shift-enter");
  assert.equal(v.input.value(), "上\n下");
  assert.deepEqual(v.queue(), []);
  keys.press("enter");
  assert.deepEqual(v.queue(), [{ text: "上\n下", images: [] }]);
  v.setText("send now", f.cx);
  v.input.set_selected_range({ start: 2, end: 6 });
  keys.press("ctrl-enter");
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "send now"]]);
});

test("A line joined after Shift+Enter stays joined even on the native submit path", async () => {
  for (const create of [fixture, remoteFixture]) {
    for (const join of ["backspace", "delete"]) {
      const f = await create(), v = f.view;
      v.setText("這一行很短", f.cx);
      v.input.set_selected_range({ start: 3, end: 3 });
      const keys = promptKeys(f);
      keys.press("shift-enter");
      assert.equal(v.input.value(), "這一行\n很短");
      if (join === "delete") keys.click(3);
      v.input.set_value("這一行很短");
      v.input.set_selected_range({ start: 3, end: 3 });
      v.input.fire("change", {}, f.cx);
      keys.press("enter", null, { native: true });
      await f.finish();
      assert.deepEqual(f.writes, [["send", v.addr, "這一行很短"]]);
    }
  }
});

test("Native submit preserves selected chips, earlier blank lines and literal line breaks", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setText("a\n\n[Image 1]b", f.cx, ["C:/demo.png"]);
  v.input.set_selected_range({ start: 3, end: v.input.value().length });
  promptKeys(f).press("enter", null, { native: true });
  assert.deepEqual(v.queue(), [{ text: "a\n\n[Image 1]b", images: ["C:/demo.png"] }]);
  v.setText("前\n後", f.cx);
  v.input.set_selected_range({ start: 2, end: 2 });
  v.input.fire("submit", { secondary: true }, f.cx);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "前\n後"]]);
});

test("Enter leaves selected text and image chips intact if sending is unavailable", async () => {
  const f = await fixture(), v = f.view;
  v.setText("a[Image 1]b", f.cx, ["C:/demo.png"]);
  v.input.set_selected_range({ start: 0, end: v.input.value().length });
  const before = v.snapshot();
  v.uploading = true;
  promptKeys(f).press("enter");
  assert.deepEqual(v.snapshot(), before);
  assert.deepEqual(f.writes, []);
});

test("Prompt submit bindings leave single-line fields and Shift+Enter to the editor", async () => {
  const f = await fixture(), v = f.view;
  assert.equal(promptKeys(f).bindingFor("shift-enter"), undefined);
  for (const state of [{ slash: true }, { search: {} }, { menu: { kind: "reading", fontKey: "latin" } }]) {
    Object.assign(v, { slash: false, search: null, menu: null }, state);
    const keys = promptKeys(f);
    for (const key of ["enter", "ctrl-enter"]) assert.equal(keys.bindingFor(key), undefined);
  }
});

test("Consecutive Up browses long entries without depending on a previous textarea height", async () => {
  const f = await fixture(), v = f.view;
  const long = "中文混合 English. ".repeat(18) + "\n下一行";
  v.tl.history = ["older", long];
  const keys = promptKeys(f);
  keys.press("up");
  assert.equal(v.text(), long);
  v.promptHeight = 192;
  keys.press("up", 7);
  assert.equal(v.text(), "older");
  keys.press("down");
  assert.equal(v.text(), long);
  keys.click(9);
  keys.press("up", 3);
  assert.equal(v.input.selected_range().start, 3);
  assert.equal(v.text(), long);
});

test("Browsing extends to older pages without skipping duplicates or including live arrivals", async () => {
  const f = await fixture(), v = f.view;
  v.log.start = 50; v.log.prepended = 0;
  v.log.older = async () => {
    v.log.records.unshift(user("old", "earliest"), user("older", "first message"));
    v.log.records.push(user("later", "new while browsing"));
    v.log.prepended += 2; v.log.start = 0;
  };
  v.setText("draft", f.cx);
  const keys = promptKeys(f);
  keys.press("up");
  assert.equal(v.text(), "first message");
  v.loadOlder(f.cx); await f.finish();
  keys.press("up");
  assert.equal(v.histAt, 1);
  assert.equal(v.text(), "first message");
  keys.press("up");
  assert.equal(v.text(), "earliest");
  for (let n = 0; n < 3; n++) keys.press("down");
  assert.equal(v.text(), "draft");
  keys.press("up");
  assert.equal(v.text(), "new while browsing");
});

test("An empty history read cannot hide later prompts", async () => {
  const f = await fixture(), v = f.view;
  f.log.one = [];
  v.dirty = true; await f.step();
  v.log.start = 1;
  v.log.older = async () => { v.log.start = 0; };
  const keys = promptKeys(f);
  keys.press("up"); await f.finish();
  f.log.one.push(user("later", "first real prompt"));
  v.dirty = true; await f.step();
  keys.press("up");
  assert.equal(v.text(), "first real prompt");
});

test("Up can load an earlier SSH prompt through a page without prompts and ignores a late page after editing", async () => {
  for (const edit of [false, true]) {
    const f = await remoteFixture(), v = f.view;
    v.log.start = 80; v.log.prepended = 0;
    let calls = 0, resume;
    const paused = new Promise(r => { resume = r; });
    v.log.older = async () => {
      calls++;
      await paused;
      v.log.start -= 40;
      v.log.records.unshift(calls === 1 ? { type: "system", subtype: "turn_duration" } : user("older", "earlier"));
      v.log.prepended++;
    };
    const keys = promptKeys(f);
    keys.press("up");
    assert.equal(v.text(), "remote message");
    keys.press("up"); keys.press("up");
    if (edit) { v.input.set_value("changed"); v.typed(f.cx); }
    resume(); await f.finish();
    assert.equal(calls, edit ? 1 : 2);
    assert.equal(v.text(), edit ? "changed" : "earlier");
    assert.deepEqual(f.writes, []);
  }
});

test("Prompt arrows reverse direction and reach history after native moves without a text change", async () => {
  const f = await fixture(), v = f.view;
  v.tl.history = ["abc\ndef\nghi"];
  v.setText("aa\nbb", f.cx);
  const keys = promptKeys(f);
  assert.deepEqual(keys.press("up", 2), [-1, 2]);
  assert.deepEqual(keys.press("up", 2), [0, 3]);
  assert.deepEqual(keys.press("down", 7), [0, 7]);
  assert.deepEqual(keys.press("up", 3), [0, 3]);
  assert.deepEqual(keys.press("down", 7), [0, 7]);
  assert.deepEqual(keys.press("down", 11), [0, 11]);
  assert.deepEqual(keys.press("down", 11), [-1, 2]);
  assert.equal(v.input.value(), "aa\nbb");
  assert.deepEqual(keys.press("down", 5), [-1, 5]);
  assert.deepEqual(keys.press("up", 2), [-1, 2]);
});

test("Wrapped prompt lines belong to the editor even across repaints and pointer moves", async () => {
  const f = await fixture(), v = f.view;
  const line = "AaBbCc ".repeat(12);
  v.tl.history = [line];
  v.setText(line, f.cx);
  const keys = promptKeys(f);
  assert.deepEqual(keys.press("up", 49), [-1, 49]);
  assert.deepEqual(keys.press("up", 14, { redraw: true }), [-1, 14]);
  assert.deepEqual(keys.press("up", 14), [0, 84]);
  v.promptHeight = 72;
  assert.deepEqual(keys.press("up", 49), [0, 49]);
  assert.deepEqual(keys.press("up", 14), [0, 14]);
  assert.deepEqual(keys.press("up", 14), [0, 14], "the oldest prompt stays on its first row");
  keys.click(14);
  assert.deepEqual(keys.press("down", 49), [0, 49]);
  assert.deepEqual(keys.press("down", 84), [0, 84]);
  assert.deepEqual(keys.press("down", 84), [-1, 14]);
  keys.click(6);
  assert.deepEqual(keys.press("up", 6), [0, 84]);
});

test("Prompt history reverses while the first arrow is still held", async () => {
  const f = await fixture(), v = f.view;
  v.tl.history = ["old", "new"];
  v.setText("", f.cx);
  const keys = promptKeys(f);
  keys.press("up");
  keys.press("up", null, { held: true });
  keys.press("down", null, { held: true });
  assert.equal(v.text(), "new");
  keys.release("up");
  keys.release("down");
  assert.equal(v.text(), "new");
});

test("Prompt history advances once per arrow and yields to selection, IME and menus", async () => {
  const f = await fixture(), v = f.view;
  v.tl.history = ["old", "one\ntwo", "latest"];
  v.setText("", f.cx);
  const keys = promptKeys(f);
  assert.deepEqual(keys.press("up", 0, { held: true }), [0, 6]);
  assert.deepEqual(keys.press("up", 6, { held: true }), [1, 3]);
  assert.deepEqual(keys.press("up", 3), [2, 3]);
  assert.deepEqual(keys.press("down", 3, { held: true }), [1, 7]);
  assert.deepEqual(keys.press("down", 7, { held: true }), [0, 6]);
  assert.deepEqual(keys.press("down", 6), [-1, 0]);
  v.setText("草稿", f.cx);
  v.input.set_selected_range({ start: 0, end: 2 });
  assert.deepEqual(keys.press("up", 0), [-1, 0]);
  assert.deepEqual(keys.press("up", 0, { isComposing: true }), [-1, 0]);
  assert.deepEqual(keys.press("up", 0, { keyCode: 229 }), [-1, 0]);
  assert.deepEqual(keys.press("shift-up", 0), [-1, 0]);
  v.setText("/co", f.cx);
  keys.press("up");
  assert.equal(v.histAt, -1);
  assert.equal(v.text(), "/co");
});

test("History navigation respects multiline selections, menu ownership and IME", async () => {
  const f = await fixture(), v = f.view;
  const draft = content.messageToContent("草稿🌱 [Image 1]\n第二行\n", ["C:/photo.png"]);
  v.input.set_value(draft); v.images = ["C:/photo.png"];
  v.input.set_selected_range({ start: 0, end: 1 });
  assert.equal(f.key("up"), false);
  v.input.set_selected_range({ start: draft.text.length, end: draft.text.length });
  assert.equal(f.key("up"), false);
  v.input.set_selected_range({ start: 2, end: 2 });
  assert.equal(f.key("up", { isComposing: true }), false);
  assert.equal(f.key("up", { keyCode: 229 }), false);
  v.tl.history = ["old", "/compact"];
  assert.equal(f.key("up"), true);
  assert.equal(v.text(), "/compact"); assert.equal(v.menu, null);
  v.tl.history.push("arrived later");
  f.key("up"); assert.equal(v.text(), "old");
  f.key("down"); assert.equal(v.text(), "/compact");
  f.key("down");
  assert.deepEqual(v.input.content(), draft);
  assert.deepEqual(v.input.selected_range(), { start: 2, end: 2 });
  assert.deepEqual(v.images, ["C:/photo.png"]);
  v.setText("/co", f.cx, []);
  assert.equal(v.menu.kind, "slash");
  f.key("up"); assert.equal(v.text(), "/co");
  v.setText("@file", f.cx); assert.equal(v.menu.kind, "at");
  f.key("up"); assert.equal(v.text(), "@file");
  v.setText("draft", f.cx); f.key("up");
  v.input.set_value("edited"); v.typed(f.cx);
  assert.equal(f.key("down"), false); assert.equal(v.text(), "edited");
  assert.deepEqual(f.writes, []);
});

test("A short terminal list needs a specific PID from hc get, never a cwd match", async () => {
  const f = await fixture(), v = f.view;
  delete f.term.foreground;
  assert.equal(v.sourceReady(), false);
  await f.step(); assert.equal(v.sourceReady(), false);
  f.override = { foreground: { name: "claude.exe", pid: 19 } };
  await f.step(); assert.equal(v.sourceReady(), true);
  f.override = { foreground: { name: "cmd.exe", pid: 19 } };
  await f.step(); assert.equal(v.sourceReady(), false);
});

test("A permission appearing during interrupt preflight cannot receive a stop key", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  let reads = 0;
  f.beforeGet = () => { if (++reads === 2) f.status = "blocked"; };
  v.stopTurn(f.cx); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.equal(v.interrupting, false);
});

test("Hiding while preflight is pending leaves the draft here and does not dispatch", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.preflight = new Promise((r) => { resume = r; });
  f.submit("later"); await turn();
  v.stop(); resume(); await f.finish();
  assert.deepEqual(f.writes, []);
  v.paused = false; await f.step();
  assert.equal(v.text(), "later");
  assert.deepEqual(f.writes, []);
});

test("A requested compact waits for a receipt without ever running autonomously", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  f.submit("/compact"); await f.finish();
  assert.deepEqual(f.writes, []);
  f.status = "idle"; await f.step(); await f.finish();
  f.status = "working"; await f.step();
  assert.equal(v.pending_sends[0].state, "running");
  f.log.one.push(user("cmd", "<command-name>/compact</command-name>"), { type: "system", subtype: "compact_boundary" });
  f.status = "idle"; await f.step();
  assert.equal(v.pending_sends.length, 0);
  assert.deepEqual(f.writes, [["send", "t1", "/compact"]]);
});

test("An old log read completing after a switch cannot replace the new rows", async () => {
  const f = await fixture(), v = f.view;
  let finish;
  v.log.more = () => new Promise((resolve) => { finish = resolve; });
  const pending = v.readLog(f.cx);
  f.id = "two"; await f.step();
  finish(true); await pending;
  assert.deepEqual(v.tl.history, ["second message"]);
  assert.equal(v.loading, false);
});

test("Cancel or Esc restores the original queued text, images and the exact preceding draft", async () => {
  const f = await fixture(), v = f.view;
  const original = { text: "old [Image 1]", images: ["C:/old.png"] };
  const queue = [{ text: "first", images: [] }, original, { text: "last", images: [] }];
  v.setQueue(queue);
  v.setText("unsent [Image 1]\n我的草稿\n", f.cx, ["C:/mine.png"]);
  v.input.set_selected_range({ start: 2, end: 4 });
  const draft = v.snapshot();
  for (const clear of [true, false]) {
    v.editQueued(1, f.cx);
    assert.deepEqual(v.editing.original, original);
    assert.deepEqual(v.images, original.images);
    v.setText(clear ? "" : "changed", f.cx, []);
    v.editQueued(0, f.cx); v.steerQueued(0, f.cx); v.removeQueued(0, f.cx);
    assert.equal(v.text(), clear ? "" : "changed");
    if (clear) {
      v.submit(f.cx); assert.ok(v.editing);
      assert.ok(v.wantedKeys().has("escape"));
      assert.equal(f.key("escape"), true);
    } else v.cancelEdit(f.cx);
    assert.deepEqual(v.queue(), queue);
    assert.deepEqual(v.snapshot(), draft);
    assert.deepEqual(v.images, ["C:/mine.png"]);
  }
  await f.finish(); assert.deepEqual(f.writes, []);
});

test("Saving an edit during a question only changes that queued entry, never answers the question", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["first", "change", "last"]);
  v.setText("/compact", f.cx);
  const draft = v.snapshot();
  for (const pictures of [[], ["C:/note.png"]]) {
    v.editQueued(1, f.cx);
    const text = pictures.length ? "edited [Image 1]" : "edited";
    v.setText(text, f.cx, pictures);
    v.status = "blocked"; v.askPending = true; v.dialog = { sig: "pending" };
    v.askSubmit = () => assert.fail("editing cannot answer a question");
    v.submit(f.cx, { steer: true });
    assert.deepEqual(v.queue(), [{ text: "first", images: [] }, { text, images: pictures }, { text: "last", images: [] }]);
    assert.deepEqual(v.snapshot(), draft);
  }
  v.editQueued(1, f.cx);
  v.setText("/co", f.cx, []);
  v.submit(f.cx);
  assert.equal(v.queue()[1].text, "/co", "Save cannot silently expand a partial slash command");
  assert.deepEqual(v.snapshot(), draft);
  await f.finish(); assert.deepEqual(f.writes, []);
});

test("An unfinished queue edit and its original draft survive a session switch", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["original"]);
  v.setText("private", f.cx); v.editQueued(0, f.cx);
  v.setText("work in progress", f.cx);
  f.id = "two"; await f.step();
  assert.equal(v.editing, null); assert.equal(v.text(), ""); assert.deepEqual(v.queue(), []);
  f.id = "one"; await f.step();
  assert.equal(v.text(), "work in progress"); assert.equal(v.editing.original.text, "original");
  v.cancelEdit(f.cx); assert.equal(v.text(), "private");
  assert.deepEqual(v.queue(), [{ text: "original", images: [] }]);
  assert.deepEqual(f.writes, []);
});

test("Enter queues and Ctrl+Enter steers during work, commands always wait", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  f.submit("ordinary");
  const steer = (text) => { v.setText(text, f.cx); v.submit(f.cx, { steer: true }); };
  steer("priority"); await f.finish();
  steer("/compact"); steer("!echo wait"); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "priority"]]);
  assert.deepEqual(v.queue().map(m => m.text), ["ordinary", "/compact", "!echo wait"]);
  assert.equal(v.pending_sends[0].steer, true);
  assert.equal(v.canSteer({ text: "/compact" }), false);
  assert.equal(v.canSteer({ text: "> /compact" }), true);
});

test("Any queued message can steer once without disturbing order, pictures or the draft", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setQueue(["head", "/compact", { text: "look [Image 1]", images: ["C:/pic.png"] }, "tail"]);
  v.setText("unrelated draft", f.cx);
  const q = v.queue();
  v.steerQueued(1, f.cx, q[1]);
  v.steerQueued(2, f.cx, q[2]); v.steerQueued(2, f.cx, q[2]);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "C:/pic.png\nlook [Image 1]"]]);
  assert.equal(v.text(), "unrelated draft");
  assert.deepEqual(v.queue().map(m => m.text), ["head", "/compact", "tail"]);
  assert.equal(v.pending_sends.length, 1);
});

test("A stale row cannot edit, remove or send an identically worded replacement", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setQueue(["same", "same", "last"]);
  const q = v.queue();
  v.removeQueued(0, f.cx, q[0]);
  const left = v.queue();
  v.steerQueued(0, f.cx, q[0]); v.editQueued(0, f.cx, q[0]); v.removeQueued(0, f.cx, q[0]);
  await f.finish();
  assert.deepEqual(v.queue(), left); assert.equal(v.editing, null); assert.deepEqual(f.writes, []);
  f.id = "two"; await f.step();
  v.setQueue(["same"]);
  v.removeQueued(0, f.cx, left[0]);
  assert.equal(v.queue().length, 1);
});

test("Steer never acts on an idle, paused, blocked, editing or interrupting session", async () => {
  for (const change of [
    { paused: true }, { status: "idle" }, { status: "blocked" }, { dialog: { sig: "question" } },
    { editing: {} }, { interrupting: true }, { sending: true }, { loading: true }, { takingBack: true },
  ]) {
    const f = await fixture(), v = f.view;
    f.status = "working"; await f.step(); v.setQueue(["first", "second"]);
    const q = v.queue();
    Object.assign(v, change);
    assert.equal(v.canSteer(q[1]), false);
    v.steerQueued(1, f.cx, q[1]); await f.finish();
    assert.deepEqual(v.queue(), q); assert.deepEqual(f.writes, []);
  }
});

test("A cancel, hidden view or failed send leaves the selected row in place", async () => {
  for (const action of ["esc", "hide", "fail", "switch", "reorder"]) {
    const f = await fixture(), v = f.view;
    f.status = "working"; await f.step(); v.setQueue(["first", "second", "last"]);
    v.setText("original draft", f.cx);
    const q = v.queue();
    let resume;
    f.preflight = new Promise(r => { resume = r; });
    v.steerQueued(1, f.cx, q[1]); await turn();
    if (action === "esc") v.stopTurn(f.cx);
    if (action === "hide") v.stop();
    if (action === "fail") f.failSend = true;
    if (action === "switch") { f.preflight = null; f.id = "two"; await f.step(); }
    if (action === "reorder") v.setQueue([q[1], q[0], q[2]]);
    resume(); await f.finish();
    if (action === "switch" || action === "hide") { f.id = "one"; v.paused = false; await f.step(); }
    assert.deepEqual(v.queue(), action === "reorder" ? [q[1], q[0], q[2]] : q, action);
    assert.equal(v.text(), "original draft", action);
    assert.equal(v.pending_sends.length, 0, action);
    assert.equal(f.writes.length, action === "fail" ? 1 : 0, action);
  }
});

test("A changed terminal status between confirmation and dispatch preserves order", async () => {
  for (const after of ["blocked", "idle"]) {
    const f = await fixture(), v = f.view;
    f.status = "working"; await f.step();
    v.setQueue(["first", "second", "third"]);
    let reads = 0;
    f.beforeGet = () => { if (++reads === 2) f.status = after; };
    const q = v.queue();
    v.steerQueued(1, f.cx, q[1]); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.deepEqual(v.queue(), q);
    f.status = "idle"; await f.step(); await f.finish();
    assert.deepEqual(f.writes, [["send", "t1", "first"]]);
  }
});

test("A slash command cannot slip through a last-moment change to busy", async () => {
  const f = await fixture(), v = f.view;
  let reads = 0;
  f.beforeGet = () => { if (++reads === 2) f.status = "working"; };
  f.submit("/compact"); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(v.queue(), [{ text: "/compact", images: [] }]);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/compact"]]);
});

test("Native submit events use Enter for queue and secondary Enter for immediate steering", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setText("one", f.cx); v.input.fire("submit", {}, f.cx);
  v.setText("two", f.cx); v.input.fire("submit", { secondary: true }, f.cx);
  await f.finish();
  assert.deepEqual(v.queue(), [{ text: "one", images: [] }]);
  assert.deepEqual(f.writes, [["send", "t1", "two"]]);
});

test("A turn ending while the last session check waits cannot promote a stale steer", async () => {
  for (const queued of [false, true]) {
    const f = await fixture(), v = f.view;
    f.status = "working"; await f.step();
    v.setQueue(queued ? ["head", "priority", "end"] : ["head"]);
    let resume;
    f.preflight = new Promise(r => { resume = r; });
    if (queued) v.steerQueued(1, f.cx, v.queue()[1]);
    else { v.setText("priority", f.cx); v.submit(f.cx, { steer: true }); }
    await turn(); f.status = "idle"; resume(); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.deepEqual(v.queue().map(m => m.text), queued ? ["head", "priority", "end"] : ["head", "priority"]);
  }
});

test("A failed paste after switching sessions recovers only the source queue", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setQueue(["head", "priority", "tail"]);
  v.setText("private", f.cx);
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  const q = v.queue();
  v.steerQueued(1, f.cx, q[1]); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "priority"]]);
  f.id = "two"; await f.step();
  v.setQueue(["new"]); v.setText("other draft", f.cx);
  resume(); await f.finish();
  assert.deepEqual(v.queue(), [{ text: "new", images: [] }]); assert.equal(v.text(), "other draft");
  f.id = "one"; await f.step();
  assert.deepEqual(v.queue(), q); assert.equal(v.text(), "private");
});

for (const receipt of [true, false]) test("A queued steer failing off-screen " +
    (receipt ? "honors the original session's receipt" : "stays available for manual recovery"), async () => {
  const f = await fixture(), v = f.view;
  f.log.one.push(user("earlier", "priority"));
  f.status = "working"; v.dirty = true; await f.step();
  v.setText("source draft", f.cx);
  v.setQueue(["priority"]);
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  v.steerQueued(0, f.cx, v.queue()[0]); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "priority"]]);

  f.id = "two"; await f.step();
  v.setText("other draft", f.cx);
  f.log.two.push(user("other", "priority")); v.dirty = true;
  if (receipt) f.log.one.push(user("receipt", "priority"));
  resume(); await f.finish();
  await f.step(); await f.finish();
  assert.equal(v.tl.history.at(-1), "priority");
  assert.equal(v.text(), "other draft");
  assert.deepEqual(v.queue(), []);

  f.id = "one"; f.status = "idle"; f.failSend = false;
  for (let i = 0; i < 2; i++) { await f.step(); await f.finish(); }
  assert.deepEqual(f.writes, [["send", "t1", "priority"]], "returning must not retry the paste");
  assert.equal(v.text(), "source draft");
  assert.deepEqual(v.queue(), receipt ? [] : [{ text: "priority", images: [] }]);
  if (!receipt) {
    assert.equal(v.queueFailed(v.queue()[0]), true);
    v.editQueued(0, f.cx, v.queue()[0]);
    assert.equal(v.text(), "priority");
    v.cancelEdit(f.cx);
    assert.equal(v.text(), "source draft");
  }
});

test("A failed auto-send preserves order and waits for an edit before retrying", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["failed", "next"]); f.failSend = true;
  await f.step(); await f.finish();
  f.failSend = false; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "failed"]]);
  assert.deepEqual(v.queue().map(m => m.text), ["failed", "next"]);
  v.editQueued(0, f.cx, v.queue()[0]); v.cancelEdit(f.cx);
  f.id = "two"; await f.step();
  f.id = "one"; await f.step(); await f.finish();
  assert.equal(f.writes.length, 1, "Cancel and switching sessions do not authorize another paste");
  v.editQueued(0, f.cx, v.queue()[0]); v.setText("fixed", f.cx); v.submit(f.cx);
  await f.step(); await f.finish();
  assert.deepEqual(f.writes.at(-1), ["send", "t1", "fixed"]);
  assert.deepEqual(v.queue().map(m => m.text), ["next"]);
  assert.equal(v.note, null);
});

test("Stopping after a steer blocks a second steer until the terminal settles", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setQueue(["head", "priority", "tail"]);
  v.steerQueued(1, f.cx, v.queue()[1]); await f.finish();
  v.stopTurn(f.cx);
  v.steerQueued(0, f.cx, v.queue()[0]); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "priority"], ["interrupt", "--json", "--timeout", "2", "t1"]]);
  f.status = "blocked"; await f.step(); await f.finish();
  assert.deepEqual(v.queue().map(m => m.text), ["head", "tail"]);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes.at(-1), ["send", "t1", "head"]);
  assert.deepEqual(v.queue().map(m => m.text), ["tail"]);
});

for (const steer of [false, true]) test("A failed " + (steer ? "steer" : "send") + " after dispatch stays in the original session for manual recovery", async () => {
  const f = await fixture(), v = f.view;
  if (steer) { f.status = "working"; await f.step(); }
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  v.setText("unsent", f.cx); v.submit(f.cx, { steer }); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "unsent"]]);
  v.setText("source draft", f.cx);
  f.id = "two"; await f.step();
  v.setText("other draft", f.cx);
  resume(); await f.finish();
  assert.equal(v.text(), "other draft");
  assert.deepEqual(v.queue(), []);
  f.id = "one"; f.status = "idle"; f.failSend = false;
  await f.step(); await f.finish();
  assert.equal(v.text(), "source draft");
  assert.deepEqual(v.queue(), [{ text: "unsent", images: [] }]);
  assert.equal(v.queueFailed(v.queue()[0]), true);
  assert.equal(f.writes.length, 1, "opening the original session cannot resubmit the failed message");
});

test("A stale idle screen cannot advance the queue or give a late receipt to the next row", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["head", "next"]);
  for (let i = 0; i < 3; i++) { await f.step(); await f.finish(); }
  assert.deepEqual(f.writes, [["send", "t1", "head"]]);
  assert.deepEqual(v.queue().map(m => m.text), ["next"]);
  f.log.one.push(user("head-id", "head"));
  f.status = "working"; await f.step(); await f.finish();
  assert.equal(v.lastSent?.key, "u:head-id");
  assert.equal(v.lastSent.text, "head");
  assert.equal(f.writes.length, 1);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
});

for (const inFlight of [true, false]) test("A round trip between sessions keeps the queue head " + (inFlight ? "in flight" : "awaiting its receipt"), async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["head", "next"]);
  let resume;
  if (inFlight) f.paste = new Promise(r => { resume = r; });
  await f.step(); await turn();
  if (!inFlight) await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"]]);
  f.id = "two"; await f.step();
  assert.deepEqual(v.queue(), []);
  f.id = "one"; await f.step(); await turn();
  resume?.(); await f.finish();
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"]]);
  assert.deepEqual(v.queue().map(m => m.text), ["next"]);
  f.log.one.push(user("h", "head"));
  f.status = "working"; await f.step(); await f.finish();
  assert.equal(f.writes.length, 1);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
});

test("two open Consoles share the in-flight head and the remaining view can finish delivery", async () => {
  const store = new Map(), a = await fixture(store), b = await fixture(store);
  a.view.setQueue(["head", "next"]);
  let resume;
  a.paste = new Promise(resolve => { resume = resolve; });
  await a.step(); await turn();
  assert.deepEqual(a.writes, [["send", "t1", "head"]]);
  assert.equal(b.view.awaitingReceipt(), true);
  assert.equal(b.view.queueIdle(), false);
  await b.step(); await b.finish();
  assert.deepEqual(b.writes, []);
  resume(); await a.finish(); a.view.stop();
  b.log.one.push(user("head", "head"));
  b.status = "working"; await b.step(); await b.finish();
  assert.deepEqual(b.writes, []);
  b.status = "idle"; await b.step(); await b.finish();
  assert.deepEqual(b.writes, [["send", "t1", "next"]]);
  assert.deepEqual(b.view.queue(), []);
});

test("a shared hold arriving during preflight stops automatic delivery but leaves explicit Steer available", async () => {
  const store = new Map(), a = await fixture(store), b = await fixture(store);
  b.view.setQueue(["next"]);
  let resume;
  const delayed = new Promise(resolve => { resume = resolve; });
  b.beforeGet = () => { b.preflight = delayed; };
  b.lookups.length = 0;
  await b.step(); await turn();
  assert.equal(b.lookups.length, 2, "initial poll and final dispatch check");
  a.status = "working"; await a.step();
  a.view.setText("priority", a.cx); a.view.submit(a.cx, { steer: true }); await a.finish();
  assert.deepEqual(a.writes, [["send", "t1", "priority"]]);
  resume(); await b.finish();
  assert.deepEqual(b.writes, [], "a still-matching queue row is held by another view");
  assert.equal(b.view.queueFailed(b.view.queue()[0]), false);
  b.status = "working"; await b.step();
  b.view.steerQueued(0, b.cx, b.view.queue()[0]); await b.finish();
  assert.deepEqual(b.writes, [["send", "t1", "next"]]);
  const c = await fixture(store);
  assert.equal(c.view.pending_sends.length, 2, "a steer must preserve the other in-flight marker");
  assert.equal(new Set(c.view.pending_sends.map(p => p.hold)).size, 2);
});

test("two explicit steers from independent Console counters keep separate delivery markers", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const store = new Map(), a = await fixture(store), b = await fixture(store);
  a.status = b.status = "working";
  await a.step(); await b.step();
  for (const [f, text] of [[a, "alpha"], [b, "beta"]]) {
    f.view.setText(text, f.cx);
    f.view.submit(f.cx, { steer: true });
    await f.finish();
    assert.deepEqual(f.writes, [["send", "t1", text]]);
  }
  const first = a.view.pending_sends[0], second = b.view.pending_sends[0];
  assert.notEqual(first.hold, second.hold);
  await a.step(); await a.finish();
  assert.equal(a.view.pending_sends.length, 2);
  b.status = "idle"; await b.step(); await b.finish();
  b.view.dismissPending(second, b.cx);
  await a.step(); await a.finish();
  assert.deepEqual(a.view.pending_sends.map(p => p.hold), [first.hold]);
});

test("dismissing a shared pending message releases the other open Console exactly once", async () => {
  const store = new Map(), a = await fixture(store), b = await fixture(store);
  a.submit("first"); await a.finish();
  b.submit("next"); await b.finish();
  assert.deepEqual(b.writes, []);
  await b.step(); await b.finish();
  const pending = b.view.pending_sends[0];
  assert.equal(pending.state, "unconfirmed");
  b.view.dismissPending(pending, b.cx);
  await a.step(); await a.finish();
  assert.deepEqual(a.writes, [["send", "t1", "first"], ["send", "t1", "next"]]);
  await b.step(); await b.finish();
  assert.deepEqual(b.writes, []);
  assert.equal(a.view.pending_sends.length, 1);
  assert.equal(b.view.pending_sends.length, 1);
  assert.equal(a.view.pending_sends[0].hold, b.view.pending_sends[0].hold);
});

for (const inFlight of [true, false]) test("A new Console instance waits for the shared queue head " +
    (inFlight ? "during a paste" : "after a paste"), async () => {
  const store = new Map(), first = await fixture(store);
  first.view.setQueue(["head", "next"]);
  let resume;
  if (inFlight) first.paste = new Promise(r => { resume = r; });
  await first.step(); await turn();
  if (!inFlight) await first.finish();
  assert.deepEqual(first.writes, [["send", "t1", "head"]]);
  first.view.stop();

  const reopened = await fixture(store);
  resume?.(); await first.finish();
  await reopened.step(); await reopened.finish();
  assert.deepEqual(reopened.writes, [], "an idle frame cannot confirm the previous paste");
  assert.deepEqual(reopened.view.queue().map(m => m.text), ["next"]);
  reopened.log.one.push(user("accepted", "head"));
  reopened.status = "working"; await reopened.step(); await reopened.finish();
  assert.deepEqual(reopened.writes, []);
  reopened.status = "idle"; await reopened.step(); await reopened.finish();
  assert.deepEqual(reopened.writes, [["send", "t1", "next"]]);
  assert.deepEqual(reopened.view.queue(), []);
});

test("A shared delivery hold neither blocks another session nor accepts its receipt", async () => {
  const store = new Map(), first = await fixture(store);
  first.view.setQueue(["head"]);
  await first.step(); await first.finish();
  assert.deepEqual(first.writes, [["send", "t1", "head"]]);
  first.view.stop();

  const f = await fixture(store), v = f.view;
  f.id = "two"; await f.step();
  v.setQueue(["head"]);
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"]]);
  f.log.two.push(user("other", "head"));
  f.status = "working"; await f.step(); await f.finish();
  f.status = "idle"; await f.step(); await f.finish();

  f.id = "one"; await f.step();
  v.setQueue(["next"]);
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"]]);
  assert.deepEqual(v.queue().map(m => m.text), ["next"]);
  f.log.one.push(user("accepted", "head"));
  f.status = "working"; await f.step(); await f.finish();
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
});

test("An older queue snapshot after a restart needs review instead of replay", async () => {
  const store = new Map(), f = await fixture(store);
  f.view.setQueue(["first", "next"]);
  const stale = structuredClone(store);
  await f.step(); await f.finish();
  const recovered = await fixture(stale);
  await recovered.step(); await recovered.finish();
  assert.deepEqual(recovered.writes, []);
  assert.equal(recovered.view.queueFailed(recovered.view.queue()[0]), true);
  assert.deepEqual(recovered.view.queue().map(m => m.text), ["first", "next"]);
});

test("A reopened Console requires a new, matching receipt without storing the submitted body", async () => {
  const store = new Map(), original = await fixture(store);
  original.submit("confidential request"); await original.finish();
  const state = JSON.stringify([...store]);
  assert.ok(!state.includes("confidential request"));
  const f = await fixture(new Map(JSON.parse(state))), v = f.view;
  v.setQueue(["tail"]);
  f.log.one.push(user("outside", "other terminal input"));
  f.status = "working"; await f.step(); f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.equal(v.pending_sends[0].state, "unconfirmed");
  v.dismissPending(v.pending_sends[0], f.cx);
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "tail"]]);
});

test("A stable done status frees a recorded prompt even when no working frame or reply was seen", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await fixture(), v = f.view;
  v.setQueue(["head", "next"]);
  await f.step(); await f.finish();
  f.log.one.push(user("h", "head"));
  f.status = "done"; await f.step(); await f.finish();
  assert.equal(f.writes.length, 1, "a single stale done frame is insufficient");
  now += 3500;
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
});

test("An identical terminal message during final verification predates the paste", async () => {
  const f = await fixture(), v = f.view;
  let verify, paste;
  f.preflight = new Promise(r => { verify = r; });
  f.paste = new Promise(r => { paste = r; }); f.failSend = true;
  f.submit("same"); await turn();
  assert.deepEqual(f.writes, []);
  f.log.one.push(user("m", "same")); v.dirty = true;
  verify(); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "same"]]);
  await f.step();
  paste(); await f.finish();
  assert.equal(v.text(), "same");
  assert.equal(v.pending_sends.length, 0);
});

test("A late paste failure after switching away and back leaves just one recoverable copy", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  f.submit("recover"); await turn();
  f.id = "two"; await f.step();
  f.id = "one"; await f.step();
  resume(); await f.finish();
  await f.step(); await f.finish();
  assert.equal(v.pending_sends.length, 0);
  assert.deepEqual(v.queue().map(m => m.text), ["recover"]);
  assert.equal(v.queueFailed(v.queue()[0]), true);
  assert.equal(f.writes.length, 1);
});

test("A search observes a new reply even when a folder notification is missed", async () => {
  const f = await fixture(), v = f.view;
  const before = v.rows;
  v.search = { rows: before };
  f.log.one.push(user("live", "sent in another pane"));
  v.readAt = Date.now() - 3500;
  await f.step();
  assert.equal(v.fresh, 1);
  assert.equal(v.search.rows, before);
  assert.equal(v.rows.at(-1).text, "sent in another pane");
});

test("A matching receipt on disk before a paste failure wins even when the watch has not reloaded it yet", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  f.submit("sent once"); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "sent once"]]);
  v.setText("my next thought", f.cx);
  f.log.one.push(user("r", "sent once"));
  f.status = "working"; v.dirty = true;
  resume(); await f.finish();
  await f.step(); await f.finish();
  assert.ok(v.tl.history.includes("sent once"));
  assert.equal(v.text(), "my next thought");
  assert.deepEqual(v.queue(), []);
  assert.equal(v.note, null);
});

test("A complete reply between polls releases the queue without observing a busy screen", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["head", "next"]);
  await f.step(); await f.finish();
  f.log.one.push(user("first", "head"), {
    type: "assistant", uuid: "answer", message: { content: [{ type: "text", text: "done" }], stop_reason: "end_turn" },
  });
  v.dirty = true;
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
  assert.deepEqual(v.pending_sends.map(p => p.text), ["next"]);
});

test("Dismissing an unconfirmed message releases the next row without resending the first", async () => {
  const f = await fixture(), v = f.view;
  v.setQueue(["head", "next"]);
  await f.step(); await f.finish();
  await f.step(); await f.finish();
  assert.equal(f.writes.length, 1);
  const pending = v.pending_sends[0];
  assert.equal(pending.state, "unconfirmed");
  v.dismissPending(pending, f.cx);
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "head"], ["send", "t1", "next"]]);
});

for (const pending of [true, false]) test((pending ? "Pending Esc" : "Working interrupt") + " cannot reach a question during the final session check", async () => {
  const f = await fixture(), v = f.view;
  // The raw key path is now limited to submitted terminal commands. Text
  // waits for work instead of issuing a key into an idle prompt.
  if (pending) { f.submit("/compact"); await f.finish(); }
  else { f.status = "working"; await f.step(); }
  const before = [...f.writes];
  let resume;
  f.preflight = new Promise(r => { resume = r; });
  f.reads.length = 0;
  assert.equal(f.key("escape"), true); await turn();
  assert.ok(f.reads.includes("session"));
  f.status = "blocked"; f.screen = "Do you want to proceed?\n❯ 1. Yes\n  2. No";
  resume(); await f.finish();
  assert.deepEqual(f.writes, before);
  assert.equal(v.interrupting, false);
});

test("An opaque paste placeholder is not evidence that a short message was returned", async () => {
  const f = await fixture(), v = f.view;
  f.submit("short"); await f.finish();
  f.status = "working"; await f.step();
  v.setText("compose here", f.cx);
  f.status = "idle"; f.screen = prompt("[Pasted text #2 +54 lines]");
  await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "short"]]);
  assert.equal(v.text(), "compose here");
});

for (const change of ["a blocked question", "a new terminal draft"]) test("Take-back cannot clear " + change + " during the final session check", async () => {
  const f = await fixture(), v = f.view;
  f.submit("short"); await f.finish();
  f.status = "working"; await f.step();
  v.setText("compose here", f.cx);
  f.status = v.status = "idle"; f.screen = prompt("short");
  let resume;
  f.preflight = new Promise(r => { resume = r; });
  f.reads.length = 0;
  const pending = v.checkDelivery(f.screen, f.cx);
  await turn();
  assert.ok(f.reads.includes("session"));
  if (change === "a blocked question") f.status = "blocked";
  else f.screen = prompt("typed on the terminal");
  resume(); await pending; await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "short"]]);
  assert.equal(v.text(), "compose here");
  assert.equal(v.takingBack, false);
});

test("A matching receipt beats a later paste failure and leaves the new draft alone", async () => {
  const f = await fixture(), v = f.view;
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  f.submit("sent once"); await turn();
  assert.deepEqual(f.writes, [["send", "t1", "sent once"]]);
  v.setText("my next thought", f.cx);
  f.log.one.push(user("r", "sent once"));
  f.status = "working"; await f.step();
  assert.equal(v.lastSent?.key, "u:r");
  resume(); await f.finish();
  assert.equal(v.text(), "my next thought");
  assert.deepEqual(v.queue(), []);
  assert.equal(v.note, null);
});

for (const before of [true, false]) test("An unrelated terminal message " + (before ? "before" : "during") + " dispatch cannot consume a failed steer", async () => {
  const f = await fixture(), v = f.view;
  f.status = "working"; await f.step();
  v.setQueue(["steer me"]);
  const outside = () => { f.log.one.push(user("outside", "typed in the terminal")); v.dirty = true; };
  if (before) outside();
  let resume;
  f.paste = new Promise(r => { resume = r; }); f.failSend = true;
  v.steerQueued(0, f.cx, v.queue()[0]); await turn();
  if (!before) {
    assert.deepEqual(f.writes, [["send", "t1", "steer me"]]);
    outside();
  }
  await f.step();
  resume(); await f.finish();
  assert.notEqual(v.lastSent?.key, "u:outside");
  assert.deepEqual(v.queue(), [{ text: "steer me", images: [] }]);
  assert.ok(v.tl.history.includes("typed in the terminal"));
});

test("The model chip always opens a local card without polling, launching or switching terminals", async () => {
  for (const state of ["idle", "working", "blocked", "draft", "terminal", "unknown", "stash", "queued"]) {
    const f = await fixture(), v = f.view;
    if (state === "working" || state === "blocked") f.status = v.status = state;
    if (state === "terminal") f.screen = prompt("terminal draft");
    if (state === "unknown") f.screen = "select an option";
    if (state === "stash") f.screen = prompt() + "\n› stashed";
    if (state === "queued") f.screen = prompt("Press up to edit queued messages");
    if (state === "draft") v.setText("draft", f.cx);
    const before = [...f.reads];
    v.openPick("model", f.cx); await f.finish();
    assert.equal(v.menu?.kind, "model");
    assert.ok(["opus", "sonnet", "haiku"].every(name => v.menu.items.some(x => x.value === name)));
    assert.equal(v.menu.items.some(x => x.current), false);
    assert.deepEqual(f.reads, before);
    assert.equal(f.key("escape"), true);
    assert.equal(v.menu, null);
    assert.deepEqual(f.writes, []);
    assert.equal(f.exposed, 0);
    assert.equal(f.notifications.length, 0);
  }
});

test("An explicit choice sends only the selected argument once and preserves the draft", async () => {
  const f = await fixture(), v = f.view;
  v.line = { model: "Opus 5.5", effort: "high" };
  v.setText("draft", f.cx);
  v.excerpt = { text: "Quote", source: "source" };
  const draft = v.snapshot();
  v.openPick("model", f.cx);
  const m = v.menu, i = m.items.findIndex(x => x.value === "sonnet");
  assert.equal(m.items[m.at].value, "opus");
  v.chooseModelSetting(m, "model", i, f.cx);
  v.chooseModelSetting(m, "model", i, f.cx);
  assert.equal(v.menu.page, "slider");
  assert.equal(v.menu.pending, true);
  v.closeMenu(f.cx); v.openPick("model", f.cx);
  v.pickMenu(i, f.cx);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
  assert.equal(f.exposed, 0);
  assert.deepEqual(v.snapshot(), draft);
  assert.deepEqual(v.queue(), []);
  assert.equal(v.line.model, "Opus 5.5", "no optimistic model change");
});

test("Model keys move without dispatching, Enter chooses one setting, typing and Esc dismiss", async () => {
  const f = await fixture(), v = f.view;
  v.line = { model: "Opus 5.5", effort: "medium" };
  v.setText("draft", f.cx); v.openPick("model", f.cx);
  for (const key of ["left", "right", "up", "down", "tab", "shift-tab", "escape"]) assert.ok(v.wantedKeys().has(key), key);
  assert.equal(f.key("down", { composing: true }), false);
  assert.ok(v.menu.items[v.menu.at].current);
  for (const key of ["down", "up", "tab", "shift-tab", "right"]) assert.ok(f.key(key));
  await f.finish();
  assert.equal(v.menu.efforts[v.menu.eff], "high");
  assert.deepEqual(f.writes, []);
  v.submit(f.cx); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/effort high"]]);
  assert.equal(v.text(), "draft");
  assert.equal(v.menu.page, "slider");
  assert.equal(v.menu.pending, true);
  f.key("down"); f.key("escape");
  v.openPick("model", f.cx);
  v.input.set_value("modified"); v.typed(f.cx);
  assert.equal(v.menu, null);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/effort high"]]);
});

test("Working queues a model choice once, while an already active row changes nothing", async () => {
  const f = await fixture(), v = f.view;
  f.status = v.status = "working";
  v.line = { model: "Opus 5.5", effort: "medium" };
  v.openPick("model", f.cx);
  v.submit(f.cx);
  assert.deepEqual(v.queue(), []);
  for (let attempt = 0; attempt < 2; attempt++) {
    v.openPick("model", f.cx);
    f.key("down");
    assert.equal(v.menu.items[v.menu.at].value, "sonnet");
    v.submit(f.cx);
  }
  assert.deepEqual(v.queue(), [{ text: "/model sonnet", images: [] }]);
  assert.deepEqual(f.writes, []);
  f.status = "idle"; await f.step(); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
  assert.equal(f.exposed, 0);
});

test("Failure or a session change never puts a picker command in the draft or wrong terminal", async () => {
  for (const scenario of ["fail", "changed", "before", "after", "blocked"]) {
    const f = await fixture(), v = f.view;
    v.setText("keep this", f.cx); v.openPick("model", f.cx);
    const m = v.menu, at = m.items.findIndex(x => x.value === "haiku");
    if (scenario === "fail") f.failSend = true;
    if (scenario === "changed") f.id = "two";
    if (scenario === "blocked") f.status = v.status = "blocked";
    if (scenario === "before") { f.id = "two"; await f.step(); v.openPick("model", f.cx); }
    v.chooseModelSetting(m, "model", at, f.cx);
    if (scenario === "after") { f.id = "two"; await f.step(); }
    await f.finish();
    if (scenario === "before" || scenario === "after") {
      assert.equal(v.text(), "");
      f.id = "one"; await f.step(); await f.finish();
    }
    assert.equal(v.text(), "keep this", scenario);
    assert.equal(f.exposed, 0);
    assert.deepEqual(f.writes, scenario === "fail" ? [["send", "t1", "/model haiku"]] : []);
    assert.deepEqual(v.queue(), []);
  }
});

test("The model card uses actual local IDs and success receipts, never command arguments or sidechains", async () => {
  const f = await fixture(), v = f.view;
  const model = (id, name, side = false) => ({ type: "assistant", uuid: id, isSidechain: side, message: { model: name, content: [] } });
  const cmd = (id, name, arg) => user(id, "<command-name>/" + name + "</command-name><command-args>" + arg + "</command-args>");
  const out = (id, text) => user(id, "<local-command-stdout>" + text + "</local-command-stdout>");
  f.log.one.push(model("b", "claude-fable-5-2"), model("c", "claude-opus-5-5", true),
    model("d", "claude-opus-5-6\n/clear"), model("e", "claude-sonnet-4-6"),
    cmd("f", "model", "opus"), out("g", "Set model to \x60Opus 5.5\x60 and saved as your default for new sessions"),
    cmd("h", "effort", "xhigh"), out("i", "Set effort level to xhigh"),
    cmd("j", "model", "haiku"), out("k", "Not available"));
  v.dirty = true; await f.step(); await f.finish();
  v.openPick("model", f.cx);
  assert.ok(v.menu.items.some(x => x.value === "claude-fable-5-2"));
  assert.ok(!v.menu.items.some(x => x.value.startsWith("claude-opus-")));
  assert.equal(v.menu.items[v.menu.at].value, "opus");
  assert.equal(v.menu.efforts[v.menu.eff], "xhigh");
  v.closeMenu(f.cx);
  f.screen = prompt() + "\nSonnet 4.6 │ low"; await f.step();
  v.openPick("model", f.cx);
  assert.equal(v.menu.items[v.menu.at].value, "sonnet");
  assert.equal(v.menu.efforts[v.menu.eff], "low");
  assert.deepEqual(f.writes, []);
});

test("A native picker or a prompt lost during preflight never accepts or defers a model command", async () => {
  for (const before of [true, false]) {
    const f = await fixture(), v = f.view;
    f.screen = "─".repeat(36) + "\nSelect model\n❯ Opus\n  Sonnet\nEnter to confirm · Esc to cancel";
    if (before) { await f.step(); assert.ok(v.held()); }
    v.openPick("model", f.cx);
    assert.equal(v.menu.kind, "model");
    f.key("down"); f.key("escape"); await f.finish();
    v.openPick("model", f.cx);
    v.pickMenu(v.menu.items.findIndex(x => x.value === "sonnet"), f.cx);
    await f.finish();
    assert.deepEqual(v.queue(), []);
    f.screen = prompt(); await f.step(); await f.finish();
    assert.deepEqual(f.writes, []);
    assert.equal(f.exposed, 0);
  }
});

test("A delayed model-only receipt wins over repeated old status, even after closing the picker", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ high";
  await f.step();
  v.openPick("model", f.cx);
  v.chooseModelSetting(v.menu, "model", v.menu.items.findIndex(x => x.value === "sonnet"), f.cx);
  await f.finish();
  v.closeMenu(f.cx);
  await v.step(f.cx); // Claude has not redrawn or logged the command yet.
  assert.equal(v.activeSend(), null, "ordinary delivery tracking has gone idle");
  assert.equal(v.modelState().model, "Opus 5.5");
  f.log.one.push(user("m1", "<command-name>/model</command-name><command-args>sonnet</command-args>"),
    user("o1", "<local-command-stdout>Set model to \x60Sonnet 5.5\x60 and saved as your default for new sessions</local-command-stdout>"));
  let redraws = 0;
  f.cx.notify = () => { redraws++; };
  v.screenAt = v.readAt = Date.now() - 1200;
  await v.step(f.cx); // No folder event, new reply, terminal switch or explicit refresh.
  assert.ok(redraws);
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: null });
  await f.step(); await f.step();
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: null });
  v.openPick("model", f.cx);
  assert.equal(v.menu.model, "Sonnet 5.5");
  assert.equal(v.menu.items[v.menu.at].value, "sonnet");
  assert.equal(v.menu.pending, false);
  f.screen = prompt() + "\nSonnet 5.5 │ low";
  await f.step();
  assert.equal(v.menu.effort, "low");
  assert.equal(v.menu.efforts[v.menu.eff], "low");
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
});

test("An idle model switch with only a delayed status redraw refreshes the open card", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ low"; await f.step();
  f.submit("/model sonnet"); await f.finish();
  await v.step(f.cx);
  assert.equal(v.activeSend(), null);
  v.openPick("model", f.cx);
  assert.equal(v.menu.pending, true);
  f.screen = prompt() + "\nSonnet 5.5 │ high";
  v.screenAt = Date.now() - 1200;
  await v.step(f.cx);
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: "high" });
  assert.equal(v.menu.model, "Sonnet 5.5");
  assert.equal(v.menu.pending, false);
  assert.equal(v.menu.efforts[v.menu.eff], "high");
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
});

test("Alternating successful switches and effort acknowledgements override a lagging status line", async () => {
  const f = await fixture(), v = f.view;
  const receipt = async (id, name, value, text) => {
    f.log.one.push(user("m" + id, "<command-name>/" + name + "</command-name><command-args>" + value + "</command-args>"),
      user("o" + id, "<local-command-stdout>" + text + "</local-command-stdout>"));
    v.dirty = true; await f.step();
  };
  f.screen = prompt() + "\nOpus 5.5 │ high"; await f.step();
  v.openPick("model", f.cx);
  const initial = v.menu;
  await receipt(1, "model", "sonnet", "Set model to \x60Sonnet 5.5\x60 and saved as your default for new sessions");
  assert.equal(v.menu.model, "Sonnet 5.5");
  v.chooseModelSetting(initial, "effort", 0, f.cx);
  f.screen = prompt() + "\nSonnet 5.5 │ high"; await f.step();
  await receipt(2, "effort", "medium", "Set effort level to medium (saved as your default for new sessions): More thorough reasoning");
  assert.equal(v.modelState().effort, "medium");
  await f.step();
  assert.equal(v.menu.effort, "medium");
  await receipt(3, "model", "opus", "Set model to \x60Opus 5.5\x60 and saved as your default for new sessions");
  assert.deepEqual(v.modelState(), { model: "Opus 5.5", effort: null });
  assert.equal(v.menu.model, "Opus 5.5");
  f.screen = prompt() + "\nOpus 5.5 │ low"; await f.step();
  assert.equal(v.menu.effort, "low");
  f.id = "two"; await f.step();
  assert.deepEqual(v.modelState(), { model: "Opus 5.5", effort: "low" });
  assert.deepEqual(f.writes, []);
});

test("A new model receipt keeps polling for its effort even when the card is closed", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ high"; await f.step();
  f.log.one.push(user("m", "<command-name>/model</command-name><command-args>sonnet</command-args>"),
    user("o", "<local-command-stdout>Set model to \x60Sonnet 5.5\x60 and saved as your default for new sessions</local-command-stdout>"));
  v.dirty = true; await f.step();
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: null });
  f.screen = prompt() + "\nSonnet 5.5";
  v.screenAt = Date.now() - 1200; await v.step(f.cx);
  f.screen = prompt() + "\nSonnet 5.5 │ medium";
  v.screenAt = Date.now() - 1200; await v.step(f.cx);
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: "medium" });
  const reads = f.reads.filter(op => op === "read").length;
  v.screenAt = Date.now() - 1200; await v.step(f.cx);
  assert.equal(f.reads.filter(op => op === "read").length, reads, "the extra poll stops after confirmation");
});

test("An initially unknown model cannot be confirmed by the first unrelated screen update", async () => {
  const f = await fixture(), v = f.view;
  f.submit("/model sonnet"); await f.finish();
  f.screen = prompt() + "\nOpus 5.5 │ high"; await f.step();
  v.openPick("model", f.cx);
  assert.ok(v.menu.pending);
  f.screen = prompt() + "\nSonnet 5.5 │ low";
  v.screenAt = Date.now() - 1200; await v.step(f.cx);
  assert.equal(v.menu.model, "Sonnet 5.5");
  assert.equal(v.menu.pending, false);
  assert.equal(v.menu.effort, "low");
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
});

test("An effort-only update is accepted without a model in the status bar or any assistant reply", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ high"; await f.step();
  f.log.one.push(user("e", "<command-name>/effort</command-name><command-args>medium</command-args>"),
    user("o", "<local-command-stdout>Set effort level to medium (saved as your default for new sessions): Standard</local-command-stdout>"));
  v.dirty = true; await f.step();
  assert.deepEqual(v.modelState(), { model: "Opus 5.5", effort: "medium" });
  f.screen = "○ low · /effort\n" + prompt(); await f.step();
  assert.deepEqual(v.modelState(), { model: "Opus 5.5", effort: "low" });
  assert.deepEqual(f.writes, []);
});

test("Claude asking to confirm a switch dismisses the model card without choosing an answer", async () => {
  const f = await fixture(), v = f.view;
  v.line = { model: "Opus 5.5", effort: "high" };
  v.openPick("model", f.cx);
  v.chooseModelSetting(v.menu, "model", v.menu.items.findIndex(x => x.value === "sonnet"), f.cx);
  await f.finish();
  f.screen = readFileSync(new URL("./fixtures/console/screen-switch-model.txt", import.meta.url), "utf8");
  await f.step();
  assert.ok(v.held());
  assert.equal(v.menu, null);
  assert.equal(v.modelState().model, "Opus 5.5");
  assert.deepEqual(f.writes, [["send", "t1", "/model sonnet"]]);
});

test("Loading older command pages cannot overwrite the latest visible model and effort", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nSonnet 5.5 │ low"; await f.step();
  v.openPick("model", f.cx);
  v.log.records.unshift(user("m", "<command-name>/model</command-name><command-args>opus</command-args>"),
    user("o", "<local-command-stdout>Set model to \x60Opus 5.5\x60 and saved as your default for new sessions</local-command-stdout>"),
    user("e", "<command-name>/effort</command-name><command-args>high</command-args>"),
    user("q", "<local-command-stdout>Set effort level to high</local-command-stdout>"));
  v.log.prepended = 4;
  v.rebuild(f.cx);
  assert.deepEqual(v.modelState(), { model: "Sonnet 5.5", effort: "low" });
  assert.equal(v.menu.model, "Sonnet 5.5");
  assert.equal(v.menu.effort, "low");
  assert.deepEqual(f.writes, []);
});

test("The switch wait is bounded and an expired preview cannot claim success", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ medium"; await f.step();
  v.openPick("model", f.cx);
  v.chooseModelSetting(v.menu, "effort", v.menu.efforts.indexOf("max"), f.cx);
  await f.finish(); await f.step();
  assert.equal(v.menu.pending, true);
  v.modelWatch.until = Date.now() - 1;
  await f.step();
  assert.equal(v.menu.pending, false);
  assert.equal(v.menu.efforts[v.menu.eff], "medium");
  assert.deepEqual(v.modelState(), { model: "Opus 5.5", effort: "medium" });
  assert.deepEqual(f.writes, [["send", "t1", "/effort max"]]);
});

test("Dragging a resized effort track previews only, then submits the final step exactly once", async () => {
  const f = await fixture(), v = f.view;
  v.line = { model: "Opus 5.5", effort: "medium" };
  v.openPick("model", f.cx);
  assert.equal(v.menu.page, "slider");
  v.modelPage("list", f.cx);
  assert.equal(v.menu.page, "list");
  v.modelPage("slider", f.cx);
  const width = 123, levels = v.menu.efforts;
  assert.deepEqual(levels, ["low", "medium", "high", "xhigh", "max"]);
  v.effortDown(menus.stepX(0, levels.length, width), f.cx, width);
  assert.equal(v.menu.eff, 0);
  v.effortMove(menus.stepX(2, levels.length, width), f.cx, width);
  assert.equal(v.menu.eff, 2);
  assert.deepEqual(f.writes, []);
  v.effortUp(f.cx); v.effortUp(f.cx);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/effort high"]]);
  assert.equal(v.menu.page, "slider");
  assert.equal(v.menu.pending, true);
  assert.equal(v.menu.eff, 2, "waiting for a receipt keeps the chosen thumb position");
  assert.equal(v.menu.effort, "medium", "the confirmed setting is unchanged");
  assert.equal(f.key("left"), true);
  v.submit(f.cx); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/effort high"]]);
});

test("A model receipt replaces stale status until Claude reports the new setting", async () => {
  const f = await fixture(), v = f.view;
  f.screen = prompt() + "\nOpus 5.5 │ high";
  await f.step(); v.openPick("model", f.cx);
  const m = v.menu;
  f.screen = prompt();
  f.log.one.push(user("c", "<command-name>/model</command-name><command-args>haiku</command-args>"),
    user("d", "<local-command-stdout>Set model to Haiku 5.5</local-command-stdout>"));
  v.dirty = true; await f.step();
  assert.deepEqual(v.modelState(), { model: "Haiku 5.5", effort: null });
  v.chooseModelSetting(m, "effort", 0, f.cx); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.notEqual(v.menu, m, "an open card receives the new choices");
  assert.equal(v.menu.items[v.menu.at].value, "haiku");
  assert.deepEqual(v.menu.efforts, []);
  v.closeMenu(f.cx);
  f.screen = prompt() + "\nSonnet 4.6 │ medium";
  await f.step();
  assert.deepEqual(v.modelState(), { model: "Sonnet 4.6", effort: "medium" });
});

test("The model card accepts explicit catalog levels, ignores unsafe values, and bounds session choices", () => {
  const catalog = { models: [
    { label: "Opus", value: "opus", efforts: ["high", "xhigh", "max", "low\n/clear"] },
    { label: "unsafe", value: "opus\n/clear" },
    { label: "invalid", value: "" },
  ] };
  const records = Array.from({ length: 50 }, (_, i) => ({ type: "assistant", message: { model: "claude-sonnet-4-" + i } }));
  const choices = menus.modelChoices(catalog, records, modelLabel, "Opus 5.5", "high");
  assert.deepEqual(choices.items.map(x => x.value), ["opus", "claude-sonnet-4-49", "claude-sonnet-4-48", "claude-sonnet-4-47", "claude-sonnet-4-46"]);
  assert.deepEqual(choices.efforts, ["high", "xhigh", "max"]);
});

function recordElements(elements) {
  return () => {
    const props = {};
    return new Proxy(props, { get: (target, op, api) => (...args) => {
      if (op === "when") { if (args[0]) args[1](api); }
      else {
        target[op] = args[0];
        elements.set(api, target);
        if (op === "id") elements.set(args[0], target);
      }
      return api;
    } });
  };
}

test("The scroll range contains both insets and the full rail only covers the turn gutter", async () => {
  const {view: v, cx} = await fixture();
  const elements = new Map(), el = recordElements(elements), scroll = [];
  const host = { div: el, v_flex: el, h_flex: el, icon: el, svg: el, TextView: {markdown: el},
    LOOK, turnLayout, messageFont, baseName: x => x, fontFrom: () => ({size:15}), mathCode: x => x, plainMd: x => x };
  const { draw, idOf } = load("timeline.js", host, "{draw, idOf}");
  const render = load("main.js", { ...host, View: class {}, ledger, pageOf, ScrollRange, draw, idOf, prepareMotion() {},
    withFileRows: items => items, presentPage }, "TimelineTerminalChat.prototype.renderLedger");
  v.list = { scroll_to_item: i => scroll.push(i) };
  v.rows = [{kind:"user",key:"u",text:"question"}, {kind:"reply",key:"a",text:"answer"},
    {kind:"hc",key:"h",from:{name:"reviewer"},text:"Report"}, {kind:"reply",key:"b",text:"Confirmed"},
    {kind:"command",key:"m",name:"/model"}];
  for (const [width, gap, gutter] of [[871,17,46], [410,13,33]]) {
    v.W = width;
    v.seek = "end";
    render.call(v, {}, width - 34, 17, false, cx);
    const log = elements.get("console-log"), children = log.children;
    assert.equal(elements.get(children[0]).h, gap);
    assert.equal(elements.get(children.at(-1)).h + 5, gap);
    assert.equal(scroll.at(-1), children.length - 1);
    assert.equal(elements.has("fold-log-command_m"), false);
    for (const key of ["md_a_0", "hc_h", "md_b_0"]) {
      const rail = elements.get("fold-log-" + key);
      assert.ok(elements.has("rail-log-" + key));
      assert.deepEqual([rail.left, rail.top, rail.bottom, rail.w], [0, 0, 0, gutter]);
      rail.on_hover(true, cx);
      assert.equal(v.hoverRail, "u");
      rail.on_click({}, cx);
      assert.ok(v.folded.has("u"));
      elements.get("fold-log-user_u").on_click({}, cx);
      assert.equal(v.folded.size, 0);
    }
    v.pinned = false;
    scroll.length = 0;
    elements.get(children[2]).on_size_change({}, cx);
    assert.deepEqual(scroll, []);
    v.pinned = true;
    elements.get(children[2]).on_size_change({}, cx);
    assert.deepEqual(scroll, [children.length - 1]);
  }
});

test("The popup fits a split pane, keeps the model row visible and ignores callbacks from old cards", async () => {
  const f = await fixture(), v = f.view;
  const elements = new Map();
  const element = recordElements(elements);
  const render = load("composer.js", {
    LOOK, shortPath: p => p, div: element, h_flex: element, v_flex: element, icon: element,
    settings: () => ({}), stepX: menus.stepX, mix: () => "#ffffff", fs: x => x,
    TS: { tiny: () => 11, meta: () => 12, ui: () => 13, body: () => 14 },
  }, "pickMenu");
  const scroll = [];
  Object.assign(v, { mw: 214, H: 272, menuScroll: { scroll_to_item: row => scroll.push(row) } });
  v.line = { model: "Opus 5.5", effort: "medium" };
  v.openPick("model", f.cx);
  render(v, {});
  assert.ok(elements.get("pop-model").w <= v.mw);
  assert.ok(elements.get("eff-track").w < v.mw);
  elements.get("mdl-head").on_click({}, f.cx);
  render(v, {});
  assert.ok(elements.get("model-list").max_h < v.H);
  assert.equal(scroll.at(-1), v.menu.at);
  assert.deepEqual(f.writes, []);
  const stale = elements.get("model-option-2").on_click;
  elements.get("pop-model").on_mouse_down_out({}, f.cx);
  assert.equal(v.menu, null);
  v.menuShut = null;
  v.openPick("model", f.cx);
  f.key("right");
  render(v, {});
  assert.equal(v.menu.efforts[v.menu.eff], "high");
  stale({}, f.cx);
  assert.ok(v.menu);
  elements.get("model-effort-high").on_click({}, f.cx);
  await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "/effort high"]]);
});

test("Quote is separate from the existing text, belongs only to this session and waits for Enter", async () => {
  const f = await fixture(), v = f.view;
  v.setText("請找出原因", f.cx);
  v.selection = { source: "t1 · Turn 02 · Bash", text: "Expected 12\nreceived 1" };
  v.quoteSelection(f.cx);
  assert.equal(v.selection, null);
  assert.equal(v.text(), "請找出原因");
  f.id = "two"; await f.step();
  assert.equal(v.excerpt, null);
  f.id = "one"; await f.step();
  assert.equal(v.excerpt.text, "Expected 12\nreceived 1");
  assert.deepEqual(f.writes, []);
  v.submit(f.cx); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "> t1 · Turn 02 · Bash\n> Expected 12\n> received 1\n\n請找出原因"]]);
  assert.equal(v.excerpt, null);
});

test("Quoting cannot run a slash command or answer an approval", async () => {
  const f = await fixture(), v = f.view;
  v.setText("/clear", f.cx);
  v.insertQuote("t1", "quoted", f.cx);
  assert.equal(v.slash, false);
  v.status = "blocked";
  v.submit(f.cx); await f.finish();
  assert.deepEqual(f.writes, []);
  assert.ok(v.excerpt);
  v.status = "idle";
  v.submit(f.cx); await f.finish();
  assert.deepEqual(f.writes, [["send", "t1", "> t1\n> quoted\n\n/clear"]]);
});

test("The return button animates once, then clears the unread count and reattaches to the end", async () => {
  const { view: v, cx } = await fixture();
  const timers = [], elements = new Map(), el = recordElements(elements);
  const { preparePanels, endButton } = load("composer.js", {
    LOOK, shortPath: p => p, div: el, h_flex: el, icon: el, TS: { meta: () => 13 },
  }, "{ preparePanels, endButton }");
  cx.timer.after = (_ms, fn) => timers.push(fn);
  preparePanels(v, cx, false, 0);
  v.pinned = false; v.fresh = 3; v.pageAnchor = "older";
  preparePanels(v, cx, true, 0);
  preparePanels(v, cx, true, 0);
  assert.equal(timers.length, 1);
  const outer = endButton(v, {}, 860);
  assert.equal(elements.get(outer).bottom, 7);
  assert.equal(elements.get("panel-latest").opacity, 0);
  timers.shift()(cx);
  endButton(v, {}, 860);
  const button = elements.get("panel-latest");
  assert.equal(button.opacity, 1);
  assert.equal(elements.get(button.child).child, "· 3 new");
  button.on_click({}, cx);
  assert.deepEqual([v.pageAnchor, v.pinned, v.fresh, v.seek], [null, true, 0, "end"]);
  v.scope = "another";
  v.excerpt = {source:"earlier", open:true};
  preparePanels(v, cx, false, 1);
  assert.equal(timers.length, 0, "restoring another session must not animate cached panels");
});

test("Drafts and slash commands follow Reading without resizing controls or replacing either editor", () => {
  const nodes = new Map(), el = recordElements(nodes);
  const input = editor(), single = editor();
  let native;
  const editorNode = state => { assert.equal(state, view.slash ? single : input); return native = el(); };
  const compose = load("composer.js", {
    LOOK, messageFont, placeholders: menus.placeholders, shortPath: s => s, div: el, h_flex: el, v_flex: el, icon: el, svg: el, Popup: { new: el },
    Textarea: { new: editorNode }, Input: { new: editorNode }, usageOf: () => ({}),
    MONO: () => "Tools", fs: n => n, lh: n => n + "px", TS: { meta: () => 13, tiny: () => 11 },
  }, "composer");
  const view = {
    input, single, H: 500, addr: "t1", images: [], p: { name: "Claude" }, placeholderNow: () => "idle",
    sourceReady: () => true, modeNow: () => "default", modelState: () => ({}),
    text: () => (view.slash ? single : input).value(),
  };
  const families = new Set(["Latin", "Han", "Mono", "JetBrains Mono", "Noto Sans TC"]);
  const render = (width, prefs) => {
    view.reading = resolveAppearance({font_family: "Terminal", font_size: 17.5, font_weight: 550}, null, families, width, prefs);
    const state = view.slash ? single : input, before = state.content(), selection = state.selected_range();
    compose(view, {}, width);
    assert.deepEqual(state.content(), before);
    assert.deepEqual(state.selected_range(), selection);
    assert.equal(nodes.get("send").size, 29);
    assert.equal(nodes.get("prompt-symbol").h, Math.max(29, view.reading.line));
    const q = nodes.get(native);
    return [q.font_family, q.font_weight, q.text_size, q.line_height, q.min_h];
  };
  const custom = { latin: "Latin", cjk: "Han", code: "Mono", size: 19, weight: 600, leading: 1.5 };
  for (const width of [410, 950]) {
    input.set_value("");
    assert.deepEqual(render(width, {}), ["JetBrains Mono", 400, 14, "24px", 24]);
    input.set_value("SSH 比對\n第二行");
    input.set_selected_range({start: 1, end: 3});
    assert.deepEqual(render(width, {}), ["Noto Sans TC", 400, 14, "24px", 48]);
    assert.deepEqual(render(width, custom), ["Han", 600, 19, "28.5px", 57]);
    assert.deepEqual(render(width, { ...custom, follow: true }), ["Terminal", 550, 17.5, "28px", 56]);
    input.set_value("timeline-terminal-chat");
    assert.deepEqual(render(width, custom), ["Latin", 600, 19, "28.5px", 28.5]);
    view.slash = true;
    single.set_value("/review 中文");
    assert.deepEqual(render(width, custom), ["Han", 600, 19, "28.5px", 28.5]);
    single.set_value("/review");
    assert.deepEqual(render(width, {size: 15}), ["JetBrains Mono", 400, 15, "26px", 26]);
    view.slash = false;
  }
  input.set_value(content.messageToContent("[Image 1]", ["test.png"]));
  assert.deepEqual(render(460, {size: 11, leading: 1.3}).slice(3), ["20px", 20]);
  input.set_value("a\n".repeat(12));
  assert.equal(render(460, {size: 24}).at(-1), 180);
});

async function readingPanel() {
  const f = await fixture(), { view: v, cx } = f;
  const elements = new Map(), el = recordElements(elements), values = new Map();
  const scroll = { scroll_to_item() {} };
  const api = load("reading.js", {
    LOOK, normalizeReading, div: el, h_flex: el, v_flex: el, icon: el,
    InputState: { new: editor }, VirtualListScrollHandle: { new: () => scroll },
    shared: k => values.get(k), setShared: (k, val) => values.set(k, val),
  }, "{ initReading, openReading, readingCard, preferences, readingKey }");
  v.fonts = new Set(["Noto Sans TC", "JetBrains Mono", "Consolas", "Microsoft JhengHei UI", "Microsoft JhengHei"]);
  api.initReading(v);
  v.setText("unfinished draft", cx);
  v.usageOpen = true;
  api.openReading(v, cx);
  assert.equal(v.usageOpen, false);
  const render = () => {
    elements.clear();
    v.reading = resolveAppearance({font_family:"Consolas", font_size:19}, null, v.fonts, 900, api.preferences(v));
    api.readingCard(v, {}, 880, () => {});
  };
  const click = id => { render(); elements.get("reading-" + id).on_click({}, cx); };
  return Object.assign(f, { api, elements, render, click, values });
}

test("Reading keeps independent settings through Follow terminal and restores in one click", async () => {
  const { view: v, click, values, render, elements, cx, writes } = await readingPanel();
  click("size-more"); click("size-more"); click("weight-more"); click("leading-more");
  const key = "timeline-terminal-chat.reading";
  const custom = {size:16, weight:500, leading:1.75};
  assert.deepEqual(values.get(key), custom);
  click("follow"); render();
  assert.equal(v.reading.size, 19);
  assert.equal(elements.get("reading-size-more").on_click, undefined);
  click("follow"); render();
  assert.deepEqual(values.get(key), custom);
  assert.equal(v.reading.size, 16);
  click("restore"); render();
  assert.equal(values.size, 1);
  assert.deepEqual(values.get(key), {});
  assert.deepEqual([v.reading.size, v.reading.line], [14, 24]);
  v.submit(cx);
  assert.equal(v.menu, null);
  assert.equal(v.text(), "unfinished draft");
  assert.deepEqual(writes, []);
});

test("Font search uses a separate editor, handles no results and returns without submitting", async () => {
  const { view: v, click, api, cx, writes } = await readingPanel();
  click("cjk");
  const search = q => {
    v.fontSearch.set_value(q);
    v.fontSearch.fire("change", {}, cx);
  };
  search("missing font");
  v.fontSearch.fire("submit", {}, cx);
  assert.equal(v.menu.fontKey, "cjk");
  search("JHENG");
  assert.equal(v.menu.items.length, 2);
  api.readingKey(v, "down", cx);
  v.fontSearch.fire("submit", {}, cx);
  assert.deepEqual(api.preferences(v), {cjk:"Microsoft JhengHei UI"});
  click("latin");
  assert.equal(v.fontSearch.value(), "");
  api.readingKey(v, "escape", cx);
  assert.equal(v.menu.fontKey, null);
  api.readingKey(v, "escape", cx);
  assert.equal(v.menu, null);
  assert.equal(v.text(), "unfinished draft");
  assert.deepEqual(writes, []);
});

test("A native question and a hidden pane both dismiss the reading picker without sending", async () => {
  const f = await readingPanel(), v = f.view;
  f.click("code");
  f.screen = readFileSync(new URL("./fixtures/console/screen-switch-model.txt", import.meta.url), "utf8");
  await f.step();
  assert.ok(v.held());
  assert.equal(v.menu, null);
  f.api.openReading(v, f.cx);
  f.click("cjk");
  v.stop();
  assert.equal(v.menu, null);
  assert.equal(v.text(), "unfinished draft");
  assert.deepEqual(f.writes, []);
});

test("Delayed picker clicks cannot follow an agent into another tab or split beside a foreign pane", () => {
  const agent = { address: "t1", tab: "here" };
  let tab = "away", list = [agent];
  const calls = [], closed = [];
  const panes = [
    { tab: "away", terminal: "t1", pane: "wrong" },
    { tab: "away", mod: "timeline-terminal-chat", name: "Timeline · t1", pane: "other" },
    { tab: "here", terminal: "t1", pane: "terminal" },
  ];
  const Console = load("main.js", {
    View: class {}, activeTab: () => tab, agents: () => list, providerOf: () => true, panes: () => panes,
    run: (...args) => calls.push(args), props: () => ({ overlay: "picker" }), closeOverlay: id => closed.push(id),
  }, "TimelineTerminalChat");
  const view = new Console();
  view.openPane(agent);
  tab = "here";
  list = [];
  view.openPane(agent);
  assert.deepEqual(calls, []);
  assert.deepEqual(closed, ["picker", "picker"]);
  list = [agent];
  view.openPane(agent);
  panes.push({ tab, mod: "timeline-terminal-chat", name: "Timeline · t1", pane: "console" });
  view.openPane(agent);
  assert.deepEqual(calls, [
    ["pane.split", { direction: "right", pane: "terminal", mod: "timeline-terminal-chat", props: { terminal: "t1" } }],
    ["pane.focus", { pane: "console" }],
  ]);
});

test("A brand new project can accept its first prompt even before Herdr can list its log folder", async () => {
  let problem = new Error("無法列出資料夾 (os error 2)");
  const find = load("providers/claude/reader.js", {
    home, projectSlug, readTextFile: async () => JSON.stringify(registration(19, "brand-new")),
    readdir: async () => { if (problem) throw problem; return ["brand-new.jsonl"]; },
  }, "findSession");
  assert.equal((await find(19)).path, null);
  problem = new Error("Access denied (os error 5)");
  assert.equal(await find(19), null);
  problem = null;
  assert.match((await find(19)).path, /brand-new\.jsonl$/);
  problem = new Error("Path not found (os error 3)");
  assert.equal(await find(19), null);
});

test("Windows extended paths wake only the matching transcript or the watched folder", async () => {
  const f = await fixture(), v = f.view;
  const dir = "C:/demo/projects/local", path = dir + "/one.jsonl";
  v.sess = { ...v.sess, dir, path }; v.log.path = path;
  v.loop = {}; v.dirty = false;
  const batches = [
    ["\\\\?\\C:\\demo\\projects\\local\\other.jsonl"],
    ["\\\\?\\c:\\demo\\projects\\local\\ONE.jsonl"],
    ["\\\\?\\C:\\demo\\projects\\local"],
  ];
  const observed = [];
  f.watchFolder = async watched => {
    assert.equal(watched, dir);
    if (!batches.length) v.loop = null;
    return batches.shift() ?? [];
  };
  v.tick = () => { assert.ok(v.dirty); observed.push(batches.length); v.dirty = false; };
  v.watch(f.cx);
  await f.finish();
  assert.deepEqual(observed, [1, 0]);
});

test("SSH slash lists include entries after sixty and reselect the exact skill after filtering", async () => {
  const f = await remoteFixture(), v = f.view;
  v.sess.cwd = "C:/many-skills";
  v.p.commands.scan = async () => Array.from({ length: 95 }, (_, i) => ({
    name: i === 94 ? "chrome-browser" : "skill" + i, source: "Project", skill: true,
  }));
  v.scanDisk(f.cx);
  await f.finish();
  v.setText("/", f.cx); v.updateMenu();
  assert.ok(v.menu.items.length > 95);
  assert.ok(v.menu.items.some(c => c.name === "skill93"));
  v.menu.at = 12;
  v.setText("/chrome", f.cx); v.updateMenu();
  assert.equal(v.menu.items[v.menu.at].name, "chrome");
  v.setText("請使用 /chro", f.cx); v.updateMenu();
  assert.equal(v.menu.items[v.menu.at].name, "chrome-browser");
  v.pickMenu(v.menu.at, f.cx);
  assert.equal(v.text(), "請使用 /chrome-browser ");
  assert.deepEqual(f.writes, []);
});

test("A split three-image receipt clears the pending message after Bash and a reply", async () => {
  const f = await fixture(), v = f.view;
  const paths = ["C:/demo/c1.png", "C:/demo/c2.png", "C:/demo/c3.png"];
  const images = paths.map(() => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "" } }));
  const block = text => ({ type: "text", text });
  const first = "C1 [Image 1]\nC2 [Image 2]\n", last = "C3 [Image 3]\nC4 哪個 SQL";
  const promptText = first + last;
  f.log.one.push(user("prior", [block(promptText), ...images]));
  v.dirty = true; await f.step(); await f.finish();

  v.setText(promptText, f.cx, paths);
  v.submit(f.cx); await f.finish();
  const pending = v.pending_sends[0];
  f.status = "working";
  f.log.one.push(user("other", [block(first + "C3 [Image 3]\nC4 哪個 API"), ...images]));
  v.dirty = true; await f.step(); await f.finish();
  assert.equal(v.pending_sends[0], pending, "neither an old match nor a different question with three images is a receipt");
  assert.equal(pending.state, "running");

  // The first text block already ends with the user's newline. Joining the
  // blocks with another newline must not leave a duplicate pending row.
  f.log.one.push(user("sql", [block("[Image #18] [Image #19] [Image #20]\n" + first), block(last), ...images]),
    { ...user("paths", paths.map(path => block("[Image: source: " + path + "]"))), isMeta: true },
    { type: "assistant", uuid: "call", message: { content: [{ type: "tool_use", id: "sql-tool", name: "Bash", input: { command: "cat query.sql" } }] } });
  v.dirty = true; await f.step(); await f.finish();
  f.log.one.push(user("result", [{ type: "tool_result", tool_use_id: "sql-tool", content: "SELECT 1" }]),
    { type: "assistant", uuid: "answer", message: { content: [block("C2 的查詢。")], stop_reason: "end_turn" } });
  f.status = "idle"; v.dirty = true; await f.step(); await f.finish();
  assert.deepEqual(v.pending_sends.map(p => p.state), []);
  assert.equal(pending.key, "u:sql");
  assert.equal(v.activeSend(), null);
  assert.deepEqual(v.sharedHolds(), []);
  assert.deepEqual(f.writes, [["send", "t1", [...paths, promptText].join("\n")]]);
});

test("A new three-image prompt can be the first row of a reopened tail, even with identical prior text", async () => {
  const f = await fixture(), v = f.view;
  const paths = ["C:/demo/1.png", "C:/demo/2.png", "C:/demo/3.png"];
  const text = "核對三張圖 [Image 1] [Image 2] [Image 3]";
  const receipt = id => user(id, [...paths.map(() => ({ type: "image" })), { type: "text", text }]);
  // Each prompt occupies 800 KiB on disk before the reader discards image bytes.
  // Reopening a 1 MiB tail therefore returns only the last complete prompt.
  const bytes = 800 * 1024;
  f.log.one = [receipt("old")];
  v.p.Log = class extends v.p.Log {
    async more(since) {
      if (this.path === "one" && this.end == null && f.log.one.length > 1) assert.equal(since, bytes);
      const changed = await super.more();
      if (this.path === "one") {
        this.start = (this.records.length - 1) * bytes;
        this.end = this.size = this.start + bytes;
        this.records = this.records.slice(-1);
      }
      return changed;
    }
  };
  const visit = async id => { f.id = id; await f.step(); await f.finish(); };
  await visit("two"); await visit("one");
  v.setText(text, f.cx, paths); v.submit(f.cx); await f.finish();
  const pending = v.pending_sends[0];
  await visit("two"); f.status = "working"; await visit("one");
  assert.equal(v.pending_sends[0], pending, "an identical prompt from before dispatch must not count");
  assert.equal(pending.state, "running");
  await visit("two"); f.log.one.push(receipt("new")); await visit("one");
  assert.equal(v.log.start, bytes);
  assert.deepEqual(v.rows.filter(r => r.kind === "user").map(r => r.key), ["u:new"]);
  f.status = "idle"; await visit("one");
  assert.deepEqual(v.pending_sends.map(p => p.state), []);
  assert.equal(pending.key, "u:new");
  assert.deepEqual(v.sharedHolds(), []);
  assert.equal(f.writes.length, 1);
});

function pastePath(f, path, prefix = "看這張 ") {
  const v = f.view;
  v.setText(prefix, f.cx, []);
  v.rememberCaret();
  const text = prefix + path;
  v.input.set_value(text);
  v.input.set_selected_range({ start: text.length, end: text.length });
  v.input.fire("change", {}, f.cx);
}

test("Removing a picture edits its token only and preserves literal marks, file chips and caret", async () => {
  const f = await fixture(), v = f.view;
  v.setText("💡 [Image 2] ", f.cx);
  v.addImage("a.png", f.cx);
  v.addImage("b.png", f.cx);
  v.input.replace_with_token({ id:"file-1", label:"test.txt", text:"@test.txt" });
  v.addImage("c.png", f.cx);
  v.removeImage(1, f.cx);
  assert.deepEqual(v.images, ["a.png", "c.png"]);
  assert.equal(v.text(), "💡 [Image 2] [Image 1]@test.txt[Image 2]");
  assert.deepEqual(v.input.content().tokens.map(t => t.token.label), ["Image 1", "test.txt", "Image 2"]);
  assert.equal(v.input.selected_range().start, v.input.value().length);
});

test("A Finder path pasted into text waits for verification and never changes a later draft", async () => {
  for (const action of ["attach", "missing", "escape", "edit", "move"]) {
    const f = await fixture(), v = f.view;
    f.platform = "macos";
    let done;
    f.probe = path => {
      assert.equal(path, "/tmp/紅 色.png");
      return new Promise(resolve => { done = resolve; });
    };
    const path = "file:///tmp/紅%20色.png";
    pastePath(f, path);
    assert.ok(v.uploading);
    if (action === "escape") f.key("escape");
    if (action === "edit") v.setText("changed", f.cx, []);
    if (action === "move") v.input.set_selected_range({start:0, end:0});
    done(action !== "missing");
    await f.finish();
    assert.equal(v.text(), action === "attach" ? "看這張 [Image 1]" : action === "edit" ? "changed" : "看這張 " + path);
    assert.deepEqual(v.images, action === "attach" ? ["/tmp/紅 色.png"] : []);
    assert.equal(v.uploading, false);
    assert.deepEqual(f.writes, []);
  }
});

test("SSH pasted text waits for explicit consent and submits at most once after upload", async () => {
  for (const action of ["ok", "edit", "cancel", "failed", "switch"]) {
    const f = await remoteFixture(), v = f.view, path = "C:\\圖片\\拍照.png";
    const uploads = [], sent = [];
    v.draftPicture = (dest, src) => { uploads.push([dest, src]); return {}; };
    let done;
    f.put = () => new Promise(resolve => { done = resolve; });
    v.sendNow = item => sent.push(item);
    pastePath(f, path);
    const offer = v.pictureOffer;
    assert.equal(offer.path, path);
    assert.deepEqual(f.writes, []);
    if (action === "edit") {
      v.setText("changed", f.cx, []);
      v.acceptPicture(offer, f.cx);
      await f.finish();
      assert.deepEqual(f.writes, []);
      continue;
    }
    v.acceptPicture(offer, f.cx);
    v.acceptPicture(offer, f.cx);
    await turn();
    assert.deepEqual(f.writes, [["put", "--json", "loop/t1", path]]);
    v.submit(f.cx); v.submit(f.cx);
    if (action === "cancel") f.key("escape");
    if (action === "switch") f.select("local");
    const dest = "C:/remote/pic-2.png";
    done(action === "failed" ? {code:1} : {code:0, stdout:JSON.stringify({path:dest})});
    await f.finish();
    assert.deepEqual(uploads, action === "ok" ? [[dest, path]] : []);
    assert.equal(sent.length, action === "ok" ? 1 : 0);
    if (action === "ok") assert.deepEqual(sent[0].images, [dest]);
    else assert.equal(v.text(), "看這張 " + path);
    assert.equal(v.uploading, false);
  }
});

for (const host of [fixture, remoteFixture]) test(host.name + " answers keep each question's notes and picks, ignoring repeats", async () => {
  const f = await host(), v = f.view;
  const calls = [], options = [{label:"CSV"}, {label:"JSON"}];
  const questions = [{question:"Format", options}, {question:"Fields", multiSelect:true, options}];
  v.p.askQuestions = () => questions;
  v.p.send = { ...v.p.send, answerAsk: async (_io, addr, sig, qs, answers) => {
    calls.push({ addr, sig, qs, answers });
    return { ok:true };
  }};
  Object.assign(v, {status:"blocked", askPending:true, dialog:{sig:"prompt", options:[]},
    pendingTool:{name:"AskUserQuestion", id:"ask"}, dialogAt:0});
  assert.ok(v.wantedKeys().has("alt-right") && v.wantedKeys().has("alt-2"));
  assert.ok(!v.wantedKeys().has("alt-3"));
  v.submit(f.cx);
  assert.match(v.note, /Pick an option/);
  v.setText("保留中文", f.cx);
  f.key("alt-2");
  assert.equal(v.text(), "");
  f.key("alt-2"); f.key("alt-1");
  v.setText("附日期", f.cx);
  f.key("alt-left");
  assert.equal(v.text(), "保留中文");
  f.key("alt-right");
  assert.equal(v.text(), "附日期");
  v.submit(f.cx); v.submit(f.cx);
  await f.finish();
  v.submit(f.cx); await f.finish();
  assert.deepEqual(calls, [{addr:v.addr, sig:"prompt", qs:questions,
    answers:[{picks:[1], other:"保留中文"}, {picks:[0,1], other:"附日期"}]}]);
  assert.equal(v.text(), "");
  assert.equal(v.askSubmitting, false);
});

test("Node discovery validates the login shell path, caches success only and never invokes a shell on other platforms", async () => {
  const calls = [], path = "/Users/我的 文件/.nvm/bin/node";
  let valid = false, platform = "windows";
  const node = load("nodebin.js", {window:()=>({platform}), exec:async (cmd, args) => {
    calls.push([cmd,...args]);
    if (cmd === "node") throw new Error("not on PATH");
    if (cmd === "/bin/zsh") return {code:0, stdout:"banner\n" + path + "\n"};
    if (cmd === "/bin/bash") return {code:0, stdout:"alias node=node18"};
    assert.equal(cmd, path);
    return {code:0, stdout:valid ? "v22.1.0\n" : "not installed"};
  }}, "nodeBin");
  assert.equal(await node(), null);
  assert.deepEqual(calls, [["node","--version"]]);
  platform = "macos";
  assert.equal(await node(), null);
  assert.deepEqual(calls.slice(-3), [["/bin/zsh","-lic","command -v node"],[path,"--version"],["/bin/bash","-lic","command -v node"]]);
  valid = true;
  assert.equal(await node(), path);
  const n = calls.length;
  assert.equal(await node(), path);
  assert.equal(calls.length, n);
});

test("Only single newly pasted local image paths qualify, including escaped spaces and Unicode", () => {
  const candidate = (s, platform, tokens) => pastedPath("", {text:s, tokens}, {start:s.length, end:s.length}, platform);
  assert.equal(candidate(" '/Users/demo/A B.png' ").path, "/Users/demo/A B.png");
  assert.equal(candidate("/Users/demo/A\\ B.jpg").path, "/Users/demo/A B.jpg");
  assert.equal(candidate("file:///C:/demo/%E5%9C%96.png", "windows").path, "C:/demo/圖.png");
  for (const s of ["file://host/demo/x.png", "file:///tmp/%00abc.png", "/tmp/a.jpg\n/tmp/b.jpg",
    "/review", "/image.jpg", "https://server/x.png", "@img.png", "file:/tmp/x.png", "/tmp/not.png.txt"]) {
    assert.equal(candidate(s), null);
  }
  assert.equal(candidate("/tmp/a.png", "macos", [{range:{start:0,end:10}}]), null);
  const dest = "/tmp/圖 'quote'.png", [cmd, args] = clipboardCommand("macos", "mod", dest);
  assert.equal(cmd, "osascript");
  assert.equal(args.at(-1), dest);
  assert.ok(!args.slice(0,-1).join(" ").includes(dest));
  assert.equal(clipboardCommand("linux","mod",dest), null);
});

test("Draft previews isolate same-name reattachments, failed reads and delayed writes without deleting originals", async () => {
  const path = "/work/test.png", files = new Map(), deleted = [], reads = [];
  let delay, revision = 1, release;
  const cache = new DraftPictures("/app", {
    mkdir:async () => {},
    read:async (path, upload) => {
      reads.push(upload ?? path);
      if (path.includes("broken")) return null;
      const bytes = Buffer.alloc(24);
      bytes.write("GIF89a", "ascii"); bytes.writeUInt16LE(300,6); bytes.writeUInt16LE(revision,8);
      return bytes;
    },
    writeFile:async (file, bytes) => {
      if (delay) await new Promise(done => { release = done; });
      files.set(file, bytes);
    },
    unlink:async file => { deleted.push(file); files.delete(file); },
  }, () => {});
  const a = cache.get(path, "C:/client/a.png");
  await a.ready;
  assert.equal(cache.get(path), a);
  assert.deepEqual(reads, ["C:/client/a.png"]);
  await cache.keep([]);
  revision++;
  const b = cache.get(path);
  await b.ready;
  assert.notEqual(a.rel, b.rel);
  assert.equal(b.size.h, 2);
  assert.equal(reads.at(-1), path);
  const bad = cache.get("/work/broken.png");
  await bad.ready;
  assert.ok(bad.failed);
  delay = true;
  const late = cache.get("/work/other.png");
  await turn(); await cache.keep([]);
  release(); await late.ready;
  assert.equal(files.size, 0);
  assert.equal(late.rel, undefined);
  assert.equal(deleted.length, 3);
  assert.ok(deleted.every(file => file.startsWith("/app/drafts/")));
});

test("The floating end button stops both press and click, then scrolls exactly once", () => {
  const events = [], cx = {stop_propagation: () => events.push("stop")};
  const handlers = {};
  const node = new Proxy(handlers, { get: (target, key, self) => (...args) => {
    if (key === "on_mouse_down") target.press = args[1];
    if (key === "on_click") target.click = args[0];
    return self;
  }});
  const button = load("composer.js", {LOOK, shortPath: s => s, icon: () => node, h_flex: () => node, TS: {meta: () => 12}}, "endButton");
  button({goLatest:()=>events.push("latest")}, {}, 600);
  handlers.press({},cx); handlers.click({},cx);
  assert.deepEqual(events, ["stop","stop","latest"]);
});

test("automatic dequeue draws no speculative You row and resumes on a joined prompt once", async () => {
  const f=await fixture(), v=f.view;
  f.status="working"; await f.step();
  f.submit("wait here"); await f.finish();
  f.status="done"; f.screen="not a prompt";
  for(let i=0;i<5;i++){
    await f.step();
    assert.equal(v.pending_sends.length,0);
    await f.finish();
    assert.equal(v.queue().length,1);
  }
  assert.equal(v.waitingForPrompt,true);
  assert.deepEqual(f.writes,[]);
  f.screen="─".repeat(30)+" Review ─❯\u00a0\n"+"─".repeat(40)+"  ⏵⏵ auto mode";
  await f.step(); await f.finish();
  assert.equal(v.queue().length,0);
  assert.equal(v.pending_sends.length,1);
  assert.deepEqual(f.writes,[["send","t1","wait here"]]);
  f.log.one.push(user("receipt","wait here"));
  v.dirty=true; await f.step();
  assert.equal(v.pending_sends.length,0);
});

test("rechecking a resumed session rejects a different worker before the actual paste",async()=>{
  const f=await fixture(),v=f.view;
  f.sessionOverride={workerPid:31}; await f.step();
  f.beforeGet=()=>{f.sessionOverride={workerPid:32};};
  f.submit("for 31"); await f.finish();
  assert.deepEqual(f.writes,[]);
  assert.equal(v.text(),"for 31");
});

test("The native editor owns the placeholder while IME composition is still uncommitted", async () => {
  const f = await fixture(), editor = f.view.input;
  assert.match(editor.placeholder, /^Ask .+ or press ↑ for history$/);
  f.status = "working";
  await f.step();
  assert.equal(f.view.input, editor);
  f.view.setText("繁體中文", f.cx);
  f.status = "idle";
  await f.step();
  assert.equal(f.view.input, editor);
  assert.equal(editor.value(), "繁體中文");
});
