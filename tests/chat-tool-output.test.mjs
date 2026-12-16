import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LOOK } from "../threads/mods/terminal-chat/look.js";
import { withFileRows } from "../threads/mods/terminal-chat/file-links.js";
import { textLines } from "../threads/mods/terminal-chat/providers/claude/parse.js";
import * as text from "../threads/mods/terminal-chat/text.js";
import * as rich from "../threads/mods/terminal-chat/rich.js";
import * as flow from "../threads/mods/terminal-chat/flow.js";

// Use the real virtual-list click, measurement keys and animation with a fake scroll handle.
function load(name, host, result) {
  const src = readFileSync(new URL("../threads/mods/terminal-chat/" + name, import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export (default )?/gm, "");
  return new Function(...Object.keys(host), src + "\nreturn " + result)(...Object.values(host));
}
function fixture(n, overrides = {}) {
  const children = [], scrolls = [], timers = [];
  const el = new Proxy({}, { get: (_, key) => (arg, fn) => {
    if (key === "when" && arg) fn(el);
    if (key === "child" && typeof arg === "string") children.push(arg);
    return el;
  } });
  const ui = { ...text, ...flow, ...rich, LOOK, withFileRows, div: () => el, h_flex: () => el, v_flex: () => el };
  const timeline = load("timeline.js", ui, "{ listItems: items, gapOf, padOf, OUT_LINES, detail }");
  const Chat = load("main.js", { ...flow, ...timeline, View: class {} }, "Chat");
  const cx = { notify() {}, timer: { after: (_, fn) => timers.push(fn) } };
  const output = textLines(Array.from({ length: n }, (_, i) => String(i + 1)).join("\n"));
  const tool = { id: "x", kind: "read", input: { file_path: "a.txt" }, status: "ok", output, ...overrides };
  const view = Object.assign(new Chat(), {
    addr: "t1", rows: [{ kind: "turn", key: "t", items: [{ kind: "tool", tool }] }],
    open: new Set(["t", "x"]), full: new Set(), shut: new Set(), heights: new Map(), stemH: new Map(),
    firstStem: "fold|t", pinned: true, lastShown: [], measureJobs: new Map(), y: 60, z: 1,
    list: {
      offset: () => ({ y: view.y }), viewport_size: () => ({ height: 300 }),
      content_size: () => ({ height: view.full.size ? 8120 : 360 }),
      scroll_to_item: (i) => scrolls.push(i), scroll_to_bottom: () => scrolls.push("bottom"),
    },
  });
  function frame() {
    const rows = view.items();
    for (const it of rows) view.heights.set(it.hk, it.kind === "detail" ? (view.full.size ? 8024 : 264) : 32);
    if (view.anim) view.anim.at = Date.now() - view.anim.ms;
    view.layoutList(rows, cx);
    while (timers.length) timers.shift()(cx);
    return rows.find((it) => it.kind === "detail");
  }
  const click = () => view.clicked(view.lastShown.find((x) => x.it.kind === "detail").it.key, cx);
  const draw = (it) => { children.length = 0; timeline.detail(view, it, {}); return children.slice(1); };
  const first = frame();
  scrolls.length = 0;
  return { view, click, frame, draw, first, scrolls };
}

test("Expanding at the end releases the pin, remeasures and exposes only retained lines", () => {
  const { view, click, frame, draw, first, scrolls } = fixture(1000);
  click();
  assert.equal(view.pinned, false);
  assert.equal(view.anim.clicked, "det|x");
  const full = frame();
  assert.notEqual(full.hk, first.hk);
  assert.deepEqual(scrolls, []);
  assert.equal(view.pinned, false);
  assert.equal(draw(full)[399], "400");
  assert.match(draw(full).at(-1), /show less.*600 lines not kept/i);
  click();
  const collapsed = frame();
  assert.equal(collapsed.hk, first.hk);
  assert.equal(draw(collapsed)[11], "12");
  assert.match(draw(collapsed).at(-1), /388 more lines.*600 lines not kept/i);
  assert.deepEqual(scrolls, []);
  assert.equal(view.pinned, true);
});

test("A collapse after scrolling past the preview brings the same detail back into view", () => {
  const { view, click, frame, scrolls } = fixture(400);
  click(); frame();
  view.y = 5000;
  click(); frame();
  assert.deepEqual(scrolls, [view.lastShown.findIndex((x) => x.it.kind === "detail")]);
});

test("Only tool details that actually show more retained lines can expand", () => {
  for (const override of [{}, { output: { total: 40, lines: ["one"] } }, { kind: "ask" },
    { kind: "plan", input: { plan: "plan" } }, { kind: "edit", diff: { total: 2 } }]) {
    const { view, click } = fixture(override.kind ? 30 : 12, override);
    click();
    assert.equal(view.full.size, 0);
    assert.equal(view.pinned, true);
  }
  const { first, draw, click, frame } = fixture(13);
  assert.match(draw(first).at(-1), /1 more line\b/i);
  click();
  assert.deepEqual(draw(frame()).slice(-2), ["13", "Click to show less"]);
});
