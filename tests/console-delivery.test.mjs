// node tests/console-delivery.test.mjs
// Exercise the real Timeline delivery loop and Claude adapter without a terminal or GPUI.
// Each read of the screen, arrival of a record and completion of hc send can happen independently.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { Activity } from "../threads/mods/timeline-terminal-chat/activity.js";
import * as menus from "../threads/mods/timeline-terminal-chat/menus.js";
import * as content from "../threads/mods/timeline-terminal-chat/content.js";
import * as sent from "../threads/mods/timeline-terminal-chat/sent.js";
import * as send from "../threads/mods/timeline-terminal-chat/providers/claude/send.js";
import * as screen from "../threads/mods/timeline-terminal-chat/providers/claude/live.js";
import { buildTimeline, isClaude, modelLabel } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { opensInTerminal } from "../threads/mods/timeline-terminal-chat/providers/claude/catalog.js";
import { wantedKeys } from "../threads/mods/timeline-terminal-chat/keys.js";

const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/main.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace("export default class", "class");
const prompt = (text) => "─".repeat(40) + "\n❯ " + text + "\n" + "─".repeat(40);
const user = (uuid, content) => ({ type: "user", uuid, message: { content } });
const skill = user("c", "<command-name>/plugin:run</command-name>");
const reply = { type: "assistant", uuid: "r", message: { content: [{ type: "text", text: "OK" }] } };
const interrupted = user("i", "[Request interrupted by user]");
const turn = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { resolve, promise };
}

function fixture() {
  const tasks = [], events = [], store = new Map();
  const f = { events, status: "idle", screen: prompt(""), arrived: [], text: "", session: "one" };
  const terminal = () => ({
    address: "t1", state: "live", status: { state: f.status, app: "claude-code" },
    foreground: { name: "claude.exe", pid: 19, cwd: "C:/demo" },
  });
  const registration = () => ({ id: f.session, pid: 19, cwd: "C:/demo", dir: "dir", path: f.session });
  const provider = {
    name: "Claude", send, screen, commands: { opensInTerminal }, buildTimeline, modelLabel,
    findSession: async () => registration(),
    Log: class {
      constructor(path) { this.path = path; this.records = []; this.prepended = this.end = this.size = 0; }
      async more() {
        if (f.failRead) throw new Error("log temporarily unavailable");
        if (!f.arrived.length) return false;
        this.records.push(...f.arrived.splice(0)); this.end = this.size = this.records.length;
        return true;
      }
    },
  };
  const cx = {
    stop_propagation() {}, notify() {}, timer: { after() {} },
    spawn(fn) { tasks.push(fn(cx)); },
    sleep(ms) { return ms === 900 ? f.probe?.promise : Promise.resolve(); },
  };
  const host = {
    layout: () => null, findNode: () => null,
    Activity, ...sent, ...menus, ...content, wantedKeys, View: class {}, Diagrams: class {}, appHome: () => "", exec() {},
    home: () => "C:/Users/a", window: () => ({ platform: "windows" }),
    terminals: () => [terminal()], agents: () => [], activeTab: () => "tab1",
    panes: () => [{ mod: "timeline-terminal-chat", pane: "p1", tab: "tab1" }],
    shared: (k) => store.get(k), setShared: (k, v) => store.set(k, v),
    providerOf: (...sources) => sources.some(isClaude) ? provider : null,
    hc: async (args) => {
      events.push(args.join(" "));
      if (args[0] === "get") {
        await f.get?.promise;
        return { code: 0, stdout: JSON.stringify(terminal()) };
      }
      if (args[0] === "read") return { code: 0, stdout: f.screens?.shift() ?? f.screen };
      if (args[0] === "send") { await f.paste?.promise; return { code: f.fail ? 1 : 0 }; }
      return { code: 0 };
    },
  };
  const Console = new Function(...Object.keys(host), source + "\nreturn TimelineTerminalChat;")(...Object.values(host));
  const view = new Console();
  view.reset(null);
  Object.assign(view, {
    where: { terminal: "t1", pane: "p1" }, p: provider,
    scanDisk() {}, focusInput() {}, text: () => f.text,
    setText(text, _cx, images) { f.text = text; this.images = images; },
    snapshot: () => ({ content: { text: f.text, tokens: [] } }),
  });
  f.reopen = () => {
    view.bindSource("t1", registration(), null, cx);
    view.status = f.status;
    view.rebuild(cx);
    assert.ok(view.sourceReady());
  };
  f.reopen();
  f.step = async (status, text = "", ...records) => {
    f.status = status; f.screen = prompt(text); f.arrived.push(...records);
    view.screenAt = 0;
    await view.step(cx);
    await turn();
  };
  f.finish = async () => { while (tasks.length) await tasks.shift(); };
  f.esc = () => view.keyDown({ key: "escape" }, cx);
  return Object.assign(f, { view, cx });
}

test("Esc before a command enters its adapter produces no terminal traffic", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  f.esc();
  await f.finish();
  assert.equal(f.text, "/run");
  assert.deepEqual(f.events, []);
});

test("A stale idle sample before compact starts cannot discard its eventual receipt", async () => {
  const f = fixture();
  f.view.sendCommand("/compact", f.cx);
  await f.finish();
  await f.step("idle"); // A stale status sample may arrive ahead of the spinner.
  await f.step("working", "Press up to edit queued messages");
  assert.equal(f.view.pending_sends[0].state, "running");
  await f.step("idle", "", user("cmd", "<command-name>/compact</command-name>"), { type: "system", subtype: "compact_boundary" });
  assert.equal(f.view.pending_sends.length, 0);
  assert.equal(f.view.rows.at(-1).kind, "divider");
});

test("Hiding a pane never drains the source queue into a different session", async () => {
  const f = fixture();
  f.view.setQueue(["one", "two"]);
  f.view.stop();
  f.session = "two";
  f.view.paused = false;
  await f.step("idle");
  await f.finish();
  assert.deepEqual(f.view.queue(), []);
  assert.ok(!f.events.some(e => e.startsWith("send")));
  f.session = "one";
  await f.step("working");
  assert.deepEqual(f.view.queue().map(m => m.text), ["one", "two"]);
});

test("immediate interrupt, original skill text restored, no duplicate Esc", async () => {
  const f = fixture();
  f.paste = deferred(); f.probe = deferred();
  f.view.sendCommand("/run", f.cx);
  await turn();
  assert.ok(f.events.includes("send t1 /run"));
  f.status = "working";
  assert.equal(f.esc(), true);
  await turn();
  assert.ok(f.events.includes("interrupt --json --timeout 2 t1"), "Esc reached the terminal before hc send resolved");
  f.paste.resolve();
  await turn();
  assert.equal(f.view.sending, false, "unknown-command probe does not block the lane");
  f.text = "still editing";
  await f.step("idle", "/plugin:run", skill);
  assert.equal(f.text, "/run\nstill editing");
  assert.deepEqual(f.view.rows, []);
  assert.deepEqual(f.events.filter((e) => e.startsWith("keys")), ["keys t1 ctrl+c"]);
  assert.equal(f.esc(), false, "a second Esc must not open terminal rewind");
  f.probe.resolve();
  await f.finish();
});

for (const ending of [reply, interrupted]) test("fresh transcript prevents withdrawing a command after " + ending.uuid, async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  await f.step("working", "", skill);
  // The watch has not fired. The response appears only in the read after the prompt was seen.
  f.view.dirty = false;
  f.view.status = "idle";
  await f.step("idle", "Try another step", ending);
  assert.equal(f.view.rows[0].kind, "command");
  assert.equal(f.events.includes("keys t1 ctrl+c"), false);
  assert.equal(f.text, "");
  assert.equal(f.view.activeSend(), null);
});

test("inconclusive delivery persists until dismissed and never consumes a new send", async () => {
  const f = fixture();
  f.view.sendNow({ text: "in doubt", images: [] }, f.cx, false);
  await f.finish();
  const pending = f.view.pending_sends[0];
  await f.step("idle");
  assert.equal(pending.state, "unconfirmed");
  assert.equal(f.esc(), true, "remember cancellation through a stale idle sample");
  await f.finish();
  assert.ok(!f.events.some(e => /^(interrupt|keys)/.test(e)), "do not type into an idle terminal");
  f.view.sendNow({ text: "next", images: [] }, f.cx, false);
  await f.finish();
  await f.step("working", "", user("two", "next"));
  assert.deepEqual(f.view.pending_sends, [pending], "a later send has its own receipt");
  assert.ok(!f.events.some(e => /^(interrupt|keys)/.test(e)), "no stop can follow a later send");
  // Check terminal and Dismiss are now independent native buttons.
  f.view.dismissPending(pending, f.cx);
  assert.deepEqual(f.view.pending_sends, []);
});

test("a failed log read cannot trigger a destructive key", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  await f.step("working", "", skill);
  f.failRead = true;
  await f.step("idle", "suggestion");
  assert.equal(f.text, "");
  assert.ok(f.view.readError);
  f.failRead = false;
  await f.step("done", "suggestion", reply);
  assert.equal(f.view.readError, null);
  assert.ok(!f.events.includes("keys t1 ctrl+c"));
});

test("failed slash command restores the draft without an orphaned spinner", async () => {
  const f = fixture();
  f.fail = true;
  f.view.sendCommand("/compact", f.cx);
  await f.finish();
  assert.equal(f.text, "/compact");
  assert.equal(f.view.pending_sends.length, 0);
});

test("a prompt edited during a take-back is never cleared on retry", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  await f.step("working", "", skill);
  f.screens = [prompt("/plugin:run"), prompt("fresh draft")];
  await f.step("idle", "fresh draft");
  await f.step("idle", "fresh draft");
  assert.equal(f.text, "");
  assert.ok(!f.events.includes("keys t1 ctrl+c"));
});

test("repeated Esc before the next screen never opens rewind", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  f.esc();
  await f.finish();
  f.esc();
  await f.finish();
  assert.deepEqual(f.events.filter((e) => e.startsWith("keys")), ["keys t1 esc"]);
});

test("queued command waits for the question and takes the normal delivery path", async () => {
  const f = fixture();
  await f.step("working");
  f.view.sendCommand("/compact", f.cx);
  assert.deepEqual(f.view.queue(), [{ text: "/compact", images: [] }]);
  await f.step("blocked");
  assert.ok(!f.events.some((c) => c.startsWith("send")));
  await f.step("idle");
  await f.finish();
  assert.deepEqual(f.events.filter((c) => c.startsWith("send")), ["send t1 /compact"]);
  assert.equal(f.view.pending_sends[0].submitted, true);
});

test("reopening Timeline reads missed messages and reattaches the watch", async () => {
  const f = fixture();
  f.view.stop();
  f.view.loop = true;
  f.view.paused = false; // The first poll after showing the same session.
  f.view.dirty = false;
  f.view.watch = () => { f.view.watching = "dir"; };
  await f.step("idle", "", user("outside", "sent while Console was hidden"));
  assert.equal(f.view.watching, "dir");
  assert.equal(f.view.rows.at(-1)?.text, "sent while Console was hidden");
});

test("terminal switch during stop preflight discards the key", async () => {
  const f = fixture();
  f.get = deferred();
  f.view.status = f.status = "working";
  f.esc();
  await turn();
  f.view.where.terminal = "t2";
  f.view.reset("t2");
  f.get.resolve();
  await f.finish();
  assert.ok(!f.events.some((e) => /^(interrupt|keys)/.test(e)));
});

test("no pending Esc pressed into an unseen model confirmation", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  f.screen = readFileSync(new URL("./fixtures/console/screen-switch-model.txt", import.meta.url), "utf8");
  f.esc();
  await f.finish();
  assert.ok(!f.events.some((e) => /^(interrupt|keys)/.test(e)));
});

test("sending during initial history load waits for the cursor", async () => {
  const f = fixture();
  f.view.loading = true;
  f.view.sendCommand("/compact", f.cx);
  await f.finish();
  assert.deepEqual(f.events, [], "must not match the new message with a prompt from old history");
  f.view.loading = false;
  await f.step("idle", "", user("previous", "an older prompt"));
  await f.finish();
  assert.equal(f.view.pending_sends[0].position, 1);
});

test("switching tabs during preflight keeps the unsent draft on its own tab", async () => {
  const f = fixture();
  f.get = deferred();
  f.view.sendCommand("/run", f.cx);
  await turn();
  f.view.keepDraft();
  f.view.reset("t2");
  f.get.resolve();
  await f.finish();
  f.reopen();
  assert.equal(f.text, "/run");
  assert.ok(!f.events.some((e) => e.startsWith("send")));
});

test("a rejected adapter promise leaves no stranded job", async () => {
  const f = fixture();
  f.view.p.send = { ...send, sendCommand: async () => { throw new Error("adapter failed"); } };
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  assert.equal(f.text, "/run");
  assert.equal(f.view.sendJob, null);
  assert.equal(f.view.pending_sends.length, 0);
});

test("a late command receipt retires its unconfirmed bubble", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  await f.step("idle");
  f.view.dirty = true;
  await f.step("idle", "", skill);
  assert.equal(f.view.pending_sends.length, 0);
  assert.equal(f.esc(), false, "late receipts do not keep Esc bound on an idle terminal");
});

test("pictures survive an attempted text-only permission reply", async () => {
  const f = fixture();
  f.view.status = "blocked"; f.view.dialog = { sig: "x" }; f.view.dialogKind = "permission";
  f.view.images = ["picture.png"]; f.text = "[Image 1]";
  f.view.submit(f.cx);
  assert.deepEqual(f.view.images, ["picture.png"]);
  assert.equal(f.view.pending_sends.length, 0);
});

test("/clear starts a new conversation without retaining an old delivery", async () => {
  const f = fixture();
  f.view.sendCommand("/clear", f.cx);
  await f.finish();
  f.session = "two";
  await f.step("idle");
  assert.equal(f.view.pending_sends.length, 0);
  assert.equal(f.view.sess.id, "two");
  assert.equal(f.esc(), false);
});

test("terminal-only command switches only after successful dispatch", async () => {
  const f = fixture();
  f.get = deferred(); f.paste = deferred();
  let shown = false;
  f.view.toTerminal = () => { shown = true; };
  f.view.sendCommand("/resume", f.cx);
  await turn();
  assert.equal(shown, false, "a slow preflight cannot switch the tab");
  f.get.resolve();
  await turn();
  assert.ok(f.events.includes("send t1 /resume"));
  assert.equal(shown, false, "a dispatch awaiting confirmation stays here");
  f.paste.resolve();
  await f.finish();
  assert.ok(shown);
});

test("a recorded, returned skill after immediate Esc is restored before status arrives", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  f.esc();
  await f.finish();
  await f.step("idle", "/plugin:run", skill);
  assert.equal(f.text, "/run", "Esc can finish before the first working poll");
  assert.equal(f.view.rows.length, 0);
});

test("a different draft is preserved even if it predates both screen reads", async () => {
  const f = fixture();
  f.view.sendCommand("/run", f.cx);
  await f.finish();
  await f.step("working", "", skill);
  await f.step("idle", "a different draft");
  assert.ok(!f.events.includes("keys t1 ctrl+c"), "don't discard an unrelated terminal draft");
  assert.equal(f.view.rows.length, 1);
});

test("Picture receipts tolerate spacing around the marks only and require the attachment count", async () => {
  const images = ["C:/demo/1.png", "C:/demo/2.png"], text = "A  B [Image 1]\nC [Image 2]";
  const record = (id, value, n = 2) => user(id, [{ type: "text", text: value }, ...Array.from({ length: n }, () => ({ type: "image" }))]);
  for (const cold of [false, true]) {
    const f = fixture(), v = f.view;
    v.sendNow({ text, images }, f.cx, false);
    await f.finish();
    if (cold) {
      v.pending_sends = [];
      v.restoreHolds();
      assert.equal(v.pending_sends[0].recovered, true);
    }
    await f.step("working", "", record("one", text, 1), record("words", text.replace("A  B", "A B")),
      record("order", "A  B [Image 2]\nC [Image 1]"));
    assert.equal(v.pending_sends.length, 1);
    v.dirty = true;
    await f.step("working", "", record("ok", "A  B  [Image 1] \r\nC[Image 2]"));
    assert.equal(v.pending_sends.length, 0);
    assert.equal(v.lastSent.key, "u:ok");
    await f.step("idle", "", reply);
    assert.deepEqual(v.sharedHolds(), []);
    assert.equal(f.events.filter(s => s.startsWith("send ")).length, 1);
  }
});

test("a single picture with empty lines and a literal reference reconciles live and on reopen", async () => {
  for (const cold of [false,true]) for (const [text, actual] of [
    ["第一行\n\n\n結尾[Image 1]", "[Image #7] 第一行\n結尾[Image 1]"],
    ["[Image 1]\n9 行\n\n中間\n\n最後", '[Image #7] \n\n<pasted_content id="9">\n[Image 1]\n9 行\n中間\n最後\n</pasted_content id="9">\n'],
    ["[Image 1] 前一張 [Image #12] 呢？", "[Image #7] [Image 1] 前一張 [Image #12] 呢？"],
    ["[Image 1]", "[Image #7]"],
  ]) {
    const f = fixture(), v = f.view;
    v.sendNow({ text, images:["C:/demo/picture.png"] }, f.cx, false);
    await f.finish();
    if (cold) { v.pending_sends = []; v.restoreHolds(); }
    const row = (uuid, value) => ({ ...user(uuid,[{type:"text",text:value},{type:"image"}]), imagePasteIds:[7] });
    await f.step("working","",row("other",actual+"x"));
    assert.equal(v.pending_sends.length,1);
    v.dirty = true;
    await f.step("working","",row("ok",actual));
    assert.equal(v.pending_sends.length,0, JSON.stringify({cold,text}));
    assert.equal(v.lastSent.key,"u:ok");
    await f.step("done","",reply);
    assert.deepEqual(v.sharedHolds(), []);
    assert.equal(f.events.filter(s=>s.startsWith("send ")).length,1);
  }
  assert.equal(send.matchesReceipt({text:"one\n\ntwo",images:[]},{text:"one\ntwo",images:[]}),false);
});
