// Run the tool rows without GPUI. Count native element requests before layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LOOK } from "../threads/mods/terminal-chat/look.js";
import { withFileRows } from "../threads/mods/terminal-chat/file-links.js";
import * as text from "../threads/mods/terminal-chat/text.js";
import * as rich from "../threads/mods/terminal-chat/rich.js";
import * as flow from "../threads/mods/terminal-chat/flow.js";

const source = readFileSync(new URL("../threads/mods/terminal-chat/timeline.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace(/^export /gm, "");
function fixture() {
  const result = { nodes: 0, colors: [], text: [] };
  const node = () => {
    result.nodes++;
    const el = new Proxy({}, { get: (_, key) => (arg, fn) => {
      if (key === "when" && arg) fn(el);
      if (key === "child" && typeof arg === "string") result.text.push(arg);
      if (key === "text_color") result.colors.push(arg);
      return el;
    } });
    return el;
  };
  const host = { LOOK, ...text, ...rich, ...flow, withFileRows, div: node, h_flex: node, v_flex: node };
  const api = new Function(...Object.keys(host), source + "\nreturn { items, outputLang, shellRuns, detail, C };")(...Object.values(host));
  const draw = (tool, canvas = "#181818") => {
    api.detail({ full: new Set() }, { t: { id: "t", status: "ok", ...tool } }, { canvas, muted: "#666666", dim: "#666666" });
    return result;
  };
  return { ...api, draw };
}

test("Quoted paths keep their extension and quoted patterns cannot start a pipeline", () => {
  const { outputLang, shellRuns } = fixture();
  assert.equal(outputLang('cat "src/foo bar.js"\n'), "js");
  assert.equal(outputLang('sed -n "1,3p" "src/a|b.py"'), "py");
  assert.equal(outputLang("cd src && grep -n 'a|b' 'file name.ts' | head -3"), "ts");
  assert.equal(outputLang('rg "a.js" "lib/a.py"'), "py");
  assert.equal(outputLang("rg --files -g '*.js'"), null);
  assert.equal(outputLang("cat file.js | wc -l"), null);
  assert.equal(outputLang("git log --oneline -1"), null);
  const line = 'cd /tmp/claude-502/s/0277 && grep -n "foo" a.js | head -3 && sleep 20';
  const runs = shellRuns(line);
  assert.equal(runs.map((r) => r.text).join(""), line);
  assert.deepEqual(runs.filter((r) => r.kind === "function").map((r) => r.text), ["cd", "grep", "head", "sleep"]);
  assert.deepEqual(runs.filter((r) => r.kind === "number").map((r) => r.text), ["20"]);
});

test("Dense output and long commands stay intact without creating a native element per token", () => {
  const lines = Array(12).fill("1,".repeat(2047) + "1,");
  lines[0] = "[" + lines[0];
  lines[11] = lines[11].slice(0, -1) + "]";
  const read = fixture().draw({ kind: "read", input: { file_path: "sample.json" }, output: { lines, total: 12 } });
  assert.ok(read.nodes < 4096);
  assert.deepEqual(read.text.slice(1), lines);
  const command = "echo " + "1 ".repeat(20000);
  const shell = fixture().draw({ kind: "command", input: { command } });
  assert.ok(shell.nodes < 4096);
  assert.ok(shell.text.includes(command));
});

test("Output colours follow the canvas while errors stay red", () => {
  const tool = { kind: "read", input: { file_path: "a.js" }, output: { lines: ['const a = "hello";'], total: 1 } };
  const { draw, C } = fixture();
  assert.ok(draw(tool).colors.includes(C.syntax.string));
  const light = fixture().draw(tool, "#ffffff");
  const luminance = (hex) => {
    const rgb = hex.slice(1).match(/../g).map((s) => parseInt(s, 16) / 255);
    const [r, g, b] = rgb.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  assert.ok(new Set(light.colors).size >= 3);
  for (const color of light.colors) assert.ok(1.05 / (luminance(color) + 0.05) >= 4.5);
  const error = fixture().draw({ ...tool, status: "error" });
  assert.ok(error.colors.includes(C.del));
  assert.ok(!error.colors.includes(C.syntax.keyword));
});

test("Only a matching fold title replaces the group header", () => {
  const { items } = fixture();
  const label = "Ran 2 commands";
  const group = { kind: "group", key: "g", label, tools: [{ id: "a" }, { id: "b" }] };
  const rows = (props) => items({ rows: [{ kind: "turn", key: "t", label, items: [group], ...props }],
    open: new Set(["t"]), shut: new Set(), full: new Set() }, 40).map((it) => it.kind);
  for (const props of [{}, { sub: true, interrupted: true }, { sub: true, running: true }, { sub: true, label: "Other" }]) {
    assert.deepEqual(rows(props), ["fold", "group", "end"]);
  }
  assert.deepEqual(rows({ sub: true }), ["fold", "tool", "tool", "end"]);
});
