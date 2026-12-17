// node tests/chat-paste.test.mjs
// Run the actual composer with an in-memory textarea, file checks and clipboard helper.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as content from "../threads/mods/terminal-chat/content.js";
import { cleanText, messageText } from "../threads/mods/terminal-chat/providers/claude/send.js";
import { menuOf } from "../threads/mods/terminal-chat/menus.js";

const source = readFileSync(new URL("../threads/mods/terminal-chat/main.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace("export default class", "class");
function editor() {
  let text = "", tokens = [], sel = { start: 0, end: 0 };
  return {
    content: () => ({ text, tokens }), value: () => text,
    set_value(v) { text = v.text ?? v; tokens = v.tokens ?? []; },
    set_selected_range(range) { sel = range; }, selected_range: () => sel,
    replace_with_token(token) {
      text = text.slice(0, sel.start) + token.text + text.slice(sel.end);
      tokens = [{ token, range: { start: sel.start, end: sel.start + token.text.length } }];
    },
  };
}
function fixture(platform = "macos", exists = true) {
  const tasks = [], checked = [], sent = [], removed = [];
  const cx = { notify() {}, timer: { after() {} }, spawn(fn) { tasks.push(fn(cx)); } };
  const host = {
    ...content, menuOf, View: class {}, window: () => ({ platform }), appHome: () => "/app",
    fileProbe: () => async (path) => { checked.push(path); return exists; },
    mkdir: async () => {}, unlink: async (path) => { removed.push(path); },
    exec: async (cmd) => { assert.equal(cmd, "osascript"); return { code: 0, stdout: "ok\n" }; },
  };
  const Chat = new Function(...Object.keys(host), source + "\nreturn Chat;")(...Object.values(host));
  const c = Object.assign(new Chat(), {
    addr: "t1", sess: { id: "active", pid: 19 }, where: { terminal: "t1" }, tokenN: 0, images: [], slash: false, single: editor(), input: editor(),
    scanDisk() {}, switchInput() {}, queue: () => [], held: () => false, p: { send: { cleanText } },
    sendNow(m) { sent.push(m); }, sendCommand(cmd) { sent.push(cmd); },
  });
  function edit(text, end = text.length) {
    c.input.set_value(text); c.input.set_selected_range({ start: end, end }); c.typed(cx);
  }
  return { c, cx, edit, checked, sent, removed, finish: () => Promise.all(tasks) };
}

const path = "/tmp/a.png";
const prose = "Compare [Image 1] with /tmp/a.png.bak, keep /tmp/a.png unchanged";
assert.equal(messageText(path, [path]), path);
assert.equal(messageText(prose, [path]), path + "\n" + prose);
assert.equal(messageText(path + "\n" + prose, [path]), path + "\n" + path + "\n" + prose);
assert.equal(messageText(path), path);
{
  const f = fixture();
  f.c.sess = null;
  f.edit("/review " + path);
  f.c.submit(f.cx);
  await f.finish();
  assert.deepEqual(f.sent, [], "an unresolved session must not receive a paste");
  assert.equal(f.c.text(), "/review " + path);
}
for (const platform of ["macos", "windows", "linux"]) {
  const f = fixture(platform);
  f.edit("/review " + path); f.c.submit(f.cx); await f.finish();
  assert.deepEqual(f.sent, ["/review " + path]);
  assert.deepEqual(f.checked, []);
  if (platform !== "macos") {
    f.edit("Look " + path);
    assert.deepEqual(f.checked, []);
    assert.equal(f.c.text(), "Look " + path);
  }
}
for (const text of ["file:///tmp/100%.png", "file:///tmp/one%0Atwo.png", "file://remote/tmp/a.png", "Example: /tmp/a.png"]) {
  const f = fixture();
  f.edit(text); await f.finish();
  assert.deepEqual(f.checked, []);
  assert.equal(f.c.text(), text);
}
for (const raw of ["file:///tmp/a%20b.png", "'/tmp/a b.png'", "/tmp/a\\ b.png", "/tmp/a b.png"]) {
  const f = fixture();
  f.c.setText("See end", f.cx);
  f.edit("See " + raw + " end", 5 + raw.length);
  await f.finish();
  assert.deepEqual(f.c.images, ["/tmp/a b.png"]);
  assert.equal(f.c.text(), "See [Image 1] end");
  const end = "See /tmp/a b.png".length;
  assert.deepEqual(f.c.input.selected_range(), { start: end, end });
}
{
  const f = fixture();
  f.edit(path); f.c.submit(f.cx);
  assert.deepEqual(f.sent, [], "wait for the path check");
  await f.finish();
  assert.deepEqual(f.sent, [{ text: "[Image 1]", images: [path] }]);
  f.edit("/tmp/b.png"); await f.finish();
  assert.equal(f.c.slash, false);
  f.c.typed(f.cx);
  assert.deepEqual(f.c.images, ["/tmp/b.png"]);
  assert.equal(f.c.text(), "[Image 1]");
}
{
  const f = fixture("macos", false);
  f.edit(path); await f.finish();
  assert.equal(f.c.text(), path);
  assert.deepEqual(f.c.images, []);
}
for (const change of ["agent", "text", "cursor"]) {
  const f = fixture();
  f.edit(path);
  if (change === "agent") f.c.where.terminal = "t2";
  if (change === "text") { f.c.submit(f.cx); f.edit("New draft"); }
  if (change === "cursor") { f.c.submit(f.cx); f.c.input.set_selected_range({ start: 0, end: 0 }); }
  await f.finish();
  assert.deepEqual(f.c.images, []);
  assert.deepEqual(f.sent, []);
}
for (const switched of [false, true]) {
  const f = fixture();
  f.c.pasteImage(f.cx);
  if (switched) f.c.where.terminal = "t2";
  await f.finish();
  assert.equal(f.removed.length, switched ? 1 : 0);
  if (switched) assert.deepEqual(f.c.images, []);
  else assert.match(f.c.images[0], /^\/app\/data\/terminal-chat\/paste-\d+\.png$/);
}
console.log("ok   macOS picture paste, cursor, unchanged commands and prose, safe edits and agent switches");
