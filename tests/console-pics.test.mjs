import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";
import { THUMB } from "../threads/mods/timeline-terminal-chat/pics.js";
import { imageParts } from "../threads/mods/timeline-terminal-chat/content.js";
import { fontFrom, plainMd } from "../threads/mods/timeline-terminal-chat/rich.js";
import { messageFont, turnLayout } from "../threads/mods/timeline-terminal-chat/appearance.js";

// Record native layout requests and callbacks without displaying a window.
function element(kind, text) {
  const props = { kind, text, nodes: [] };
  const node = new Proxy({}, { get: (_, key) => {
    if (key === "props") return props;
    return (...args) => {
      if (key === "child") props.nodes.push(args[0].props ?? args[0]);
      else if (key === "children") props.nodes.push(...args[0].map(e => e.props));
      else if (key === "when") { if (args[0]) args[1](node); }
      else props[key] = args[0] ?? true;
      return node;
    };
  } });
  return node;
}
const host = {
  LOOK, THUMB, imageParts, fontFrom, plainMd, messageFont,
  div: () => element("div"), icon: name => element("icon", name), image: path => element("image", path),
  v_flex: () => element("column"), h_flex: () => element("row"),
  TextView: { markdown: (_, text) => element("text", text) },
};
const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/timeline.js", import.meta.url), "utf8");
const prompt = new Function(...Object.keys(host),
  source.replace(/^(?:import |export \{).*$/gm, "").replace(/^export /gm, "") + "\nreturn prompt;")(...Object.values(host));

function render(text, sizes, available = 520, loading = false) {
  const images = sizes.map((_, i) => i + ".png"), clicks = [];
  const geometry = turnLayout(available);
  const width = available + geometry.left + geometry.pad + geometry.right;
  const view = {
    thumb: path => loading ? null : path,
    thumbSize: path => sizes[images.indexOf(path)],
    openPreview: (paths, i) => clicks.push([paths, i]),
  };
  const it = { kind: "user", n: 1, r: { text, images } };
  const tree = prompt(view, it, {}, width, geometry, "test", "You");
  const body = tree.props.nodes[1].nodes[1];
  return { rows: body.nodes, gap: body.gap, clicks, images };
}
const square = { w: 800, h: 800 }, wide = { w: 1200, h: 200 }, tall = { w: 400, h: 1600 };

test("The last square attachment fits entirely above the next author", () => {
  const { rows, clicks, images } = render("Before\n[Image 1]\n[Image 2]", [wide, square]);
  const row = rows.at(-1), frame = row.nodes.at(-1), image = frame.nodes[0];
  assert.equal(row.h, 112);
  assert.deepEqual([frame.w, frame.h], [112, 112]);
  assert.ok(row.flex_none && frame.flex_none && frame.relative && frame.overflow_hidden);
  assert.ok(image.absolute);
  assert.deepEqual([image.left, image.top, image.w, image.h], [0, 0, frame.w, frame.h]);
  frame.on_click({}, {});
  assert.deepEqual(clicks, [[images, 1]]);
});

test("Three wide pictures separated by whitespace share a short row and wrap at the exact width", () => {
  const text = "[Image 2] \r\n [Image 1]\n\n[Image 3]", sizes = [wide, wide, wide];
  const { rows, gap } = render(text, sizes, 516);
  assert.equal(gap, 6);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].gap, rows[0].h], [6, 28]);
  assert.deepEqual(rows[0].nodes.map(n => [n.w, n.h, n.nodes[0].text]),
    [[168, 28, "1.png"], [168, 28, "0.png"], [168, 28, "2.png"]]);
  assert.deepEqual(render(text, sizes, 515).rows.map(r => [r.h, r.nodes.length]), [[28, 2], [28, 1]]);
});

test("A narrow pane, unmarked images and pending sizes all stay within bounds", () => {
  const { rows } = render("Caption", [wide, tall, square], 90);
  assert.deepEqual(rows.slice(0, 3).map(r => [r.nodes[0].w, r.h]), [[90, 15], [28, 112], [90, 90]]);
  assert.equal(rows[3].text, "Caption");
  const loading = render("[Image 1]", [null], 90, true).rows[0];
  assert.deepEqual([loading.nodes[0].w, loading.h], [90, 60]);
  assert.ok(loading.nodes[0].nodes[0].size_full);
});

test("Only blank lines directly after an image are removed, preserving caption indentation and paragraphs", () => {
  const before = "\n  Before", after = "    Caption\n\n  Next paragraph";
  const { rows } = render(before + "\n[Image 1]\r\n \t\r\n" + after + "\n[Image 2]", [wide, square]);
  assert.deepEqual(rows.map(r => r.kind), ["text", "row", "text", "row"]);
  assert.equal(rows[0].text, plainMd(before));
  assert.equal(rows[2].text, plainMd("    Caption") + "\n\n" + plainMd("  Next paragraph"));
});
