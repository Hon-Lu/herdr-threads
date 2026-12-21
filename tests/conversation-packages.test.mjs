import { fileURLToPath } from "node:url";
import { relative, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { bindings as timelineKeys } from "../threads/mods/timeline-terminal-chat/keys.js";
import { bindings as chatKeys } from "../threads/mods/terminal-chat/keys.js";

const file = path => new URL("../" + path, import.meta.url);
const text = path => readFileSync(file(path), "utf8");
for (const [id, title] of [["timeline-terminal-chat", "Timeline - Terminal Chat"], ["terminal-chat", "Agent Chat"]]) {
  test(id + " ships a self-contained copy with its own palette action", () => {
    const source = `threads/mods/${id}/`, standalone = `${id}/mods/${id}/`;
    const manifest = JSON.parse(text(source + "mod.json"));
    assert.equal(manifest.title, title);
    assert.equal(manifest.palette[0].args.name, id);
    assert.match(manifest.palette[0].title, new RegExp(title));
    const files = dir => readdirSync(file(dir), { withFileTypes: true, recursive: true })
      .filter(e => e.isFile()).map(e => relative(fileURLToPath(file(dir)), join(e.parentPath, e.name))).map(p => p.replaceAll("\\", "/")).sort();
    const names = files(source);
    assert.deepEqual(files(standalone), names);
    for (const name of names) assert.ok(readFileSync(file(source + name)).equals(readFileSync(file(standalone + name))), name);
    assert.equal(text(source + "providers/claude/attached.js"), text("threads/claude-session/attached.js"));
    assert.equal(text(source + "providers/claude/claude-process.js"), text("threads/shared/claude-process.js"));
    for (const name of ["collector.js", "status-line.js"]) {
      assert.equal(text(source + "providers/claude/" + name), text("threads/claude-usage/" + name));
    }
  });
}
test("no key action or input context is registered by both packages", () => {
  const other = chatKeys();
  for (const binding of timelineKeys()) {
    assert.ok(!other.some(b => b.context === binding.context || b.action === binding.action));
  }
  assert.equal(timelineKeys().filter(b => b.context === "TimelineTerminalChatView" && b.keystroke === "ctrl-f").length, 1);
});

test("splits use distinct conversation titles and retain custom pane names", () => {
  const source = text("threads/mods/threads-pane/main.js").replace(/^import .*$/gm, "").replace("export default class", "class");
  const title = new Function("View", source + "\nreturn conversationTitle;")(class {});
  assert.equal(title({ mod: "timeline-terminal-chat" }), "Timeline");
  assert.equal(title({ mod: "terminal-chat" }), "Agent Chat");
  assert.equal(title({ mod: "terminal-chat", name: "Review" }), "Review");
  assert.equal(title({ mod: "other", name: "Unrelated" }), null);
});

for (const mod of ["terminal-chat", "timeline-terminal-chat"]) test(mod + " pauses a split pane behind a conversation", () => {
  const tree = { active: "main", children: [{ content: { props: { follow: "threads.chat" } } }] };
  const host = {
    View: class {}, window: () => ({}), activeTab: () => "a", layout: () => tree, findNode: node => node,
    panes: () => [{ tab: "a", terminal: "t1" }, { tab: "a", mod }], appHome: () => "",
  };
  const source = text("threads/mods/" + mod + "/main.js").replace(/^import .*$/gm, "").replace("export default class", "class");
  const shown = new Function(...Object.keys(host), source + "\nreturn shownNow;")(...Object.values(host));
  const props = { terminal: "t1" };
  assert.equal(shown(props), true);
  for (const active of ["timeline", "chat"]) {
    tree.active = active;
    assert.equal(shown(props), false);
  }
  tree.active = "main";
  assert.equal(shown(props), true);
});
