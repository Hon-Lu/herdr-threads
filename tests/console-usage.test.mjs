// node tests/console-usage.test.mjs
// Simulate Herdr and Claude's settings in memory. Only the flag checks launch
// the shipped relay scripts, with temporary homes and synthetic input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import * as meter from "../threads/mods/timeline-terminal-chat/meter.js";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";
import * as rules from "../threads/mods/timeline-terminal-chat/providers/claude/usage.js";
const { limitOf, contextInfo, contextWindow, wrapSettings } = rules;

function load(name, host, what) {
  const src = readFileSync(new URL("../threads/mods/timeline-terminal-chat/" + name, import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace("export default class", "class").replace(/^export /gm, "");
  return new Function(...Object.keys(host), src + "\nreturn " + what + ";")(...Object.values(host));
}

const current = "C:/demo/data/timeline-terminal-chat";
const settings = "C:/config/settings.json";
const record = "C:/demo/data/threads-claude-usage/relay.json";
const previous = "C:/demo/data/agent-console";
const data = "C:/demo/data/terminal-chat";
const old = "C:/demo/data/threads-chat";
const earliest = "C:/demo/data/agent-chat";
const file = dir => dir + "/usage/one.json";
const sample = (rates, at = 1, session_id = "one") => JSON.stringify({
  at, session_id, rate_limits: rates, context_window: { context_window_size: 250000, used_percentage: 18 },
});
const both = { five_hour: { used_percentage: 37 }, seven_day: { used_percentage: 72 } };

function fixture(option = true) {
  const f = { files: new Map(), dirs: new Set(), reads: [], writes: [], requests: [], actions: [], option };
  const host = {
    ...rules, appHome: () => "C:\\demo", home: () => "C:/user",
    checking: () => f.checking, window: () => ({ platform: "windows" }),
    mkdir: async dir => { f.dirs.add(dir); },
    exec: async (cmd, args) => {
      f.requests.push([cmd, ...args]);
      return { code: f.missing ? 1 : 0, stdout: "C:\\config" };
    },
    writeTextFile: async (path, text, expected) => {
      if (!f.files.has(path) && path.startsWith(current + "/") && !f.dirs.has(path.slice(0, path.lastIndexOf("/")))) throw new Error("Missing data folder");
      f.beforeWrite?.(path);
      if (path === f.fail) throw new Error("Write failed");
      if ((f.files.get(path) ?? null) !== expected) throw new Error("Stale settings");
      f.writes.push(path);
      f.files.set(path, text);
    },
    layoutOptions: () => f.option == null ? {} : { timeline_usage_limits: f.option, usage_limits: f.peer },
    readTextFile: async path => {
      f.reads.push(path);
      if (f.hold) await f.hold;
      return f.files.get(path) ?? null;
    },
  };
  const createCollector = load("providers/claude/collector.js", host, "createCollector");
  f.other = createCollector("terminal-chat", async () => ({
    path: settings,
    command: '"C:/Program Files/nodejs/node.exe" "C:/demo/mods/terminal-chat/providers/claude/usage-relay.cjs" "C:/demo/data/terminal-chat/usage"',
  }));
  const relay = load("providers/claude/relay.js", { ...host, createCollector }, "({ readUsage, usageOption, syncRelay, relayResult, setOwnSwitch, loadOwnSwitch })");
  const usage = f.usage = { read: relay.readUsage, option: relay.usageOption, contextWindow, contextInfo,
    sync: relay.syncRelay, result: relay.relayResult, loadOwn: relay.loadOwnSwitch, setOwn: relay.setOwnSwitch };
  const Console = load("main.js", { View: class {}, activeTab: () => f.tab ?? "local", checking: () => f.checking, run: (...args) => f.actions.push(args) }, "TimelineTerminalChat");
  const tasks = [];
  f.cx = { notify() {}, timer: { after() {} }, spawn: fn => tasks.push(fn(f.cx)) };
  f.drain = async () => { while (tasks.length) await tasks.shift(); };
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
  assert.equal(f.reads.length, 5);
  f.option = false;
  assert.equal(meter.usageOf(f.view).chip, null);
  assert.equal((await f.read()).on, false);
  assert.equal(f.view.limits, null);
  assert.equal(f.reads.length, 5);
});

test("Standalone follows current and legacy preferences and only reads validated session files", async () => {
  const f = fixture(null);
  f.files.set(previous + "/options.json", '{"usage_limits":true}');
  f.files.set(file(old), sample(both));
  assert.equal((await f.read()).chip.pct, 37);
  assert.deepEqual(f.reads, [current + "/options.json", previous + "/options.json", file(current), file(data), file(previous), file(old), file(earliest)]);
  f.files.set(current + "/options.json", '{"usage_limits":false}');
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
  const standalone = render(f);
  assert.match(standalone.text, /Turn on usage limits/);
  standalone.buttons.get("usage-settings").on_click({}, f.cx);
  await f.drain();
  assert.match(JSON.parse(f.files.get(settings)).statusLine.command, /timeline-terminal-chat.*--quiet$/);
  render(f).buttons.get("usage-turn-off").on_click({}, f.cx);
  await f.drain();
  assert.equal(JSON.parse(f.files.get(settings)).statusLine, undefined);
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

test("Relay flags respect non-ASCII configuration paths and suppress quiet output", () => {
  const root = mkdtempSync(join(tmpdir(), "console-relay-"));
  const dir = join(root, "測試 config");
  const env = { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: dir };
  const runners = [[process.execPath, "cjs"]];
  if (process.platform === "win32") runners.push(["powershell", "ps1", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  const python = ["python3", "python"].find(bin => spawnSync(bin, ["--version"], { env, windowsHide: true }).status === 0);
  if (python) runners.push([python, "py"]);
  try {
    for (const [cmd, ext, ...flags] of runners) {
      const script = fileURLToPath(new URL(`../threads/mods/timeline-terminal-chat/providers/claude/usage-relay.${ext}`, import.meta.url));
      const run = (...args) => {
        const r = spawnSync(cmd, [...flags, script, ...args], { env, cwd: root, encoding: "utf8",
          input: "not JSON", windowsHide: true, timeout: 8000 });
        assert.equal(r.status, 0, r.stderr || r.error?.message);
        return r.stdout;
      };
      assert.equal(run("--config-dir"), dir);
      if (ext === "ps1") assert.equal(run("-Folder", "--config-dir"), dir);
      assert.equal(run(root, "--quiet"), "");
    }
  } finally {
    // Windows PowerShell may create AppData/Roaming inside the fake home.
    const dir = realpathSync(root);
    assert.equal(dirname(dir), realpathSync(tmpdir()));
    assert.ok(basename(dir).startsWith("console-relay-"));
    rmSync(dir, { recursive: true, force: true });
  }
});

const original = '\uFEFF{\r\n  "model": "opus",\r\n  "statusLine": { "type":"command", "command":"node hud.js && echo ok", "padding":2 }\r\n}\r\n';
const config = text => JSON.parse(text.replace(/^\uFEFF/, ""));
function legacy(f, dir, text = original) {
  const folder = dir === previous ? "agent-console/providers/claude" : dir === data ? "terminal-chat/providers/claude" : dir.split("/").at(-1);
  const relay = `node "C:/demo/mods/${folder}/usage-relay.cjs" "${dir}/usage"`;
  const result = wrapSettings(text, relay);
  f.files.set(dir + "/usage/relay.json", JSON.stringify({
    settings, before: text, original: result.original, wrote: result.text,
  }));
  f.files.set(settings, result.text);
  return result.text;
}

test("Old preferences and snapshots are read in place. First launch with the switch off restores the old command", async () => {
  const f = fixture(null);
  f.files.set(previous + "/options.json", '{"usage_limits":true}');
  f.files.set(file(earliest), sample(both));
  assert.equal((await f.read()).chip.pct, 37);
  const backup = legacy(f, old);
  f.option = false;
  assert.equal((await f.usage.sync()).restored, true);
  assert.equal(f.files.get(settings), original);
  assert.equal(JSON.parse(f.files.get(old + "/usage/relay.json")).wrote, backup);
  assert.equal(JSON.parse(f.files.get(record)).disabled, true);
  assert.ok(f.dirs.has("C:/demo/data/threads-claude-usage"));
  assert.ok(f.writes.every(path => path.startsWith(current) || path === settings || path === record));
});

for (const dir of [old, data, earliest, previous]) test("Upgrade and restore " + dir + " without reverting unrelated changes", async () => {
  const f = fixture();
  const updated = legacy(f, dir).replace('"opus"', '"sonnet"');
  f.files.set(settings, updated);
  assert.equal((await f.usage.sync()).ok, true);
  const currentCommand = config(f.files.get(settings)).statusLine.command;
  assert.equal(currentCommand, 'node "C:/demo/mods/timeline-terminal-chat/providers/claude/usage-relay.cjs" "C:/demo/data/timeline-terminal-chat/usage" | (node hud.js && echo ok)');
  const saved = JSON.parse(f.files.get(record));
  assert.equal(saved.before, original.replace('"opus"', '"sonnet"'));
  assert.equal(saved.wrote, f.files.get(settings));
  const calls = f.writes.length;
  assert.equal(await f.usage.sync(), f.usage.result());
  assert.equal(f.writes.length, calls);
  f.files.set(settings, f.files.get(settings).replace('"sonnet"', '"haiku"'));
  f.option = false;
  assert.equal((await f.usage.sync()).restored, true);
  assert.equal(f.files.get(settings), original.replace('"opus"', '"haiku"'));
  f.option = true;
  await f.usage.sync();
  assert.equal((config(f.files.get(settings)).statusLine.command.match(/usage-relay/g) ?? []).length, 1);
});

test("An old quiet wrapper and a custom downstream --quiet are distinct, even without a backup", async () => {
  for (const text of ['{}', '{"statusLine":{"type":"command","command":"node hud.js --quiet"}}']) {
    const f = fixture();
    legacy(f, data, text);
    f.files.delete(data + "/usage/relay.json");
    assert.equal((await f.usage.sync()).ok, true);
    f.option = false;
    assert.equal((await f.usage.sync()).restored, true);
    assert.deepEqual(config(f.files.get(settings)), config(text));
  }
});

test("Changing the downstream command or replacing the status line is respected", async () => {
  const f = fixture();
  f.files.set(settings, original);
  await f.usage.sync();
  const changed = f.files.get(settings).replace("(node hud.js && echo ok)", "custom --quiet").replace('"padding": 2', '"padding": 4');
  f.files.set(settings, changed);
  f.option = false;
  await f.usage.sync();
  assert.deepEqual(config(f.files.get(settings)).statusLine, { type: "command", command: "custom --quiet", padding: 4 });
  f.option = true;
  await f.usage.sync();
  f.files.set(settings, original);
  assert.match((await f.usage.sync(null, true)).error, /changed/);
  assert.equal(f.files.get(settings), original);
  f.option = false;
  await f.usage.sync();
  assert.equal(f.files.get(settings), original);
});

test("A failed backup or settings update leaves the original active. Retry migrates once", async () => {
  for (const fail of [record, settings]) {
    const f = fixture();
    const text = legacy(f, old);
    f.fail = fail;
    assert.match((await f.usage.sync()).error, /Write failed/);
    assert.equal(f.files.get(settings), text);
    f.fail = null;
    assert.equal((await f.usage.sync(null, true)).ok, true);
    assert.equal(config(f.files.get(settings)).statusLine.command.match(/usage-relay/g).length, 1);
    f.option = false;
    await f.usage.sync();
    assert.equal(f.files.get(settings), original);
  }
});

test("A concurrent edit wins. A malformed file, missing runner or foreign relay is not overwritten", async () => {
  const f = fixture();
  const mine = legacy(f, old);
  const edited = mine.replace('"opus"', '"sonnet"');
  f.beforeWrite = path => { if (path === settings) f.files.set(path, edited); };
  assert.match((await f.usage.sync()).error, /Stale/);
  assert.equal(f.files.get(settings), edited);
  f.beforeWrite = null;
  for (const text of ['{"bad": [}', '{"statusLine": null, "statusLine": null}', mine.replaceAll("C:/demo/", "D:/other/")]) {
    f.files.set(settings, text);
    assert.ok((await f.usage.sync(null, true)).error);
    assert.equal(f.files.get(settings), text);
  }
  f.missing = true;
  f.files.set(settings, mine);
  assert.ok((await f.usage.sync(null, true)).error);
  assert.equal(f.files.get(settings), mine);
});

test("Standalone settings persist only on successful save and are refreshed on disk", async () => {
  const f = fixture(null);
  const opt = current + "/options.json";
  f.files.set(opt, '{"other": 1, "usage_limits":false}');
  f.fail = opt;
  await assert.rejects(() => f.usage.setOwn(true), /Write failed/);
  assert.equal(await f.usage.loadOwn(), false);
  f.fail = null;
  await f.usage.setOwn(true);
  assert.deepEqual(JSON.parse(f.files.get(opt)), { other: 1, usage_limits: true });
  f.files.set(opt, '{"usage_limits":false}');
  assert.equal((await f.usage.read("one", null)).on, false);
  f.files.set(opt, '{"usage_limits":true}');
  assert.equal(await f.usage.loadOwn(true), true);
});

test("Default off and mod checks avoid helpers. In-flight switch changes converge on the final choice", async () => {
  const f = fixture(false);
  await f.usage.sync();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.requests, []);
  assert.ok(!f.reads.includes(settings));
  f.option = true;
  f.checking = true;
  await f.usage.sync();
  assert.deepEqual(f.requests, []);
  f.checking = false;
  f.files.set(settings, original);
  let release;
  f.hold = new Promise(r => { release = r; });
  const on = f.usage.sync();
  f.option = false;
  const off = f.usage.sync();
  release();
  await Promise.all([on, off]);
  assert.equal(f.usage.result().on, false);
  assert.equal(f.files.get(settings), original);
});

test("A standalone retry repeats the failed switch change, unless a layout now owns it", async () => {
  for (const takeover of [false, true]) {
    const f = fixture(null);
    f.fail = current + "/options.json";
    f.view.usageOpen = true;
    await f.read();
    render(f).buttons.get("usage-settings").on_click({}, f.cx);
    await f.drain();
    assert.match(f.view.usageError, /Write failed/);
    f.fail = null;
    if (takeover) f.option = false;
    render(f).buttons.get("usage-retry").on_click({}, f.cx);
    await f.drain();
    assert.equal(f.view.usageError, null);
    assert.equal(await f.usage.loadOwn(), !takeover);
    assert.equal(f.files.has(settings), !takeover);
  }
});

test("Checks and duplicate renders never start a second usage task", async () => {
  const f = fixture(true);
  f.checking = true;
  f.view.syncUsage(f.cx);
  assert.deepEqual(f.reads, []);
  f.checking = false;
  f.view.syncUsage(f.cx);
  const task = f.view.changingUsage;
  assert.ok(task);
  f.view.syncUsage(f.cx);
  assert.equal(f.view.changingUsage, task);
  await f.drain();
  f.view.syncUsage(f.cx);
  assert.equal(f.view.changingUsage, null);
  assert.equal(f.requests.length, 1);
});

test("A cancelled layout cannot leave the next view waiting on a promise that will never resolve", async () => {
  const f = fixture(true);
  f.hold = new Promise(() => {});
  let cancelled = false;
  const first = f.usage.sync(null, false, () => cancelled);
  assert.equal(f.usage.sync(), first);
  cancelled = true;
  f.hold = null;
  const next = f.usage.sync();
  assert.notEqual(next, first);
  assert.equal((await next).ok, true);
  assert.match(JSON.parse(f.files.get(settings)).statusLine.command, /timeline-terminal-chat/);
});

test("A layout change coalesces renders and reads the final switch on the next turn", async () => {
  const f = fixture(true), scheduled = [];
  f.cx.timer.after = (_, run) => scheduled.push(run);
  f.view.scheduleUsage(f.cx);
  f.view.scheduleUsage(f.cx);
  assert.equal(scheduled.length, 1);
  f.option = false;
  scheduled.shift()(f.cx);
  await f.drain();
  assert.deepEqual(f.requests, []);
  assert.equal(f.usage.result().on, false);
  f.view.scheduleUsage(f.cx);
  assert.equal(scheduled.length, 0);
});

test("An SSH view never starts a local relay, including the first frame of a relative pane", async () => {
  for (const where of [{ terminal: "t1", relative: true }, { terminal: "loop/t1" }, { follow: "threads.chat" }, {}]) {
    const f = fixture(true);
    f.tab = "loop/tab";
    f.view.where = where;
    f.view.sess = null;
    f.cx.timer.after = () => assert.fail("no local sync may be scheduled");
    f.view.scheduleUsage(f.cx);
    f.view.syncUsage(f.cx);
    await f.drain();
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.writes, []);
  }
});

test("A delayed local relay setup rechecks the selected machine before it starts", async () => {
  const f = fixture(true);
  let start;
  f.cx.timer.after = (_, fn) => { start = fn; };
  f.view.scheduleUsage(f.cx);
  f.tab = "loop/other";
  start(f.cx);
  await f.drain();
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
});

for (const first of ["timeline", "chat"]) test("share one verified relay and restore once, starting in " + first, async () => {
  const f = fixture(false);
  f.files.set(settings, original);
  f.files.set("C:/demo/mods/terminal-chat/mod.json", "{}");
  f.files.set("C:/demo/mods/timeline-terminal-chat/mod.json", "{}");
  const chat = first === "chat";
  const a = chat ? f.other : f.usage, b = chat ? f.usage : f.other;
  f.peer = chat;
  f.option = !chat;
  assert.equal((await a.sync()).ok, true);
  const live = f.files.get(settings);
  assert.equal((live.match(/usage-relay/g) ?? []).length, 1);
  assert.equal(rules.relayParts(config(live).statusLine.command).name, chat ? "terminal-chat" : "timeline-terminal-chat");
  assert.equal((await b.sync()).on, false);
  f.option = f.peer = true;
  assert.equal((await b.sync()).ok, true);
  f.peer = !chat;
  f.option = chat;
  assert.equal((await a.sync()).on, false);
  assert.equal(f.files.get(settings), live);
  assert.deepEqual(f.writes.filter(p => p === settings), [settings]);
  assert.equal(config(f.files.get(data + "/options.json")).usage_limits, !chat);
  assert.equal(config(f.files.get(current + "/options.json")).usage_limits, chat);
  f.option = f.peer = false;
  assert.equal((await b.sync()).restored, true);
  await a.sync();
  assert.equal(f.files.get(settings), original);
  assert.deepEqual(f.writes.filter(p => p === settings), [settings, settings]);
});

test("standalone display preferences and old reading folders never cross views", async () => {
  const f = fixture(null);
  f.files.set(data + "/options.json", '{"usage_limits":true}');
  f.files.set(file(data), sample(both));
  assert.equal((await f.read()).on, false);
  assert.equal(await f.other.load(), true);
  f.files.set(previous + "/options.json", '{"usage_limits":true}');
  await f.other.set(false);
  assert.equal(await f.usage.loadOwn(true), true);
  assert.equal(await f.other.load(true), false);
});

test("relay identity requires an exact folder, config, data destination and a single wrapper", async () => {
  const cmd = '"/Users/QA Team/bin/node" "C:/demo/mods/terminal-chat/providers/claude/usage-relay.cjs" "C:/demo/data/terminal-chat/usage"';
  assert.equal(rules.relayParts(cmd).name, "terminal-chat");
  assert.equal(rules.relayParts(cmd.replace("/terminal-chat/", "/copy-terminal-chat/")), null);
  assert.equal(rules.relayParts("echo " + cmd), null);
  assert.equal(rules.relayParts(cmd.replaceAll("/terminal-chat/", "/timeline-terminal-chat/")).name, "timeline-terminal-chat");
  for (const foreign of [cmd.replace("data/terminal-chat", "data/timeline-terminal-chat"), cmd.replace("/mods/terminal-chat", "/mods/new-terminal-chat"), cmd + " | " + cmd]) {
    const f = fixture();
    const text = JSON.stringify({ statusLine: { type: "command", command: foreign + " --quiet" } });
    f.files.set(settings, text);
    assert.ok((await f.usage.sync()).error);
    assert.equal(f.files.get(settings), text);
  }
});

test("simultaneous renders from both packages converge on one reversible status line", async () => {
  const f = fixture(true);
  f.peer = true;
  f.files.set(settings, original);
  for (const id of ["timeline-terminal-chat", "terminal-chat"]) f.files.set("C:/demo/mods/" + id + "/mod.json", "{}");
  const sync = () => Promise.all([f.usage.sync(), f.other.sync()]);
  for (const result of await sync()) assert.equal(result.ok, true, result.error);
  assert.equal(config(f.files.get(settings)).statusLine.command.match(/usage-relay/g).length, 1);
  f.option = f.peer = false;
  for (const result of await sync()) assert.equal(result.ok, true, result.error);
  assert.equal(f.files.get(settings), original);
  assert.deepEqual(f.writes.filter(p => p === settings), [settings, settings]);
});

test("Local context follows the latest model, version and highest applicable scope", async () => {
  const model = "claude-opus-5-5", cwd = "C:\\demo\\app", files = new Map();
  const compactWindow = load("providers/claude/compact.js", { ...rules, home: () => "user",
    readTextFile: async path => files.get(path) ?? null }, "compactWindow");
  const get = async (used, version = "2.1.334") => contextInfo(used, contextWindow({ model }),
    (await compactWindow(model, { cwd })).tokens, { model, version }).left;
  assert.equal(await get(164000), 203000);
  assert.equal(await get(197000, "2.1.333"), 770000);
  assert.equal(await get(420000), 547000);
  files.set("user/.claude/settings.json", '{"autoCompactWindow":1000000}');
  assert.equal(await get(197000), 770000);
  files.set("C:/demo/app/.claude/settings.json", '{"autoCompactWindow":267000}');
  assert.equal(await get(164000), 70000);
  files.set("C:/demo/app/.claude/settings.local.json", '{"modelSettings":{"us.claude-opus-5-5[1m]":{"autoCompactWindow":467000}}}');
  assert.equal(await get(164000), 270000);
  assert.equal(await compactWindow(model, { cwd, machine: "home" }), null);
  assert.equal(contextWindow({ model: "claude-haiku-5-4" }), 200000);
  assert.equal(contextWindow({ model: "claude-opus-4-7" }), 1000000);
});

test("Card refresh is independent of usage opt-in and rejects late settings across hosts", async () => {
  const f = fixture(false), view = f.view, requests = [];
  Object.assign(view, { model: "claude-opus-5-5", usage: 164000, usageOpen: true, sessionKey: "remote", machine: "home" });
  view.p.usage.compactWindow = () => new Promise(done => requests.push(done));
  view.refreshCompact(f.cx, true);
  view.sessionKey = "local"; view.machine = null;
  view.refreshCompact(f.cx, true);
  requests[1]({ source: "Project", tokens: 267000 });
  requests[0]({ source: "User", tokens: 1000000 });
  await f.drain();
  assert.equal(meter.usageOf(view).ctx.left, 70000);
  view.refreshCompact(f.cx, true);
  requests[2]({ source: "Project local", tokens: 467000 });
  await f.drain();
  assert.equal(meter.usageOf(view).ctx.left, 270000);
  assert.equal(f.writes.length, 0);
});

test("An absolute macOS Node path is one executable in both the probe and the saved relay command", async () => {
  const bin = "/Users/測試/A $B/bin/node", dir = "/Users/demo/app data", calls = [];
  const locate = load("providers/claude/relay.js", {
    window: () => ({ platform:"macos" }), appHome: () => dir,
    nodeBin: async () => bin,
    exec: async (p, args) => { calls.push([p, ...args]); return {code:0, stdout:"/Users/demo/.claude\n"}; },
  }, "locate");
  const helper = dir + "/mods/timeline-terminal-chat/providers/claude/usage-relay.cjs";
  const relay = await locate();
  assert.deepEqual(calls, [[bin, helper, "--config-dir"]]);
  assert.equal(relay.path, "/Users/demo/.claude/settings.json");
  assert.equal(relay.command, `"/Users/測試/A \\$B/bin/node" "${helper}" "${dir}/data/timeline-terminal-chat/usage"`);
});
