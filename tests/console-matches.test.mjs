// Check both the visible conversation index and the exact UTF-16 source
// ranges sent to the native Markdown renderer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ledger } from "../threads/mods/timeline-terminal-chat/ledger.js";
import { inlineInk } from "../threads/mods/timeline-terminal-chat/inline.js";
import { plainMd } from "../threads/mods/timeline-terminal-chat/rich.js";
import {
  activeMark, otherMark, findEntries, highlightMatches, matchRanges, toolFields,
} from "../threads/mods/timeline-terminal-chat/search.js";

function painted(source, mode, search, key, field, tool, skip) {
  const calls = [];
  const el = { highlight_range(start, end, color) { calls.push([start, end, color]); return this; } };
  assert.equal(highlightMatches(el, source, mode, search, key, field, tool, skip), el);
  return calls;
}

function slices(source, query, mode) {
  return matchRanges(source, query, mode).map(({ start, end }) => source.slice(start, end));
}

test("Every non-overlapping literal occurrence has its own UTF-16 offset", () => {
  const text = "İ🌘Neo NEO nEo!";
  const items = ledger([{ kind: "user", key: "u", text }]);
  const hits = findEntries(items, " neo ");
  assert.deepEqual(hits.map(h => [h.field, h.match, h.occurrence, h.index, h.offset]), [
    ["body0", "Neo", 0, 0, 3], ["body0", "NEO", 1, 1, 7], ["body0", "nEo", 2, 2, 11],
  ]);
  assert.equal(hits[1].ratio, 7 / text.length);
  assert.deepEqual(matchRanges(text, "neo"), [
    { start: 3, end: 6 }, { start: 7, end: 10 }, { start: 11, end: 14 },
  ]);
  assert.deepEqual(matchRanges("🌘🌘", "🌘"), [{ start: 0, end: 2 }, { start: 2, end: 4 }]);
  assert.deepEqual(matchRanges("aaAAa", "aa"), [{ start: 0, end: 2 }, { start: 2, end: 4 }]);
  const punctuation = "[a-z].*?+()^$|{}\\";
  assert.deepEqual(slices("fake " + punctuation, punctuation), [punctuation]);
  assert.deepEqual(matchRanges(text, ""), []);
});

test("Only the active occurrence receives the active color and navigation can move within a field", () => {
  const text = "🌘Hit + HIT";
  const items = ledger([{ kind: "user", key: "a", text }, { kind: "user", key: "b", text }]);
  const search = { query: "hit", hits: findEntries(items, "hit"), at: 1 };
  assert.notEqual(activeMark, otherMark);
  assert.deepEqual(painted(text, null, search, "user|a", "body0"), [[2, 5, otherMark], [8, 11, activeMark]]);
  assert.deepEqual(painted(text, null, search, "user|b", "body0"), [[2, 5, otherMark], [8, 11, otherMark]]);
  search.at = 0;
  assert.deepEqual(painted(text, null, search, "user|a", "body0"), [[2, 5, activeMark], [8, 11, otherMark]]);
  assert.deepEqual(painted(text, null, null, "user|a", "body0"), []);
  const unsupported = {};
  assert.equal(highlightMatches(unsupported, text, null, search, "user|a", "body0"), unsupported);
});

test("Literal prompt ranges include the escapes inserted by plainMd and preserve hard line breaks", () => {
  const text = "  🌘 [A+B] & `tool`\r\n  [a+b]";
  const source = plainMd(text);
  const items = ledger([{ kind: "user", key: "u", text }]);
  const search = { query: "[a+b]", hits: findEntries(items, "[a+b]"), at: 1 };
  assert.deepEqual(slices(source, "[a+b]", "literal"), ["\\[A\\+B\\]", "\\[a\\+b\\]"]);
  assert.deepEqual(slices(source, "& `tool`", "literal"), ["\\& \\`tool\\`"]);
  assert.deepEqual(slices(source, "\n  [", "literal"), ["  \n\u00a0\u00a0\\["]);
  assert.deepEqual(painted(source, "literal", search, "user|u", "body0"), [
    [5, 13, otherMark], [source.length - 8, source.length, activeMark],
  ]);
});

test("Markdown navigation ignores formatting marks and link destinations but counts the label and inline code", () => {
  const md = "💡 **Find** [find](https://example.test/hidden/find) `FiNd`";
  const items = ledger([{ kind: "reply", key: "r", text: md }]);
  const hits = findEntries(items, "find");
  assert.deepEqual(hits.map(h => [h.field, h.match, h.offset]), [
    ["body", "Find", 3], ["body", "find", 8], ["body", "FiNd", 13],
  ]);
  assert.deepEqual(slices(md, "find", "markdown"), ["Find", "find", "FiNd"]);
  assert.deepEqual(slices(md, "hidden", "markdown"), []);
  assert.deepEqual(findEntries(items, "hidden"), []);
  assert.deepEqual(slices(md, "find find", "markdown"), ["Find** [find"]);
  assert.equal(hits[2].offset, "💡 Find find ".length);
});

test("inlineInk positions skip generated tags and map escaped operators and HTML entities back to source", () => {
  const md = "檢查 `x<y && v>1`，再看 `X<Y && V>1`。";
  const query = "x<y && v>1";
  const source = inlineInk(md);
  assert.ok(source?.includes("<mark"));
  const items = ledger([{ kind: "reply", key: "r", text: md }]);
  const search = { query, hits: findEntries(items, query), at: 1 };
  const first = "x&lt;y &amp;&amp; v&gt;1", second = "X&lt;Y &amp;&amp; V&gt;1";
  assert.deepEqual(slices(source, query, "inline"), [first, second]);
  assert.deepEqual(slices(source, "mark", "inline"), []);
  assert.deepEqual(slices(source, "18181b01", "inline"), []);
  assert.deepEqual(painted(source, "inline", search, "md|r:0", "body"), [
    [source.indexOf(first), source.indexOf(first) + first.length, otherMark],
    [source.indexOf(second), source.indexOf(second) + second.length, activeMark],
  ]);
  assert.deepEqual(slices(inlineInk("前 `a+b.c` 後"), "a+b.c", "inline"), ["a\\+b\\.c"]);
});

test("A prompt split by an image has independent fields and excludes attachment paths and placeholders", () => {
  const text = "note [Image 1]NOTE note";
  const items = ledger([{ kind: "user", key: "u", text, images: ["C:/private.png"] }]);
  const hits = findEntries(items, "note");
  assert.deepEqual(hits.map(h => [h.field, h.occurrence, h.index, h.offset]), [
    ["body0", 0, 0, 0], ["body2", 1, 0, 0], ["body2", 2, 1, 5],
  ]);
  assert.deepEqual(findEntries(items, "private"), []);
  assert.deepEqual(findEntries(items, "Image 1"), []);
  const search = { query: "note", hits, at: 1 };
  assert.deepEqual(painted("note ", "literal", search, "user|u", "body0"), [[0, 4, otherMark]]);
  assert.deepEqual(painted("NOTE note", "literal", search, "user|u", "body2"), [[0, 4, activeMark], [5, 9, otherMark]]);
});

test("Tool occurrences stay separate from siblings in the same group and from surrounding prose", () => {
  const tools = ["a", "b"].map(id => ({
    id, status: "ok", name: "mcp__local__Lookup", target: "find files",
    input: { command: "find logs" }, output: { lines: ["find", "FIND"] },
  }));
  const items = ledger([
    { kind: "user", key: "u", text: "Find" },
    { kind: "turn", key: "t", items: [{ kind: "group", tools }] },
    { kind: "reply", key: "r", parts: [{ md: "Find" }, { code: "find find" }] },
  ]);
  assert.deepEqual(toolFields(tools[0]), { name: "Lookup", description: "find files", title: "find logs", output: "find\nFIND" });
  const hits = findEntries(items, "find");
  assert.deepEqual(hits.map(h => h.kind), ["user", ...Array(8).fill("ops"), "md", "code", "code"]);
  for (const id of ["a", "b"]) {
    assert.deepEqual(hits.filter(h => h.tool === id).map(h => [h.field, h.occurrence, h.index]), [
      ["description", 0, 0], ["title", 1, 0], ["output", 2, 0], ["output", 3, 1],
    ]);
  }
  const search = { query: "find", hits, at: 7 };
  assert.deepEqual(painted("find\nFIND", null, search, "ops|a", "output", "a"), [[0, 4, otherMark], [5, 9, otherMark]]);
  assert.deepEqual(painted("find\nFIND", null, search, "ops|a", "output", "b"), [[0, 4, activeMark], [5, 9, otherMark]]);
  assert.deepEqual(painted("find logs", null, search, "ops|a", "title", "b"), [[0, 4, otherMark]]);
  assert.deepEqual(painted("Find", null, search, "md|r:0", "body"), [[0, 4, otherMark]]);
  assert.deepEqual(findEntries(items, "local"), []);
});

test("A cropped tool preview offsets its active index by omitted occurrences, including repeated hits in a line", () => {
  const lines = ["hit hit", ...Array(90).fill("unrelated"), "hit", "HIT", "hit"];
  const tool = { id: "cmd", kind: "bash", name: "Bash", input: { command: "run" }, output: { lines } };
  const items = ledger([{ kind: "turn", key: "t", items: [{ kind: "tool", tool }] }]);
  const search = { query: "hit", hits: findEntries(items, "hit"), at: 3 };
  const excerpt = lines.slice(-3).join("\n");
  const paint = () => painted(excerpt, null, search, "ops|cmd", "output", "cmd", 2);
  assert.deepEqual(paint(), [[0, 3, otherMark], [4, 7, activeMark], [8, 11, otherMark]]);
  search.at = 1;
  assert.deepEqual(paint(), [[0, 3, otherMark], [4, 7, otherMark], [8, 11, otherMark]]);
});

test("A repeated command description does not duplicate its title and successful edits search the visible diff", () => {
  const tool = { id: "edit", kind: "edit", name: "Edit", status: "ok", target: "src/file.js",
    input: { file_path: "src/file.js" }, output: { lines: ["internal summary"] },
    diff: { lines: ["- old", "+ new"] } };
  const items = ledger([{ kind: "turn", key: "t", items: [{ kind: "tool", tool }] }]);
  assert.deepEqual(findEntries(items, "src/file.js").map(h => h.field), ["title"]);
  assert.deepEqual(findEntries(items, "internal"), []);
  assert.deepEqual(findEntries(items, "+ new").map(h => [h.field, h.offset]), [["output", 6]]);
});

test("Collapsed terminal commands keep separate output fields with one shared title", () => {
  const items = ledger(["a", "b"].map(key => ({
    key, kind: "command", name: "/model", args: "Sonnet", output: { text: "Switched to Sonnet" },
  })));
  const hits = findEntries(items, "sonnet");
  assert.deepEqual(hits.map(h => [h.key, h.field, h.occurrence, h.index]), [
    ["command|a", "title", 0, 0], ["command|a", "out0", 1, 0], ["command|a", "out1", 2, 0],
  ]);
  const search = { query: "sonnet", hits, at: 2 };
  assert.deepEqual(painted("Switched to Sonnet", null, search, "command|a", "out0"), [[12, 18, otherMark]]);
  assert.deepEqual(painted("Switched to Sonnet", null, search, "command|a", "out1"), [[12, 18, activeMark]]);
});

test("A pasted query larger than a regular expression can match an equally long body", () => {
  const query = "a+b?[]".repeat(14000);
  const items = ledger([{ kind: "user", key: "u", text: query }]);
  const hits = findEntries(items, query);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].offset, 0);
  assert.equal(hits[0].match, query.slice(0, 96));
  assert.deepEqual(matchRanges("İ" + query, query), [{ start: 1, end: 1 + query.length }]);
  assert.deepEqual(matchRanges(query, query), [{ start: 0, end: query.length }]);
  assert.deepEqual(matchRanges(query.toUpperCase(), query), [{ start: 0, end: query.length }]);
  assert.deepEqual(matchRanges(query + query, query), [{ start: 0, end: query.length }, { start: query.length, end: 2 * query.length }]);
  assert.deepEqual(matchRanges(query, query + "?"), []);
});
