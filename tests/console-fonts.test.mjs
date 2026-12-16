import assert from "node:assert/strict";
import { test } from "node:test";
import { consoleTheme, messageFont, resolveAppearance } from "../threads/mods/timeline-terminal-chat/appearance.js";

const installed = new Set(["Segoe UI", "Noto Sans TC", "Microsoft JhengHei UI", "JetBrains Mono", "Consolas"]);
const terminal = { font_family: "Other", font_size: 21, font_weight: 650 };
const resolve = (mode, s = terminal) => resolveAppearance(s, mode, installed);

test("Message typography is independent of terminal preferences in Default", () => {
  const first = resolve("default");
  assert.equal(first.code, "Consolas");
  assert.equal(first.codeSize, 12);
  assert.equal(first.tool, "JetBrains Mono");
  assert.deepEqual(first, resolve("default", {}));
});

test("Old Custom settings and layouts with no native option use the same default", () => {
  for (const mode of [undefined, "custom", "unknown", null, false, ["terminal"]]) {
    assert.deepEqual(resolve(mode), resolve("default"));
  }
});

test("Changing only the terminal family invalidates the reading key when following", () => {
  assert.notEqual(resolve("terminal").key, resolve("terminal", { ...terminal, font_family: "Example" }).key);
  assert.notEqual(resolve("terminal").key, resolve("default").key);
});

test("Default uses regular body weight for English, Chinese and mixed Markdown so bold stands out", () => {
  const style = resolve("default");
  assert.deepEqual(messageFont("Read [README](./README.md)", style), { family: "JetBrains Mono", weight: 400 });
  for (const text of ["請查看 README", "ＡＢＣ", "ㄅ", "𠀀", "Git、CI", "請先**確認**內容", "- **狀態**　已完成"]) {
    assert.deepEqual(messageFont(text, style), { family: "Noto Sans TC", weight: 400 });
  }
});

test("Missing fonts fall back to available system faces and regular weight", () => {
  const style = resolveAppearance({}, "default", new Set(["Microsoft JhengHei UI", "Segoe UI", "JetBrains Mono"]));
  assert.equal(style.code, "JetBrains Mono");
  assert.deepEqual(messageFont("中文字", style), { family: "Microsoft JhengHei UI", weight: 400 });
  assert.equal(resolveAppearance({}, null, new Set(["PingFang TC"])).cjk, "PingFang TC");
});

test("Console owns the dark message colors and leaves the original and light themes untouched", () => {
  const dark = Object.freeze({ canvas: "#111113", foreground: "#e7e7ea", popover: "#232326" });
  const chat = consoleTheme(dark);
  assert.equal(chat.canvas, "#18181b");
  assert.equal(chat.question, "#1e1e23");
  assert.equal(chat.messageText, "#e7e7ea");
  assert.equal(chat.foreground, dark.foreground);
  const light = consoleTheme({ canvas: "#ffffff", foreground: "#121212", popover: "#eee" });
  assert.equal(light.messageText, "#121212");
  assert.equal(light.messageBubble, "#eee");
});
