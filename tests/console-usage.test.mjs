// node tests/console-usage.test.mjs
// Only the source files below are real. Herdr, the relay folders, commands and
// status line are simulated in memory. Never start Claude or touch its config.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as meter from "../threads/mods/agent-console/meter.js";
import { LOOK } from "../threads/mods/agent-console/look.js";
import { readSaved, limitOf, contextInfo, contextWindow } from "../threads/mods/agent-console/providers/claude/usage.js";

function load(name, host, what) {
  const src = readFileSync(new URL("../threads/mods/agent-console/" + name, import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace("export default class", "class").replace(/^export /gm, "");
  return new Function(...Object.keys(host), src + "\nreturn " + what + ";")(...Object.values(host));
}

const data = "C:/demo/data/terminal-chat";
const old = "C:/demo/data/threads-chat";
const file = dir => dir + "/usage/one.json";
const sample = (rates, at = 1, session_id = "one") => JSON.stringify({
  at, session_id, rate_limits: rates, context_window: { context_window_size: 250000, used_percentage: 18 },
});
const both = { five_hour: { used_percentage: 37 }, seven_day: { used_percentage: 72 } };

function fixture(option = true) {
  const f = { files: new Map(), reads: [], actions: [], option };
  const relay = load("providers/claude/relay.js", {
    appHome: () => "C:\\demo", readSaved,
    layoutOptions: () => f.option == null ? {} : { usage_limits: f.option },
    readTextFile: async path => {
      f.reads.push(path);
      if (f.hold) await f.hold;
      return f.files.get(path) ?? null;
    },
  }, "({ readUsage, usageOption })");
  const usage = { read: relay.readUsage, option: relay.usageOption, contextWindow, contextInfo };
  const Console = load("main.js", { View: class {}, run: (...args) => f.actions.push(args) }, "AgentConsole");
  const tasks = [];
  f.cx = { notify() {}, timer: { after() {} }, spawn: fn => tasks.push(fn(f.cx)) };
  f.view = Object.assign(new Console(), {
    p: { name: "Claude", usage }, sess: { id: "one" }, addr: "t1", pinned: true, limitsAt: 0,
    modelState: () => ({}), modeNow: () => "default", currentTarget: () => () => !f.hidden,
  });
  f.read = async (force = true) => {
    f.view.refreshUsage(f.cx, force);
    while (tasks.length) await tasks.shift();
    return meter.usageOf(f.view);
  };
  return f;
}

test("The newer matching snapshot wins, even when it drops a limit", async () => {
  const f = fixture();
  f.files.set(file(data), sample(both));
  f.files.set(file(old), sample({ seven_day: both.seven_day }, 2));
  let u = await f.read();
  assert.deepEqual(u.chip, { label: "7d", pct: 72 });
  assert.equal(u.five, null);
  assert.deepEqual(u.ctx, { pct: 18 });
  f.files.set(file(data), sample(both, 3));
  f.view.usage = 50000;
  u = await f.read();
  assert.deepEqual(u.chip, { label: "5h", pct: 37 });
  assert.equal(u.seven.pct, 72);
  assert.equal(u.ctx.pct, 20);
  assert.equal(u.ctx.window, 250000);
  assert.equal(u.ctx.left, 167000);
  f.files.set(file(data), sample(both, 4, "other"));
  assert.equal((await f.read()).chip.label, "7d");
  f.files.set(file(old), "{broken");
  assert.equal((await f.read()).chip, null);
});

test("Missing and expired usage is not zero. Seconds and milliseconds reset cached chips", async () => {
  for (const value of [null, undefined, "", "  ", "n/a", false]) assert.equal(limitOf({ used_percentage: value }), null);
  assert.equal(limitOf({ used_percentage: 0 }).pct, 0);
  const f = fixture();
  const time = 2000000000000;
  f.files.set(file(data), sample({
    five_hour: { used_percentage: 99.5, resets_at: time / 1000 },
    seven_day: { used_percentage: "48", resets_at: time + 5000 },
  }));
  await f.read();
  assert.deepEqual(meter.usageOf(f.view, time - 1).chip, { label: "5h", pct: 100 });
  assert.deepEqual(meter.usageOf(f.view, time).chip, { label: "7d", pct: 48 });
  assert.equal(meter.usageOf(f.view, time + 5000).chip, null);
  assert.equal(meter.level(70), "warn");
  assert.equal(meter.level(90), "bad");
});

test("The layout switch overrides standalone preferences. Disabling it immediately hides saved usage", async () => {
  const f = fixture(false);
  f.files.set(data + "/options.json", '{"usage_limits":true}');
  f.files.set(file(data), sample(both));
  f.view.line = { context: 24 };
  assert.deepEqual((await f.read()).ctx, { pct: 24 });
  assert.deepEqual(f.reads, []);
  f.option = true;
  assert.equal((await f.read(false)).chip.pct, 37);
  await f.read(false);
  assert.equal(f.reads.length, 2);
  f.option = false;
  assert.equal(meter.usageOf(f.view).chip, null);
  assert.equal((await f.read()).on, false);
  assert.equal(f.view.limits, null);
  assert.equal(f.reads.length, 2);
});

test("Standalone reads only the chat preference and validated session files", async () => {
  const f = fixture(null);
  f.files.set(old + "/options.json", '{"usage_limits":true}');
  f.files.set(file(old), sample(both));
  assert.equal((await f.read()).chip.pct, 37);
  assert.deepEqual(f.reads, [data + "/options.json", old + "/options.json", file(data), file(old)]);
  f.files.set(data + "/options.json", '{"usage_limits":false}');
  assert.equal((await f.read()).on, false);
  f.view.sess.id = "../escape";
  f.option = true;
  f.reads.length = 0;
  assert.equal((await f.read()).chip, null);
  assert.deepEqual(f.reads, []);
});

test("Late reads are ignored across sessions, hidden views and settings changes", async () => {
  for (const change of [f => { f.view.sess.id = "two"; }, f => { f.hidden = true; }, f => { f.option = false; }]) {
    const f = fixture();
    f.files.set(file(data), sample(both));
    let release;
    f.hold = new Promise(r => { release = r; });
    const pending = f.read();
    change(f);
    release();
    assert.equal((await pending).chip, null);
    assert.equal(f.view.limits, undefined);
  }
});

// Exercise the actual buttons and popup with lightweight GPUI builders.
function render(f, width = 600) {
  const text = [], buttons = new Map();
  const el = () => {
    const attrs = {};
    const e = new Proxy({}, { get: (_, name) => (arg, callback) => {
      if (name === "when" && arg) callback(e);
      if (name === "id") buttons.set(arg, attrs);
      if (name === "child" && typeof arg === "string") text.push(arg);
      attrs[name] = arg;
      return e;
    } });
    return e;
  };
  const row = load("composer.js", {
    ...meter, LOOK, shortPath: x => x, h_flex: el, v_flex: el, div: el, svg: el, icon: el, Popup: { new: el },
    fs: n => n, MONO: () => "Mono", TS: { meta: () => 12, tiny: () => 11 },
  }, "statusLine");
  row(f.view, {}, width, true);
  return { text: text.join(" | "), buttons };
}

test("The usage popup remains reachable before the first context or limit. Settings opens Look only", async () => {
  const f = fixture(false);
  await f.read();
  const initial = render(f);
  assert.match(initial.text, /Usage/);
  initial.buttons.get("ctx").on_click({}, f.cx);
  const popup = render(f);
  assert.match(popup.text, /Turn on usage limits/);
  popup.buttons.get("usage-settings").on_click({}, f.cx);
  assert.deepEqual(f.actions, [["app.settings", { section: "look" }]]);
  assert.equal(f.view.usageOpen, false);
  f.option = null;
  await f.read();
  f.view.usageOpen = true;
  assert.match(render(f).text, /Terminal Chat/);
  assert.equal(render(f).buttons.has("usage-settings"), false);
});

test("Real status control prefers 5h, falls back to 7d and explains missing or reset reports", async () => {
  const f = fixture();
  await f.read();
  f.view.usageOpen = true;
  assert.match(render(f).text, /Waiting for Claude Code/);
  f.files.set(file(data), sample(null));
  await f.read();
  assert.match(render(f).text, /didn’t report limits/);
  assert.doesNotMatch(render(f).text, /\b0%/);
  f.files.set(file(data), sample({ five_hour: { used_percentage: 91, resets_at: 1 } }));
  await f.read();
  assert.match(render(f).text, /Limits reset/);
  f.files.set(file(data), sample({ seven_day: both.seven_day }));
  await f.read();
  assert.match(render(f, 208).text, /7d 72%/);
  f.files.set(file(data), sample({ ...both, five_hour: { ...both.five_hour, resets_at: Date.now() + 3600000 } }));
  await f.read();
  const summary = render(f).text;
  assert.match(summary, /5h 37%/);
  assert.match(summary, /5-hour limit.*Resets/);
  assert.match(summary, /7-day limit.*72%/);
  assert.doesNotMatch(summary, /7d 72%/);
});
