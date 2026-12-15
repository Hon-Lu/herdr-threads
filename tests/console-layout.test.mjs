// Exercise the Threads switch against a small in-memory Herdr window. No real terminals or layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LOOK } from "../threads/mods/agent-console/look.js";

const source = (p) => readFileSync(new URL("../threads/" + p, import.meta.url), "utf8");
const actions = source("shared/actions.js").replace(/^import .*$/gm, "").replace(/^export /gm, "");
const layout = () => JSON.parse(source("layouts/threads.json"));
const agent = (address, tab, focused = false) => ({ address, tab, focused, app: "claude-code", pane: "pane-" + address });
function fixture() {
  const state = {}, tree = layout(), calls = [];
  const space = { active: true, tabs: [{ id: "a", active: true }, { id: "b", active: false }] };
  const agents = [agent("t1", "a"), agent("t2", "a", true), agent("t3", "b")];
  const panes = agents.map((a) => ({ terminal: a.address, pane: a.pane, tab: a.tab }));
  const terminals = agents.map((a) => ({ address: a.address, state: "live" }));
  const host = {
    layout: () => tree, spaces: () => [space],
    agents: () => agents, panes: () => panes, terminals: () => terminals,
    shared: (k) => state[k], setShared: (k, v) => { state[k] = v; },
    run: (name, args) => {
      calls.push([name, args]);
      if (name === "layout.select") view.active = args.child;
      if (name === "tab.select") for (const t of space.tabs) t.active = t.id === args.id;
    },
  };
  const api = new Function(...Object.keys(host), actions + "\nreturn { find, toggleChat, showChat, showTerminal, chatOf, isChatAgent, guardChat, jumpTo };")(...Object.values(host));
  const view = api.find(tree, "view");
  return { ...api, view, calls, state, agents, terminals, panes, select: (id) => host.run("tab.select", { id }) };
}

test("Threads has a terminal and Agent Console plus the opt-in usage relay", () => {
  const { view } = fixture();
  const { options } = layout();
  assert.equal(Object.hasOwn(options, "conversation_view"), false);
  assert.equal(Object.hasOwn(options, "chat_appearance"), false);
  assert.equal(options.usage_limits.kind, "switch");
  assert.equal(options.usage_limits.label, "Usage limits in Agent Console");
  assert.equal(options.usage_limits.default, false);
  assert.deepEqual(view.children.map(c => c.id), ["main", "console"]);
  assert.equal(view.active, "main");
  assert.equal(view.children[0].content.tab, "active");
  assert.deepEqual(view.children[1].content, {
    mod: "agent-console", props: { follow: "threads.chat", stack: "view", child: "console", back: "main" },
  });
  assert.equal(JSON.parse(source("keys.json"))["layout:threads"]["ctrl-shift-k"], "threads-header.chat");
});

test("the shortcut opens Agent Console for the focused Claude and returns to the same pane", () => {
  const w = fixture();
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

test("restoring a saved tab opens Console once without changing the selected Claude", () => {
  const w = fixture();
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

test("the header switch and agent picker stay on this tab and use Console's switch dimensions", () => {
  const w = fixture(), elements = new Map(), overlays = [];
  const th = { id: "a", agents: w.agents.filter(a => a.tab === "a") };
  let current = th;
  const element = () => {
    const props = {};
    return new Proxy(props, { get: (target, key, api) => (...args) => {
      if (key === "when") { if (args[0]) args[1](api); }
      else {
        target[key] = args[0];
        if (key === "id") elements.set(args[0], target);
      }
      return api;
    } });
  };
  const host = {
    LOOK, View: class {}, div: element, h_flex: element, svg: element, ICON: name => name,
    icon: element, programIcon: element, agentTitle: a => a.address,
    threads: () => [th], currentThread: () => current, theme: () => ({}), props: () => overlays.at(-1)?.props,
    openOverlay: p => overlays.push(p), closeOverlay: () => overlays.pop(),
    chatOf: w.chatOf, isChatAgent: w.isChatAgent, showChat: w.showChat, showTerminal: w.showTerminal,
  };
  const code = source("mods/threads-header/main.js").replace(/^import .*$/gm, "").replace("export default class", "class");
  const Header = new Function(...Object.keys(host), code + "\nreturn Header;")(...Object.values(host));
  const header = new Header();
  header.consoleSwitch({}, th);
  const button = elements.get("chat-on");
  assert.equal(button.tooltip, "Agent Console (Ctrl+Shift+K)");
  assert.equal(button.w, LOOK.size.cellW);
  assert.equal(button.h, LOOK.size.cellH);
  button.on_click();
  assert.equal(w.view.active, "console");
  assert.equal(w.chatOf("a"), "t2");
  header.consoleSwitch({}, th);
  elements.get("chat-pick").on_click();
  assert.equal(overlays[0].props.tab, "a");
  header.picker();
  assert.equal(elements.has("pick-t3"), false);
  elements.get("pick-t1").on_click();
  assert.equal(w.chatOf("a"), "t1");
  assert.equal(w.chatOf("b"), null);
  elements.get("chat-off").on_click();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: "pane-t1" }]);
  // A delayed picker click must not retarget a different tab after switching.
  w.select("b");
  current = { id: "b" };
  elements.get("pick-t2").on_click();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  assert.equal(w.chatOf("b"), null);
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

test("switching views leaves the Agent Console queue untouched", () => {
  const w = fixture();
  w.state["agent-console.queue"] = { t2: ["console"] };
  const before = structuredClone(w.state);
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state, before);
  w.toggleChat();
  assert.equal(w.view.active, "console");
  w.guardChat();
  w.toggleChat();
  assert.deepEqual(w.state, { ...before, "threads.chat": {} });
  assert.ok(w.calls.every(([name]) => name === "layout.select" || name === "pane.focus"));
});
