// Exercise the Threads switch against a small in-memory Herdr window. No real terminals or layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (p) => readFileSync(new URL("../threads/" + p, import.meta.url), "utf8");
const actions = source("shared/actions.js").replace(/^import .*$/gm, "").replace(/^export /gm, "");
const layout = () => JSON.parse(source("layouts/threads.json"));
const agent = (address, tab, focused = false) => ({ address, tab, focused, app: "claude-code", pane: "pane-" + address });
function fixture() {
  const state = {}, options = {}, tree = layout(), calls = [];
  const space = { active: true, tabs: [{ id: "a", active: true }, { id: "b", active: false }] };
  const agents = [agent("t1", "a"), agent("t2", "a", true), agent("t3", "b")];
  const panes = agents.map((a) => ({ terminal: a.address, pane: a.pane, tab: a.tab }));
  const terminals = agents.map((a) => ({ address: a.address, state: "live" }));
  const host = {
    layout: () => tree, layoutOptions: () => options, spaces: () => [space],
    agents: () => agents, panes: () => panes, terminals: () => terminals,
    shared: (k) => state[k], setShared: (k, v) => { state[k] = v; },
    run: (name, args) => {
      calls.push([name, args]);
      if (name === "layout.select") view.active = args.child;
      if (name === "tab.select") for (const t of space.tabs) t.active = t.id === args.id;
    },
  };
  const api = new Function(...Object.keys(host), actions + "\nreturn { find, toggleChat, showChat, showTerminal, chatOf, chatView, guardChat, jumpTo };")(...Object.values(host));
  const view = api.find(tree, "view");
  return { ...api, view, calls, state, options, agents, terminals, panes, select: (id) => host.run("tab.select", { id }) };
}

test("Threads exposes Agent Console without the retired view or classic appearance preferences", () => {
  const { view } = fixture();
  const { options } = layout();
  assert.equal(Object.hasOwn(options, "conversation_view"), false);
  assert.equal(Object.hasOwn(options, "chat_appearance"), false);
  assert.equal(options.usage_limits.default, false);
  for (const [id, mod] of [["console", "agent-console"], ["chat", "terminal-chat"]]) {
    const node = view.children.find((c) => c.id === id);
    assert.equal(node.content.mod, mod);
    assert.deepEqual(node.content.props, { follow: "threads.chat", stack: "view", child: id, back: "main" });
  }
  assert.equal(JSON.parse(source("keys.json"))["layout:threads"]["ctrl-shift-k"], "threads-header.chat");
});

test("the header and shortcut ignore saved classic preferences and return to the same pane", () => {
  const w = fixture();
  w.options.conversation_view = "terminal-chat";
  w.options.chat_appearance = "terminal";
  assert.equal(w.chatView(), "console");
  w.toggleChat();
  assert.equal(w.view.active, "console");
  assert.equal(w.chatOf("a"), "t2");
  const requests = w.calls.length;
  w.guardChat();
  assert.equal(w.calls.length, requests);
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: "pane-t2" }]);
  assert.equal(w.chatOf("a"), null);
});

test("a restored classic stack migrates to Console without changing the selected Claude", () => {
  const w = fixture();
  w.view.active = "chat";
  w.options.conversation_view = "terminal-chat";
  w.state["threads.chat"] = { a: "t1", b: "t3" };
  w.guardChat();
  w.guardChat();
  assert.deepEqual(w.calls, [["layout.select", { stack: "view", child: "console" }]]);
  assert.deepEqual(w.state["threads.chat"], { a: "t1", b: "t3" });
  w.showChat("t2");
  assert.equal(w.view.active, "console");
  assert.equal(w.chatOf("a"), "t2");
});

test("a restored tab follows its own Claude, not the previously shown tab", () => {
  const w = fixture();
  w.state["threads.chat"] = { a: "t1", b: "t3" };
  w.guardChat();
  w.jumpTo("t2");
  assert.equal(w.chatOf("a"), "t2");
  w.select("b");
  w.guardChat();
  assert.equal(w.view.active, "console");
  w.showTerminal();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { a: "t2" });
  w.select("a");
  w.guardChat();
  assert.equal(w.view.active, "console");
  const requests = w.calls.length;
  w.guardChat();
  assert.equal(w.calls.length, requests);
});

test("jumping to a shell leaves the conversation and does not refocus the old Claude", () => {
  const w = fixture();
  w.showChat("t2");
  w.panes.push({ tab: "a", pane: "sh", terminal: "t4" });
  w.jumpTo("t4");
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  assert.deepEqual(w.calls.filter(([name]) => name === "pane.focus"), [["pane.focus", { pane: "sh" }]]);
});

test("unsupported agents and stale picker actions cannot route to another tab or machine", () => {
  const w = fixture();
  w.agents.splice(0, 2, agent("remote/t4", "a"), { ...agent("t5", "a"), app: "codex", program: { key: "claude" } });
  w.toggleChat();
  w.showChat("t3", "a");
  w.showChat("remote/t4", "a");
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  assert.deepEqual(w.calls, []);
});

test("a tab restored before terminal discovery waits, but a closed or moved terminal is discarded", () => {
  const w = fixture();
  w.state["threads.chat"] = { a: "t1", b: "t3" };
  const saved = w.terminals.splice(0);
  w.guardChat();
  assert.equal(w.chatOf("a"), "t1");
  w.terminals.push(...saved);
  w.guardChat();
  assert.equal(w.view.active, "console");
  w.terminals[0].state = "exited";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { b: "t3" });
  w.state["threads.chat"].a = "t3";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { b: "t3" });
});

test("a layout from before Console still uses Chat", () => {
  const w = fixture();
  w.view.children = w.view.children.filter((x) => x.id !== "console");
  w.options.conversation_view = "agent-console";
  assert.equal(w.chatView(), "chat");
  w.toggleChat();
  w.guardChat();
  assert.equal(w.view.active, "chat");
  assert.equal(w.chatOf("a"), "t2");
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: "pane-t2" }]);
});

test("a kept CLI whose foreground is now a shell releases its choice for the next agent", () => {
  const w = fixture();
  w.showChat("t2");
  w.agents.splice(1, 1);
  w.terminals[1].foreground = { name: "pwsh.exe" };
  w.terminals[1].program = { key: "claude" };
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  w.toggleChat();
  assert.equal(w.chatOf("a"), "t1");
});

test("a focused local program without an OSC app is eligible, a remote or Codex one is not", () => {
  const w = fixture();
  w.agents[1].app = null;
  w.agents[1].program = { key: "claude" };
  w.toggleChat();
  assert.equal(w.chatOf("a"), "t2");
  w.agents[1].app = "codex";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
});

test("stale preferences never open a conversation or transfer queued messages between views", () => {
  const w = fixture();
  w.state["agent-console.queue"] = { t2: ["console"] };
  w.state["terminal-chat.queue"] = { t2: ["chat"] };
  const before = structuredClone(w.state);
  w.options.conversation_view = "terminal-chat";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state, before);
  w.toggleChat();
  assert.equal(w.view.active, "console");
  w.options.conversation_view = "agent-console";
  w.guardChat();
  w.toggleChat();
  assert.deepEqual(w.state, { ...before, "threads.chat": {} });
  assert.ok(w.calls.every(([name]) => name === "layout.select" || name === "pane.focus"));
});
