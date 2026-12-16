// Exercise the usage card with synthetic settings and independently timed reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOOK } from "../threads/mods/terminal-chat/look.js";
import { level } from "../threads/mods/terminal-chat/meter.js";
import { compactSetting, contextInfo, contextWindow } from "../threads/mods/terminal-chat/providers/claude/usage.js";

// Same host substitution as chat-send.test.mjs. No Herdr or filesystem access by the provider.
function load(file, name, host) {
  const source = readFileSync(new URL("../threads/mods/terminal-chat/" + file, import.meta.url), "utf8")
    .split("export const claude =")[0].replace(/^(?:import |export \{).*$/gm, "").replace(/^export (?:default )?/gm, "");
  return new Function(...Object.keys(host), source + "\nreturn " + name)(...Object.values(host));
}
const Chat = load("main.js", "Chat", { View: class {} });
const usageOf = load("composer.js", "usageOf", { LOOK, level });
const model = "us.anthropic.claude-opus-5-5";

test("the card reads local, project and custom user settings without retaining other projects", async () => {
  let probes = 0, versions = 0;
  const exec = async (cmd, args) => {
    assert.equal(cmd, "node");
    if (args.includes("--version")) { versions++; return { code: 0, stdout: "v22.13.0" }; }
    assert.ok(args.includes("--config-dir"));
    probes++;
    return { code: 0, stdout: "D:\\profile" };
  };
  const nodeBin = load("nodebin.js", "nodeBin", { exec });
  const settingsPath = load("providers/claude/relay.js", "settingsPath", {
    appHome: () => "/fake", nodeBin, exec,
  });
  const files = {
    "D:/profile/settings.json": '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":1000000}}}',
    "C:/one/.claude/settings.json": '{"autoCompactWindow":300000}',
    "C:/one/.claude/settings.local.json": '{"autoCompactWindow":500000}',
  };
  const compactWindow = load("providers/claude.js", "compactWindow", {
    compactSetting, settingsPath, readTextFile: async (file) => files[file] ?? null,
  });
  assert.equal(await compactWindow(model, "C:\\one\\"), 500000);
  files["C:/one/.claude/settings.local.json"] = "{";
  assert.equal(await compactWindow(model, "C:/one"), 300000);
  assert.equal(await compactWindow(model, "C:/two"), 1000000);
  assert.equal(versions, 1);
  assert.equal(probes, 1);
});

test("opening the card refreshes even with limits off, and later reads win", async () => {
  const pending = [], tasks = [];
  let paints = 0;
  const cx = {
    notify() { paints++; }, timer: { after() {} },
    spawn(fn) { tasks.push(fn(cx)); },
  };
  const usage = {
    on: () => false, contextWindow, contextInfo,
    compactWindow: () => new Promise((resolve) => pending.push(resolve)),
  };
  const view = Object.assign(new Chat(), { p: { usage }, model, usage: 197000, sess: { id: "one" }, usageClosedAt: 0 });
  view.toggleUsage(cx);
  const initial = paints;
  view.readCompactWindow(cx);
  assert.equal(pending.length, 1);
  pending[0](1000000);
  await Promise.all(tasks);
  assert.ok(paints > initial);
  assert.equal(usageOf(view).ctx.left, 770000);

  view.toggleUsage(cx);
  view.toggleUsage(cx);
  view.compact.at = 0; // A slow read is still pending when the 30 s refresh starts.
  view.readCompactWindow(cx);
  pending[2](300000);
  await new Promise((done) => setImmediate(done));
  assert.equal(usageOf(view).ctx.left, 70000);
  pending[1](1000000);
  await Promise.all(tasks);
  assert.equal(usageOf(view).ctx.left, 70000);

  view.sess = { id: "two" };
  view.readCompactWindow(cx);
  assert.equal(view.compact.value, undefined);
  view.model = "claude-opus-4-6[1m]";
  view.readCompactWindow(cx);
  pending[4](null);
  pending[3](300000);
  await Promise.all(tasks);
  assert.equal(usageOf(view).ctx.left, 770000);
});
