// Exercise the Threads switch against a small in-memory Herdr window. No real terminals or layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";

const source = (p) => readFileSync(new URL("../threads/" + p, import.meta.url), "utf8");
const actions = source("shared/actions.js").replace(/^import .*$/gm, "").replace(/^export /gm, "");
const layout = () => JSON.parse(source("layouts/threads.json"));
const agent = (address, tab, focused = false) => ({ address, space: "s", tab, focused, app: address.includes("/") ? "timeline-sdk-remote" : "timeline-sdk", pane: "pane-" + address });
const terminal = a => ({ address: a.address, state: "live", report: { app: a.app }, foreground: { name: "node.exe", pid: 9271 } });
const pane = a => ({ terminal: a.address, pane: a.pane, tab: a.tab, app: a.app });
function fixture() {
  const options = {}, state = {}, tree = layout(), calls = [];
  const space = { id: "s", active: true, tabs: [{ id: "a", active: true }, { id: "b", active: false }] };
  const spaces = [space], machines = [];
  const agents = [agent("t1", "a"), agent("t2", "a", true), agent("t3", "b")];
  const panes = agents.map(pane);
  const terminals = agents.map(terminal);
  const host = {
    layout: () => tree, layoutOptions: () => options, spaces: () => spaces, machines: () => machines,
    agents: () => agents, panes: () => panes, terminals: () => terminals,
    shared: (k) => state[k], setShared: (k, v) => { state[k] = v; },
    run: (name, args) => {
      calls.push([name, args]);
      if (name === "layout.select") view.active = args.child;
      if (name === "space.select") for (const s of spaces) s.active = s.id === args.id;
      if (name === "tab.select") for (const t of spaces.find(s => s.active).tabs) t.active = t.id === args.id;
    },
  };
  const api = new Function(...Object.keys(host), actions + "\nreturn { find, toggleChat, showChat, showTerminal, chatOf, chatAgents, guardChat, jumpTo };")(...Object.values(host));
  const view = api.find(tree, "view");
  return { ...api, options, view, calls, state, agents, terminals, panes, spaces, machines,
    selectSpace: (id) => host.run("space.select", { id }), select: (id) => host.run("tab.select", { id }) };
}

function remoteFixture() {
  const w = fixture();
  const remote = { id: "dev.box/s", machine: "dev.box", tabs: [{ id: "dev.box/a", active: true }] };
  w.spaces.push(remote);
  w.machines.push({ name: "dev.box", layout: "ready" });
  for (const id of ["t1", "t2"]) {
    const a = { ...agent("dev.box/" + id, "dev.box/a", id === "t2"), space: remote.id, pane: "dev.box/pane-" + id };
    w.agents.push(a);
    w.panes.push(pane(a));
    w.terminals.push({ ...terminal(a), machine: remote.machine });
  }
  w.selectSpace(remote.id);
  w.calls.length = 0;
  return w;
}

test("the shortcut remembers the qualified SDK worker and returns focus to its SSH pane", () => {
  const w = remoteFixture();
  w.state["threads.chat"] = { a: "t1" };
  w.toggleChat();
  assert.equal(w.view.active, "timeline");
  assert.deepEqual(w.state["threads.chat"], { a: "t1", "dev.box/a": "dev.box/t2" });
  w.jumpTo("dev.box/t1");
  assert.equal(w.chatOf("dev.box/a"), "dev.box/t1");
  w.selectSpace("s"); w.guardChat();
  assert.equal(w.view.active, "timeline");
  assert.equal(w.chatOf("a"), "t1");
  w.selectSpace("dev.box/s"); w.guardChat();
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: "dev.box/pane-t1" }]);
  assert.deepEqual(w.state["threads.chat"], { a: "t1" });
});

test("SSH discovery and disconnection never fall through to the same local terminal", () => {
  const w = remoteFixture();
  w.state["threads.chat"] = { a: "t2", "dev.box/a": "dev.box/t2" };
  const remote = w.terminals.splice(3);
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("dev.box/a"), "dev.box/t2");
  w.terminals.push(...remote);
  w.guardChat();
  assert.equal(w.view.active, "timeline");
  const machine = w.machines[0];
  for (const layout of ["loading", "unavailable", "missing"]) {
    if (layout === "missing") w.machines.pop(); else machine.layout = layout;
    w.guardChat();
    assert.equal(w.view.active, "main");
    w.showChat("dev.box/t1");
    assert.equal(w.view.active, "main");
    assert.equal(w.chatOf("dev.box/a"), "dev.box/t2");
  }
  w.machines.push({ name: machine.name, layout: "ready" });
  w.guardChat();
  assert.equal(w.view.active, "timeline");
  w.machines[0].layout = "unavailable";
  w.showTerminal();
  assert.equal(w.calls.some(([action]) => action === "pane.focus"), false);
  assert.deepEqual(w.state["threads.chat"], { a: "t2" });
});

test("a stale address, conflicting SDK identity or mismatched pane cannot enter Timeline", () => {
  for (const mismatch of [
    (a, k, p) => { a.address = k.address = p.terminal = "t2"; },
    (a, k, p) => { a.address = k.address = p.terminal = "other/t2"; },
    (a, k, p) => { a.address = k.address = p.terminal = "dev.box/other/t2"; },
    (a, k, p) => { a.address = k.address = p.terminal = "dev.box/t2 extra"; },
    (a) => { a.space = "s"; },
    (a) => { a.tab = "a"; },
    (a) => { a.app = "codex"; a.program = { key: "claude" }; },
    (a, k) => { k.report = { app: "codex" }; },
    (a, k) => { k.status = { app: "codex" }; },
    (a, k, p) => { p.app = "codex"; },
    (a, k) => { k.machine = "other"; },
    (a, k) => { k.state = "exited"; },
    (a, k) => { k.foreground = { name: "/bin/bash" }; },
    (a, k, p) => { a.pane = p.pane = "pane-t2"; },
    (a, k, p) => { p.tab = "a"; },
    (a, k, p) => { p.terminal = "t2"; },
  ]) {
    const w = remoteFixture(), a = w.agents.at(-1);
    mismatch(a, w.terminals.at(-1), w.panes.at(-1));
    w.showChat(a.address, "dev.box/a");
    assert.deepEqual(w.calls, [], String(mismatch));
    w.state["threads.chat"] = { "dev.box/a": a.address };
    w.guardChat();
    assert.equal(w.view.active, "main", String(mismatch));
    assert.equal(w.chatOf("dev.box/a"), null, String(mismatch));
  }
});

test("a pane-less worker waits for its matching SSH pane before it is eligible", () => {
  const w = remoteFixture(), a = w.agents.at(-1);
  const p = w.panes.pop();
  a.pane = null;
  w.showChat(a.address);
  w.toggleChat();
  assert.deepEqual(w.calls, []);
  w.panes.push(p);
  w.toggleChat();
  assert.equal(w.chatOf("dev.box/a"), "dev.box/t2");
  assert.equal(w.view.active, "timeline");
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: p.pane }]);
});

test("Threads has a native terminal and an SDK view without the old view selector or CLI relay", () => {
  const { view } = fixture();
  const { options } = layout();
  for (const name of ["conversation_view", "chat_appearance", "usage_limits", "timeline_usage_limits"])
    assert.equal(options?.[name], undefined);
  assert.deepEqual(view.children.map(c => c.id), ["main", "timeline"]);
  assert.equal(view.active, "main");
  assert.equal(view.children[0].content.tab, "active");
  assert.deepEqual(view.children[1].content, {
    mod: "timeline-terminal-chat", props: { follow: "threads.chat", stack: "view", child: "timeline", back: "main" },
  });
  assert.equal(JSON.parse(source("keys.json"))["layout:threads"]["ctrl-shift-k"], "threads-header.chat");
});

test("the shortcut opens Timeline for the focused SDK worker and returns to the same pane", () => {
  const w = fixture();
  w.toggleChat();
  assert.equal(w.view.active, "timeline");
  assert.equal(w.chatOf("a"), "t2");
  const requests = w.calls.length;
  w.guardChat();
  assert.equal(w.calls.length, requests);
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.calls.at(-1), ["pane.focus", { pane: "pane-t2" }]);
  assert.equal(w.chatOf("a"), null);
});

test("restoring a saved tab opens Timeline once without changing the selected SDK worker", () => {
  const w = fixture();
  w.state["threads.chat"] = { a: "t1", b: "t3" };
  w.guardChat();
  w.guardChat();
  assert.deepEqual(w.calls, [["layout.select", { stack: "view", child: "timeline" }]]);
  assert.deepEqual(w.state["threads.chat"], { a: "t1", b: "t3" });
  w.showChat("t2");
  assert.equal(w.view.active, "timeline");
  assert.equal(w.chatOf("a"), "t2");
});

test("a restored tab follows its own SDK worker, not the previously shown tab", () => {
  const w = fixture();
  w.state["threads.chat"] = { a: "t1", b: "t3" };
  w.guardChat();
  w.jumpTo("t2");
  assert.equal(w.chatOf("a"), "t2");
  w.select("b");
  w.guardChat();
  assert.equal(w.view.active, "timeline");
  w.showTerminal();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { a: "t2" });
  w.select("a");
  w.guardChat();
  assert.equal(w.view.active, "timeline");
  const requests = w.calls.length;
  w.guardChat();
  assert.equal(w.calls.length, requests);
});

test("jumping to a shell leaves the conversation and does not refocus the old SDK worker", () => {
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
  assert.equal(w.view.active, "timeline");
  w.terminals[0].state = "exited";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { b: "t3" });
  w.state["threads.chat"].a = "t3";
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state["threads.chat"], { b: "t3" });
});

function headerFixture(w, tab) {
  const elements = new Map(), overlays = [], th = { id: tab };
  const currentThread = () => w.spaces.find(s => s.active)?.tabs.find(t => t.active);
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
    currentThread, theme: () => ({}), props: () => overlays.at(-1)?.props,
    openOverlay: p => overlays.push(p), closeOverlay: () => overlays.pop(),
    chatOf: w.chatOf, chatAgents: w.chatAgents, showChat: w.showChat, showTerminal: w.showTerminal,
  };
  const code = source("mods/threads-header/main.js").replace(/^import .*$/gm, "").replace("export default class", "class");
  const Header = new Function(...Object.keys(host), code + "\nreturn Header;")(...Object.values(host));
  return { header: new Header(), th, elements, overlays };
}

test("the header switch and agent picker stay on this tab and use Timeline's switch dimensions", () => {
  const w = fixture();
  const { header, th, elements, overlays } = headerFixture(w, "a");
  header.conversationSwitch({}, th);
  const button = elements.get("chat-on");
  assert.equal(button.tooltip, "Timeline (Ctrl+Shift+K)");
  assert.equal(button.w, LOOK.size.cellW);
  assert.equal(button.h, LOOK.size.cellH);
  button.on_click();
  assert.equal(w.view.active, "timeline");
  assert.equal(w.chatOf("a"), "t2");
  header.conversationSwitch({}, th);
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
  elements.get("pick-t2").on_click();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  assert.equal(w.chatOf("b"), null);
});

test("the SSH header and picker use current focus and ignore stale actions across spaces", () => {
  const w = remoteFixture(), tab = "dev.box/a";
  const { header, th, elements, overlays } = headerFixture(w, tab);
  w.agents.at(-1).focused = false;
  w.agents.at(-2).focused = true;
  header.conversationSwitch({}, th);
  // Focus can move between a render and the click. Only the remote pane is focused now.
  w.agents.at(-2).focused = false;
  w.panes.at(-1).focused = true;
  elements.get("chat-on").on_click();
  assert.equal(w.chatOf(tab), "dev.box/t2");
  header.conversationSwitch({}, th);
  elements.get("chat-pick").on_click();
  assert.equal(overlays[0].props.tab, tab);
  header.picker();
  assert.equal(elements.has("pick-t1"), false);
  elements.get("pick-dev.box/t1").on_click();
  assert.equal(w.chatOf(tab), "dev.box/t1");

  w.selectSpace("s"); w.guardChat();
  const count = w.calls.length;
  elements.get("pick-dev.box/t2").on_click();
  elements.get("chat-on").on_click();
  elements.get("chat-off").on_click();
  assert.equal(w.calls.length, count);
  assert.deepEqual(w.state["threads.chat"], { [tab]: "dev.box/t1" });

  w.selectSpace("dev.box/s"); w.guardChat();
  w.machines[0].layout = "unavailable";
  assert.equal(header.conversationSwitch({}, th), null);
  elements.get("pick-dev.box/t2").on_click();
  assert.equal(w.chatOf(tab), "dev.box/t1");
  w.guardChat();
  assert.equal(w.view.active, "main");
});

test("a kept SDK tab whose foreground is now a shell releases its choice for the next agent", () => {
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

test("a focused CLI without an OSC app never opens Timeline, even with an SDK sibling", () => {
  const w = fixture();
  w.agents[1].app = null;
  w.agents[1].program = { key: "claude" };
  w.toggleChat();
  assert.equal(w.chatOf("a"), null);
  assert.deepEqual(w.calls, []);
});

test("switching views leaves the Timeline queue untouched", () => {
  const w = fixture();
  w.state["timeline-terminal-chat.queue"] = { t2: ["timeline"] };
  const before = structuredClone(w.state);
  w.guardChat();
  assert.equal(w.view.active, "main");
  assert.deepEqual(w.state, before);
  w.toggleChat();
  assert.equal(w.view.active, "timeline");
  w.guardChat();
  w.toggleChat();
  assert.deepEqual(w.state, { ...before, "threads.chat": {} });
  assert.ok(w.calls.every(([name]) => name === "layout.select" || name === "pane.focus"));
});

test("retired Agent Chat settings cannot override an SDK tab or a manual terminal switch", () => {
  const w = fixture();
  w.showChat("t1");
  w.state["terminal-chat.queue"] = { t1: ["old"] };
  w.state["timeline-terminal-chat.queue"] = { t1: ["new"] };
  const state = structuredClone(w.state);
  w.options.conversation_view = "chat";
  w.guardChat();
  assert.equal(w.view.active, "timeline");
  const { header, th, elements } = headerFixture(w, "a");
  header.conversationSwitch({}, th);
  assert.equal(elements.get("chat-on").tooltip, "Timeline (Ctrl+Shift+K)");
  assert.deepEqual(w.state, state);
  w.toggleChat();
  w.guardChat();
  assert.equal(w.view.active, "main");
  w.toggleChat();
  assert.equal(w.view.active, "timeline");
  assert.equal(w.chatOf("a"), "t2");
  assert.ok(w.calls.every(([k]) => k === "layout.select" || k === "pane.focus"));
});

for (const remote of [false, true]) for (const previous of ["main", "timeline", "chat"])
  test((remote ? "SSH" : "local") + " Claude CLI stays native after upgrade from " + previous, () => {
    const w = remote ? remoteFixture() : fixture();
    const tab = remote ? "dev.box/a" : "a";
    const address = remote ? "dev.box/t2" : "t2";
    w.options.conversation_view = previous;
    w.view.active = previous;
    const { header, th, elements } = headerFixture(w, tab);
    header.conversationSwitch({}, th);
    const staleClick = elements.get("chat-on").on_click;
    w.state["threads.chat"] = { [tab]: address, b: "t3" };
    w.state["terminal-chat.queue"] = { [address]: ["untouched"] };
    for (const a of w.agents.filter(x => x.tab === tab)) {
      a.app = "claude-code";
      w.panes.find(p => p.terminal === a.address).app = a.app;
      const term = w.terminals.find(k => k.address === a.address);
      term.report.app = a.app;
      term.foreground.name = "claude.exe";
    }
    assert.equal(header.conversationSwitch({}, th), null);
    w.guardChat();
    staleClick();
    w.toggleChat();
    w.showChat(address, tab);
    w.guardChat();
    assert.equal(w.view.active, "main");
    assert.deepEqual(w.state["threads.chat"], { b: "t3" });
    assert.deepEqual(w.state["terminal-chat.queue"], { [address]: ["untouched"] });
    assert.deepEqual(w.calls, previous === "main" ? [] : [["layout.select", { stack: "view", child: "main" }]]);
  });

test("a focused native pane beats a stale SDK agent focus during discovery", () => {
  const w = fixture();
  w.panes.push({ tab: "a", terminal: "t4", pane: "p4", focused: true, app: "claude-code" });
  w.toggleChat();
  assert.deepEqual(w.chatAgents("a"), []);
  assert.deepEqual(w.calls, []);
});

for (const choice of ["timeline", "chat"]) test(choice + " hides the switch on unsupported programs", () => {
  const w = fixture();
  w.options.conversation_view = choice;
  w.toggleChat();
  for (const a of w.agents) a.app = "codex";
  w.guardChat();
  const { header, th } = headerFixture(w, "a");
  assert.equal(header.conversationSwitch({}, th), null);
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
});

test("a focused unsupported agent does not redirect the shortcut to its SDK sibling", () => {
  const w = fixture();
  w.agents[1].app = "other-agent";
  w.toggleChat();
  assert.equal(w.view.active, "main");
  assert.equal(w.chatOf("a"), null);
  w.agents[1].focused = false;
  w.agents[0].focused = true;
  w.toggleChat();
  assert.equal(w.chatOf("a"), "t1");
});

function remoteSDKFixture() {
  const w = remoteFixture(), a = w.agents.at(-1), p = w.panes.at(-1), k = w.terminals.at(-1);
  a.app = p.app = "timeline-sdk-remote";
  Object.assign(k, { report: { app: a.app }, foreground: { name: "node.exe", pid: 200 } });
  w.showChat(a.address);
  assert.equal(w.view.active, "timeline");
  return { w, a, k, p };
}

test("SSH reconnect retains the selected SDK terminal until the agent and pane snapshots both arrive", () => {
  for (const missing of ["agent", "pane", "both", "pane-app"]) {
    const { w, a, p } = remoteSDKFixture();
    w.machines[0].layout = "unavailable";
    w.guardChat();
    w.machines[0].layout = "ready";
    p.focused = true;
    if (missing === "agent" || missing === "both") w.agents.pop();
    if (missing === "pane" || missing === "both") w.panes.pop();
    if (missing === "pane-app") p.app = null;
    w.guardChat();
    assert.equal(w.view.active, "main", missing);
    assert.equal(w.chatOf(a.tab), a.address, missing);
    if (missing !== "both") assert.deepEqual(w.chatAgents(a.tab), [], missing);
    if (!w.agents.includes(a)) w.agents.push(a);
    if (!w.panes.includes(p)) w.panes.push(p);
    p.app = a.app;
    w.guardChat();
    assert.equal(w.view.active, "timeline", missing);
    assert.equal(w.chatOf(a.tab), a.address, missing);
  }
});

test("a partially loaded SDK tab cannot retain a conflicting remote identity", () => {
  for (const change of [
    ({w, k}) => { w.agents.pop(); k.machine = "other"; },
    ({w, k}) => { w.panes.pop(); k.foreground.pid = 0; },
    ({w, k}) => { w.agents.pop(); k.status = { app: "codex" }; },
    ({w, p}) => { w.agents.pop(); p.app = "claude-code"; },
    ({w, p}) => { w.agents.pop(); p.tab = "dev.box/b"; },
    ({w, a}) => { w.panes.pop(); a.space = "dev.box/other"; },
    ({w, a}) => { w.panes.pop(); a.app = "timeline-sdk"; },
    ({w, a}) => { w.panes.pop(); a.pane = "dev.box/pane-t1"; },
  ]) {
    const f = remoteSDKFixture();
    change(f);
    f.w.guardChat();
    assert.equal(f.w.view.active, "main", String(change));
    assert.equal(f.w.chatOf("dev.box/a"), null, String(change));
  }
});

test("SDK tabs require matching transport, Timeline, the worker PID and agreeing terminal, agent and pane identities", () => {
  const w = fixture();
  const sdk = "timeline-sdk";
  w.agents[1].app = sdk;
  w.panes[1].app = sdk;
  Object.assign(w.terminals[1], { report: { app: sdk }, foreground: { name: "node.EXE", pid: 200 } });
  assert.ok(w.chatAgents("a").some(a => a.address === "t2"));
  w.options.conversation_view = "chat";
  assert.ok(w.chatAgents("a").some(a => a.address === "t2"));
  w.options.conversation_view = "timeline";
  w.terminals[1].foreground.pid = null;
  assert.equal(w.chatAgents("a").length, 0);
  w.terminals[1].foreground.pid = 200;
  w.panes[1].app = "claude-code";
  assert.equal(w.chatAgents("a").length, 0);
  w.panes[1].app = sdk;
  w.terminals[1].status = { app: "claude-code" };
  assert.equal(w.chatAgents("a").length, 0);
  const ssh = remoteFixture();
  ssh.agents.at(-1).app = ssh.panes.at(-1).app = sdk;
  Object.assign(ssh.terminals.at(-1), { report: { app: sdk }, foreground: { name: "node", pid: 200 } });
  assert.equal(ssh.chatAgents("dev.box/a").length, 0);
  ssh.agents.at(-1).app = ssh.panes.at(-1).app = ssh.terminals.at(-1).report.app = "timeline-sdk-remote";
  assert.ok(ssh.chatAgents("dev.box/a").some(a => a.address === "dev.box/t2"));
  ssh.agents.at(-1).app = sdk;
  assert.equal(ssh.chatAgents("dev.box/a").length, 0);
});
