// Run the same search and navigation code as the native pane, without a terminal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findEntries, revealEntry } from "../threads/mods/timeline-terminal-chat/search.js";
import { ScrollRange } from "../threads/mods/timeline-terminal-chat/scroll.js";
import { ledger, pageOf } from "../threads/mods/timeline-terminal-chat/ledger.js";
import { askAnswers, askQuestions, buildTimeline } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { bindings, keyContext, wantedKeys } from "../threads/mods/timeline-terminal-chat/keys.js";

const user = (uuid, content) => ({ type: "user", uuid, message: { role: "user", content } });
const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/main.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace("export default class", "class");
// Model the native handle's nearest-edge reveal, variable row heights and
// wrapped file rows. Offsets are in layout px even on a scaled display.
function element() {
  const props = {};
  return new Proxy({ props }, {
    get: (target, op, api) => op === "props" ? props : (value, callback) => {
      props[op] = ["on_mouse_down", "on_mouse_up", "on_window_mouse_up"].includes(op) ? callback : value;
      return api;
    },
  });
}

function scrollHandle(height = 400) {
  let offset = 0, content = 0, target;
  return {
    calls: 0, offset: () => ({ y: offset }), content_size: () => ({ height: Math.max(content, height) }),
    viewport_size: () => ({ height }), set(y) { offset = y; },
    scroll_to_item(i) { this.calls++; target = i; },
    layout(el) {
      this.events = el.props;
      content = 0;
      const bounds = el.props.children.map(({ props: p }) => {
        const top = content + (p.mt ?? 0);
        const bottom = top + (p.h ?? p.child?.r?.height ?? 68);
        content = bottom + (p.mb ?? 0);
        return { key: p.child?.key, top, bottom, resize: p.on_size_change, id: p.id };
      });
      if (target != null) {
        const { top, bottom } = bounds[target];
        offset = Math.min(top, Math.max(offset, bottom - height));
        target = null;
      }
      offset = Math.max(0, Math.min(offset, content - height));
      return bounds;
    },
  };
}

const host = {
  View: class {}, Diagrams: class {}, appHome: () => "C:/demo", exec: () => assert.fail("unexpected exec"),
  findEntries, revealEntry, ledger, wantedKeys, keyContext, pageOf, ScrollRange,
  div: element, v_flex: element, h_flex: element, idOf: key => key, TS: { meta: () => 12 },
  draw: (_view, it) => it, prepareMotion() {}, presentPage: items => items,
  historySkeleton: (t, w, loading, retry) => element().h(168),
  withFileRows: items => items.flatMap(it => it.r.file ? [it, { kind: "file", origin: it.key, key: "file|" + it.key, r: { height: 32 } }] : [it]),
};
const Console = new Function(...Object.keys(host), source + "\nreturn TimelineTerminalChat;")(...Object.values(host));

function fixture(rows = []) {
  const tasks = [], timers = [];
  const cx = {
    notify() {}, stop_propagation() {},
    timer: { after: (delay, fn) => timers.push({ delay, fn }) },
    spawn: fn => tasks.push(fn(cx)),
  };
  const focus = [];
  const query = { value: () => query.text, set_value: text => { query.text = text; },
    focus: () => focus.push("search"), set_selected_range: range => { query.selection = range; } };
  const v = new Console();
  v.reset(null);
  const draft = { text: "中文 🌘", range: { start: 1, end: 4 } };
  Object.assign(v, {
    rows, sourceReady: () => true, sess: { id: "one", cwd: "C:/demo" },
    input: { value: () => draft.text, selected_range: () => draft.range, focus: () => focus.push("draft") },
    list: { offset: () => ({ y: 826 }) }, searchList: {}, searchInput: query,
    pinned: false, firstKey: "user|u:here", pageAnchor: "user|u:here",
    status: "working", stopTurn: () => assert.fail("must not interrupt the terminal"),
  });
  return {
    v, cx, query, focus, draft,
    search(text) { query.set_value(text); v.updateSearch(cx); },
    keys(key) { return v.keyDown({ keystroke: key }, cx); },
    tick() { for (const { fn } of timers.splice(0)) fn(cx); },
    async settle() { while (tasks.length) await tasks.shift(); },
  };
}

test("Search is case-insensitive, literal and restricted to readable entries", () => {
  const text = "文件 [issue.*] 之後";
  const entries = ledger([
    { kind: "user", key: "u", text },
    { kind: "reply", key: "r", parts: [{ md: "ISSUE.txt" }, { code: "[ISSUE.*]" }] },
    { kind: "command", key: "cmd", name: "/model", args: "demo", output: { md: "Changed model" } },
    { kind: "bash", key: "test", command: "pwd", output: { lines: ["workdir"] } },
    { kind: "hc", key: "sub", text: "Analysis complete", raw: "secret" },
    { kind: "pending", key: "pending", text: "secret" },
    { kind: "turn", key: "thought", items: [{ kind: "thinking", text: "secret" }] },
  ]);
  const find = q => findEntries(entries, q).map(hit => hit.kind);
  assert.deepEqual(find("[issue.*]"), ["user", "code"]);
  assert.deepEqual(find("文件"), ["user"]);
  assert.deepEqual(find("issue.txt"), ["md"]);
  assert.deepEqual(find("changed MODEL"), ["command"]);
  assert.deepEqual(find("workdir"), ["bash"]);
  assert.deepEqual(find("Analysis"), ["hc"]);
  assert.deepEqual(find("secret"), []);
  assert.deepEqual(find("  "), []);
  assert.deepEqual(find("["), ["user", "code"]);
  assert.deepEqual(find("a+b?(c)"), []);
  assert.deepEqual(find("x".repeat(81920)), []);
});

test("Question tools match displayed questions and answers, without searching private metadata", () => {
  const tool = { id: "ask", kind: "ask", input: { questions: [{ question: "Location?" }] },
    result: { answers: { "Location?": "Taipei" }, hidden: "secret" } };
  const items = ledger([{ key: "turn", kind: "turn", items: [{ kind: "tool", tool }] }]);
  const find = q => findEntries(items, q, { askQuestions, askAnswers });
  assert.equal(find("location")[0].tool, "ask");
  assert.equal(find("taipei")[0].match, "Taipei");
  assert.equal(find("secret").length, 0);
});

test("Ctrl+F and Esc leave an in-progress draft alone and keep an IME in control", () => {
  const f = fixture([{ key: "here", kind: "user", text: "草稿" }]);
  const { v, cx } = f;
  assert.ok(bindings().some(b => b.keystroke === "ctrl-f" && b.context === "TimelineTerminalChatCtrlF > Input"));
  assert.ok(keyContext(v.wantedKeys()).includes("TimelineTerminalChatCtrlF"));
  assert.equal(v.keyDown({ key: "ctrl-f", isComposing: true }, cx), false);
  assert.equal(f.keys("ctrl-f"), true);
  f.tick();
  assert.deepEqual(f.focus, ["search"]);
  assert.deepEqual([...v.wantedKeys()], ["up", "down", "escape", "ctrl-f"]);
  f.search("草稿");
  assert.equal(v.search.at, 0);
  f.keys("ctrl-f");
  assert.deepEqual(f.query.selection, { start: 0, end: 2 });
  assert.equal(v.keyDown({ key: "escape", composing: true }, cx), false);
  assert.ok(v.search);
  v.submit(cx);
  f.keys("escape");
  f.tick();
  assert.equal(v.search, null);
  assert.equal(f.focus.at(-1), "draft");
  assert.deepEqual(f.draft, { text: "中文 🌘", range: { start: 1, end: 4 } });
});

test("1,201 turns, folded matches and new output keep a separate reading position", () => {
  const rows = [];
  for (let i = 1; i <= 1201; ++i) {
    rows.push({ kind: "user", text: "Question " + i, key: "u:" + i });
    rows.push({ kind: "reply", text: i === 2 || i === 1201 ? "needle" : "Answer " + i, key: "r:" + i });
  }
  const f = fixture(rows), { v, cx } = f;
  const original = v.list;
  v.open.add("before");
  v.folded.add("u:2");
  v.pageAnchor = "user|u:775";
  v.openSearch(cx);
  f.search("needle");
  assert.equal(v.search.hits.length, 2);
  assert.equal(v.search.hits[v.search.at].n, 1201);
  assert.equal(v.list, v.searchList);
  f.keys("up");
  assert.equal(v.search.hits[v.search.at].n, 2);
  assert.equal(v.folded.has("u:2"), false);
  const context = pageOf(ledger(rows, v), v.pageAnchor).rows;
  assert.equal(context[3].md, "needle");
  assert.equal(context[0].r.text, "Question 1");
  assert.equal(context[4].r.text, "Question 3");
  f.keys("up");
  assert.equal(v.search.at, 1);
  f.keys("down");
  assert.equal(v.search.at, 0);
  v.rows = [...rows, { kind: "reply", text: "needle", key: "new" }];
  v.fresh++;
  assert.equal(v.search.rows.length, 2402);
  assert.equal(v.search.at, 0);
  v.open.add("during");
  v.closeSearch(cx);
  assert.equal(v.list, original);
  assert.equal(v.list.offset().y, 826);
  assert.equal(v.pageAnchor, "user|u:775");
  assert.deepEqual([...v.folded], ["u:2"]);
  assert.deepEqual([...v.open], ["before"]);
  assert.equal(v.fresh, 1);
});

test("Searching a folded turn reveals the matching hc card or the following answer, then restores both folds", () => {
  const rows = [
    { kind: "user", key: "q", text: "Review" },
    { kind: "hc", key: "h", text: "Report\nFound the needle" },
    { kind: "reply", key: "a", text: "Confirmed the needle" },
    { kind: "user", key: "next", text: "Next" },
  ];
  const f = fixture(rows), { v, cx } = f;
  v.folded = new Set(["q", "next"]);
  v.openSearch(cx);
  f.search("needle");
  assert.deepEqual(v.search.hits.map(h => [h.kind, h.turnKey, h.n]), [["hc", "q", 1], ["md", "q", 1]]);
  assert.deepEqual([...v.folded], ["next"]);
  assert.equal(v.open.has("hc|h"), false);
  f.keys("up");
  assert.deepEqual([...v.folded], ["next"]);
  assert.deepEqual([...v.open], ["hc|h"]);
  const card = pageOf(ledger(rows, v), v.pageAnchor, 1).rows[0];
  assert.equal(card.key, "hc|h");
  assert.equal(card.turnKey, "q");
  f.keys("escape");
  assert.deepEqual([...v.folded], ["q", "next"]);
  assert.equal(v.open.size, 0);
});

test("A hidden tool on a later group page opens only for that match", () => {
  const tools = Array.from({ length: 19 }, (_, index) => ({
    name: "Bash", id: "op" + index, status: "ok", input: { command: "echo " + index },
    output: { lines: [index === 15 ? "line containing DEMO" : "unrelated"] },
  }));
  const f = fixture([{ key: "u", kind: "user", text: "search" },
    { key: "group", kind: "turn", items: [{ kind: "group", tools }] }]);
  const { v, cx } = f;
  v.quiet = true;
  v.folded.add("u");
  v.fileGroups.set("ops|op0", 0);
  v.openSearch(cx);
  f.search("demo");
  assert.deepEqual([...v.open], ["op15", "ops|op0"]);
  assert.equal(v.fileGroups.get("ops|op0"), 10);
  assert.equal(v.folded.size, 0);
  assert.equal(v.quiet, false);
  assert.equal(v.search.hits[0].match, "DEMO");
  f.search("echo 0");
  assert.deepEqual([...v.open], ["op0", "ops|op0"]);
  const position = v.pageAnchor;
  f.search("not found");
  assert.equal(v.search.hits.length, 0);
  assert.equal(v.search.at, -1);
  assert.equal(v.quiet, false);
  assert.equal(v.pageAnchor, position);
  assert.deepEqual([...v.open], ["op0", "ops|op0"]);
  v.closeSearch(cx);
  assert.equal(v.quiet, true);
  assert.deepEqual([...v.folded], ["u"]);
  assert.equal(v.fileGroups.get("ops|op0"), 0);
  assert.equal(v.open.size, 0);
});

function historical(older, text = "match in current tail") {
  const records = [user("now", text)];
  const f = fixture(buildTimeline(records).rows);
  f.v.log = { start: 2, end: 3, path: "fixture", records };
  f.v.p = { buildTimeline, Log: class { async older() { return older(this); } } };
  f.v.pinned = true;
  f.v.pageAnchor = null;
  f.v.firstKey = "user|u:now";
  f.v.openSearch(f.cx);
  return f;
}

test("History scans paginate a private log without moving the live transcript cursor", async () => {
  const f = historical(log => {
    log.records.unshift(user("old-" + log.start, "earlier match " + log.start));
    log.start--;
    return 1;
  });
  const { v, cx } = f;
  f.search("match");
  assert.equal(v.search.loading, true);
  f.tick();
  await f.settle();
  assert.equal(v.search.loading, false);
  assert.equal(v.search.hits.length, 3);
  assert.equal(v.search.at, 2);
  assert.equal(v.log.start, 2);
  assert.equal(v.log.records.length, 1);
  assert.equal(v.rows.length, 1);
  assert.equal(ledger(v.rows, v)[0].n, 3, "the live rail keeps the number discovered by search");
  assert.equal(ledger(v.search.rows, v)[0].n, 1);
  f.search("earlier");
  assert.equal(v.search.hits.length, 2);
  v.fresh = 3;
  v.closeSearch(cx);
  assert.equal(v.pinned, false);
  assert.equal(v.pageAnchor, "user|u:now");
  assert.equal(v.fresh, 3);
});

test("Switching session or dismissing search invalidates a late older-page read", async () => {
  for (const reset of [false, true]) {
    let release;
    const f = historical(log => new Promise(resolve => {
      release = () => { log.start = 0; log.records.unshift(user("older", "match")); resolve(1); };
    }));
    f.search("match");
    f.tick();
    const old = f.v.search;
    if (reset) f.v.reset(null);
    else f.v.closeSearch(f.cx);
    release();
    await f.settle();
    assert.equal(f.v.search, null);
    assert.equal(old.hits.length, 1);
    assert.equal(f.v.rows.length, reset ? 0 : 1);
  }
});

test("An unreadable earlier segment shows partial results without a retry loop", async () => {
  let calls = 0;
  const f = historical(() => { calls++; return 0; });
  f.search("match");
  f.tick();
  await f.settle();
  assert.equal(f.v.search.error, "Earlier history unavailable");
  assert.equal(f.v.search.hits.length, 1);
  f.search("earlier");
  f.tick();
  await f.settle();
  assert.equal(calls, 1);
});

test("Recovered history stays searchable if the following page fails", async () => {
  const f = historical(log => {
    if (log.start === 1) throw new Error("unavailable");
    log.records.unshift(user("recovered", "earlier match"));
    log.start--;
    return 1;
  });
  f.search("match");
  f.tick();
  await f.settle();
  assert.equal(f.v.search.error, "Earlier history unavailable");
  assert.equal(f.v.search.hits.length, 2);
  assert.equal(f.v.search.at, 1);
  f.search("earlier");
  assert.equal(f.v.search.hits.length, 1);
  assert.equal(f.v.log.records.length, 1);
});

test("A new message during search does not move a scrolled page with no explicit anchor", () => {
  const f = fixture([{ key: "u:here", kind: "user", text: "first" }]);
  const { v } = f;
  v.pageAnchor = null;
  f.keys("ctrl-f");
  f.search("first");
  v.fresh = 1;
  f.keys("escape");
  assert.equal(v.pageAnchor, "user|u:here");
  assert.equal(v.pinned, false);
});

test("A prose match uses the visible offset and excludes formatting syntax", () => {
  const hits = findEntries([{ key: "x", kind: "md", md: "**結果** 請查看 `review.md`。" }], "請查看");
  assert.equal(hits[0].offset, "結果 ".length);
  assert.equal(hits[0].match, "請查看");
});

function scrolling(rows) {
  const f = fixture(rows);
  const { v, cx } = f;
  const live = scrollHandle(), results = scrollHandle();
  Object.assign(v, { W: 900, H: 500, z: 1.25, list: live, searchList: results, pageAnchor: "user|u:70", seek: null });
  const render = () => v.list.layout(v.renderLedger({}, 860, 20, false, cx));
  v.consoleFocus = { focus() {} };
  const base = render().find(row => row.key === "user|u:70").top;
  live.set(base + 710);
  v.openSearch(cx);
  render();
  return { ...f, live, results, render };
}

const longRows = () => Array.from({ length: 206 }, (_, i) => ({
  key: "u:" + i, kind: "user", text: i === 103 ? "needle" : "note " + i,
  height: 44 + i % 11 * 7, file: true,
}));

test("Search retains context on both sides and never seeks again on ordinary renders", () => {
  const f = scrolling(longRows());
  const { v, results, render } = f;
  assert.equal(results.offset().y, f.live.offset().y, "opening search keeps the live transcript at the same offset");
  f.search("needle");
  const rows = render();
  const match = rows.find(it => it.key === "user|u:103");
  assert.equal(match.top - results.offset().y, 140);
  assert.ok(rows.some(it => it.key === "user|u:102"));
  assert.ok(rows.some(it => it.key === "user|u:104"));
  assert.ok(!rows.some(it => it.id === "older" || it.id === "newer"));
  const count = results.calls;
  const manual = results.offset().y + 90;
  results.set(manual);
  render();
  assert.equal(results.calls, count);
  assert.equal(results.offset().y, manual);
  assert.equal(v.pageRows.length, 48);
});

// The native scroll position is global. Only the nearby controls need to
// exist, but none of the viewport should be left on either spacer.
const bottomOf = list => list.content_size().height - list.viewport_size().height;
function covered(rows, list) {
  const controls = rows.filter(row => row.key);
  const y = list.offset().y, end = y + list.viewport_size().height;
  assert.ok(controls.length && controls.length <= 96, "render at most 48 rows with one file each");
  assert.ok(controls[0].top <= y + 17 && controls.at(-1).bottom >= end - 12,
    "real rows must cover the viewport between the two insets");
  assert.ok(controls.some(row => row.bottom > y && row.top < end), "the thumb cannot land in a spacer");
}

// Model the initial native measurement of each visible row after layout.
function measure(f, rows) {
  for (const row of rows) {
    if (row.key) row.resize({ height: (row.bottom - row.top) * f.v.z }, f.cx);
  }
  f.tick();
  return f.render();
}

for (const search of [false, true]) {
  const mode = search ? "Search" : "Live reading";
  test(mode + " scrolls through the full range in both directions without shifting visible rows", () => {
    const f = scrolling(longRows());
    const { v, cx, render } = f;
    if (search) f.search("needle");
    else f.keys("escape");
    f.tick();
    const list = v.list;
    let rows = measure(f, render());
    for (const direction of [-1, 1, -1]) {
      let turns = 0;
      while (direction < 0 ? list.offset().y > 0 : list.offset().y < bottomOf(list)) {
        assert.ok(++turns < 250, "smooth scrolling must make progress");
        const y = Math.max(0, Math.min(bottomOf(list), list.offset().y + direction * 182));
        // A normal wheel step shares at least one visible row with the
        // previous frame. Its Y should change only by the wheel distance.
        const shared = rows.find(row => row.key && row.bottom > y && row.top < y + list.viewport_size().height);
        assert.ok(shared);
        list.set(y);
        v.scrolled(cx, -direction);
        v.scrolled(cx, -direction);
        f.tick();
        rows = measure(f, render());
        covered(rows, list);
        const after = rows.find(row => row.key === shared.key);
        assert.ok(after, "the shared row is still on screen");
        assert.equal(after.top - list.offset().y, shared.top - y, "a window change must not jump");
      }
      if (direction < 0) assert.equal(rows.find(r => r.key).key, "user|u:0");
      else {
        assert.equal(rows.findLast(r => r.key).key, "file|user|u:205");
        const measured = longRows().reduce((sum, r) => sum + r.height + 32, 17 + 12);
        assert.equal(list.content_size().height, measured, "once traversed, all row and file heights count exactly once");
      }
      if (!search) assert.equal(v.pinned, direction > 0);
    }
  });

  test(mode + " can drag straight to either end or any intermediate stop in a single gesture", () => {
    const f = scrolling(longRows());
    const { v, cx, render, live } = f;
    if (!search) f.keys("escape");
    f.tick();
    const list = v.list, original = live.offset().y;
    let rows = measure(f, render());
    assert.ok(list.content_size().height > 206 * 44, "include rows outside the visible window in the native scroll range");
    v.fresh = 2;
    for (const fraction of [1, 0, 0.8, 0.1, 0.5, 1]) {
      const events = list.events;
      events.on_mouse_down({}, cx);
      list.set(Math.round(fraction * bottomOf(list)));
      events.on_window_mouse_move({ pressed_button: "left" }, cx);
      events.on_window_mouse_up({}, cx);
      f.tick();
      rows = measure(f, render());
      covered(rows, list);
      if (fraction === 0) {
        assert.equal(list.offset().y, 0);
        assert.equal(rows.find(row => row.key).key, "user|u:0");
      } else if (fraction === 1) {
        assert.equal(list.offset().y, bottomOf(list));
        assert.equal(rows.findLast(row => row.key).key, "file|user|u:205");
      } else {
        assert.ok(Math.abs(list.offset().y / bottomOf(list) - fraction) < 0.1, "settle near the requested fraction");
      }
      if (search) assert.equal(live.offset().y, original, "search has an independent handle");
      else {
        assert.equal(v.pinned, fraction === 1);
        assert.equal(v.fresh, 0);
      }
    }
  });
}

test("Blank and missing queries scroll independently, even with a late wheel event on Escape", () => {
  const f = scrolling(longRows());
  const { v, results, render, cx, live } = f;
  const original = live.offset().y;
  for (const query of ["", "missing"]) {
    f.search(query);
    render();
    assert.equal(v.list, results);
    results.set(query ? bottomOf(results) : 0);
    v.scrolled(cx, query ? -1 : 1);
    f.tick();
    const rows = render();
    covered(rows, results);
    assert.equal(query ? v.tail : v.firstKey, query ? "file|user|u:205" : "user|u:0");
  }
  v.scrolled(cx, 1);
  f.keys("escape");
  f.tick();
  const ordinary = render();
  assert.equal(v.list, live);
  assert.equal(live.offset().y, original);
  assert.equal(v.firstKey, "user|u:70");
  assert.ok(!ordinary.some(row => row.id === "older" || row.id === "newer"));
});

test("A long result settles once after measuring in scaled pixels; user scrolling cancels delayed adjustments", () => {
  const items = longRows();
  items[103].height = 1900;
  const f = scrolling(items), { v, results, render, cx } = f;
  f.search("needle");
  v.search.hits[0].ratio = 0.8;
  v.moveSearch(0, cx);
  const match = render().find(it => it.key === "user|u:103");
  match.resize({ height: items[103].height * v.z }, cx);
  const row = render().find(it => it.key === "user|u:103");
  assert.equal(row.top + 0.8 * items[103].height - results.offset().y, 140);
  v.moveSearch(0, cx);
  const pending = render().find(it => it.key === "user|u:103");
  const calls = results.calls;
  pending.resize({ height: 4000 }, cx);
  assert.ok(v.seek?.corrected);
  v.scrolled(cx);
  f.tick();
  render();
  assert.equal(results.calls, calls);
});

test("The exact occurrence survives prepending older matches in the same search", async () => {
  const f = historical(log => {
    log.records.unshift(user("old-" + log.start, "match before"));
    log.start--;
    return 1;
  }, "match one, MATCH two, match three");
  f.search("match");
  f.keys("up");
  const { v } = f;
  const before = v.search.hits[v.search.at];
  assert.equal(before.occurrence, 1);
  assert.equal(before.offset, 11);
  v.seek = null;
  f.tick();
  await f.settle();
  const after = v.search.hits[v.search.at];
  assert.equal(v.search.at, 3);
  assert.equal(after.key, before.key);
  assert.equal(after.occurrence, 1);
  assert.equal(after.match, "MATCH");
  assert.equal(v.seek, null);
});

test("Scrolling up before entering a query loads one earlier range at a time into the private log", async () => {
  let calls = 0;
  const f = historical(log => {
    ++calls;
    log.records.unshift(...Array.from({ length: 60 }, (_, i) => user(log.start + "-" + i, "older " + i)));
    log.start--;
    return 60;
  });
  const { v, cx } = f;
  v.W = 900; v.H = 500;
  v.list = v.searchList = scrollHandle();
  const render = () => v.list.layout(v.renderLedger({}, 860, 20, false, cx));
  render();
  v.scrolled(cx, 1);
  f.tick();
  await f.settle();
  render();
  assert.equal(calls, 1);
  assert.equal(v.search.history.start, 1);
  assert.equal(v.pageRows.length, 48);
  assert.equal(v.pageRows.findLast(it => it.kind === "user").key, "user|u:now");
  assert.equal(v.log.start, 2);
  assert.equal(v.log.records.length, 1);
  f.search("older");
  f.tick();
  await f.settle();
  assert.equal(calls, 2);
  assert.equal(v.search.hits.length, 120);
  assert.equal(v.log.start, 2);
});

test("A width change repositions the active match until the user scrolls manually", () => {
  const f = scrolling(longRows());
  const { v, results, render, cx } = f;
  f.search("needle");
  render();
  const count = results.calls;
  const resize = width => results.layout(v.renderLedger({}, width, 10, false, cx));
  const smaller = resize(360);
  const hit = smaller.find(it => it.key === "user|u:103");
  assert.equal(results.calls, count + 1);
  assert.equal(hit.top - results.offset().y, 140);
  results.set(results.offset().y - 40);
  const manual = hit.top - results.offset().y;
  v.scrolled(cx, 1);
  f.tick();
  const wider = resize(810);
  const same = wider.find(it => it.key === hit.key);
  assert.equal(same.top - results.offset().y, manual, "resizing must not return the hit to the search target");
  assert.equal(results.calls, count + 1);
});

test("Find follows focus in the transcript and is never a global or terminal binding", () => {
  const f = fixture([{ key: "here", kind: "user", text: "草稿" }]);
  const { v, cx } = f;
  const find = bindings().filter(b => b.keystroke === "ctrl-f");
  assert.deepEqual(find.map(b => b.context).sort(), ["TimelineTerminalChatCtrlF > Input", "TimelineTerminalChatView"]);
  assert.equal(bindings().some(b => b.keystroke === "ctrl-shift-f"), false);
  let focused, context, raw, action;
  v.consoleFocus = { focus() { focused = this; } };
  const root = {
    track_focus(handle) { this.handle = handle; return this; },
    on_mouse_down(_button, cb) { this.press = cb; return this; },
    key_context(name) { context = name; return this; },
    on_action(name, cb) { action = {name,cb}; return this; },
    on_key_down(cb) { raw = cb; return this; },
  };
  v.bindConsoleFind(root);
  assert.equal(context, "TimelineTerminalChatView");
  assert.equal(root.handle, v.consoleFocus);
  const binding = find.find(b => b.context === context);
  assert.equal(action.name, binding.action);
  v.list = scrollHandle();
  const log = v.renderLedger({}, 800, 16, false, cx);
  log.props.on_mouse_down({ local_position: { x: 120, y: 1851 } });
  root.press({ local_position: { x: 120, y: 125 } });
  assert.deepEqual(v.filePoint, { x: 120, y: 125 });
  assert.equal(focused, root.handle);
  raw({keystroke:"escape"}, cx);
  raw({keystroke:"ctrl-shift-f"}, cx);
  raw({key:"f",modifiers:{control:true,shift:true}}, cx);
  raw({keystroke:"ctrl-f",composing:true}, cx);
  assert.ok(!v.search);
  action.cb({}, cx);
  f.tick();
  assert.ok(v.search);
  f.search("草稿");
  raw({keystroke:"ctrl-f"}, cx);
  assert.deepEqual(f.query.selection, {start:0,end:2});
  raw({keystroke:"escape"}, cx);
  assert.equal(v.search, null);
  raw({keystroke:"ctrl-f"}, cx);
  assert.ok(v.search);
  v.closeSearch(cx);
  v.preview = {};
  assert.equal(v.bindConsoleFind(null), null);
  v.preview = null;
  v.menu = {kind:"reading"};
  assert.equal(v.bindConsoleFind(null), null);
});

test("New output follows the end without moving someone reading an earlier part of the log", () => {
  const f = scrolling(longRows());
  const { v, live, cx, render } = f;
  f.keys("escape");
  f.tick();
  const rows = measure(f, render());
  const anchor = rows.find(row => row.key && row.bottom > live.offset().y);
  const y = anchor.top - live.offset().y;
  const append = i => { v.rows = [...v.rows, { key: "u:" + i, kind: "user", text: "new", height: 92, file: true }]; };
  append(206);
  const updated = render();
  assert.equal(updated.find(row => row.key === anchor.key).top - live.offset().y, y);
  assert.equal(v.pinned, false);
  live.set(bottomOf(live));
  v.scrolled(cx, -1);
  f.tick();
  assert.equal(render().findLast(row => row.key).key, "file|user|u:206");
  assert.equal(v.pinned, true);
  append(207);
  const last = measure(f, render());
  assert.equal(last.findLast(row => row.key).key, "file|user|u:207");
  assert.equal(live.offset().y, bottomOf(live));
});

for (const search of [false, true]) {
  test((search ? "Search" : "Live reading") + " ignores a wheel moving away from either edge, including a same-frame reversal", () => {
    const f = scrolling(longRows());
    const { v, render, cx } = f;
    if (!search) f.keys("escape");
    f.tick();
    render();
    const list = v.list;
    assert.ok(v.earlier && v.nextPage);
    for (const toward of [1, -1]) {
      list.set(toward > 0 ? 0 : bottomOf(list));
      v.scrolled(cx, toward);
      f.tick();
      measure(f, render());
      const first = v.firstKey, tail = v.tail, calls = list.calls;
      const y = toward > 0 ? 58 : bottomOf(list) - 67;
      for (const batch of [[0], [-toward], [toward, toward, -toward]]) {
        list.set(y);
        for (const delta of batch) v.scrolled(cx, delta);
        f.tick();
        render();
        assert.equal(v.firstKey, first, "unexpected page change for " + batch.join(", "));
        assert.equal(v.tail, tail);
        assert.equal(list.offset().y, y);
        assert.equal(list.calls, calls, "reading away from an edge must not issue a compensating scroll");
      }
    }
  });
}

test("Ctrl+F preserves a live middle window and its exact reading position without navigation rows", () => {
  const f = scrolling(longRows());
  const { v, live, results, render } = f;
  f.keys("escape");
  f.tick();
  const ordinary = render();
  assert.equal(v.pageRows.length, 48);
  assert.ok(v.earlier && v.nextPage);
  const position = (rows, list) => rows.find(row => row.key === "user|u:76").top - list.offset().y;
  const y = position(ordinary, live);
  assert.ok(!ordinary.some(row => row.id === "older" || row.id === "newer"));
  f.keys("ctrl-f");
  f.tick();
  const found = render();
  assert.equal(v.list, results);
  assert.equal(results.offset().y, live.offset().y);
  assert.equal(position(found, results), y);
  assert.ok(!found.some(row => row.id === "older" || row.id === "newer"));
  f.keys("escape");
  f.tick();
  assert.equal(position(render(), live), y);
});

// A live SSH log can deliver earlier records well after the wheel gesture.
// Use the native-style handle above so hidden jumps also fail these checks.
function delayedHistory(rows = longRows().slice(0, 90)) {
  const f = fixture(rows);
  const { v, cx } = f, list = scrollHandle(), reads = [];
  const log = {
    records: rows.slice(), start: 300,
    older() {
      return new Promise((resolve, reject) => reads.push({ reject, deliver(batch, start = 0) {
        log.records.unshift(...batch);
        log.start = start;
        resolve(batch.length);
      } }));
    },
  };
  Object.assign(v, { list, log, machine: "loop", W: 900, H: 500, z: 1.25, fresh: 2,
    seek: null, pageAnchor: ledger(rows)[0]?.key,
    p: { Log: class {}, buildTimeline: records => ({ rows: records.slice() }) },
    rebuild() { this.rows = this.log.records.slice(); this.fresh += 5; },
    checkLinks() {},
  });
  const paint = (shown = false) => v.list.layout(v.renderLedger({}, 860, 20, shown, cx));
  const scroll = (y, delta) => { list.set(y); v.scrolled(cx, delta); f.tick(); };
  paint();
  return { ...f, reads, list, log, paint, scroll };
}
const priorRows = () => longRows().slice(100, 180);

test("live history prefetch is single flight and keeps the measured boundary below the placeholder", async () => {
  const f = delayedHistory();
  const { v, reads, list, paint, scroll, cx } = f;
  assert.equal(v.historySpace, 168);
  const edge = v.firstKey;
  const first = paint().find(r => r.key === edge);
  first.resize({ height: (first.bottom - first.top) * v.z }, cx);
  scroll(620, 1);
  assert.equal(reads.length, 0);
  scroll(480, 1);
  scroll(20, 1);
  assert.equal(reads.length, 1);
  assert.equal(v.older, true);
  assert.equal(paint().find(r => r.key === edge).top, first.top);
  const y = first.bottom - list.offset().y;
  reads[0].deliver(priorRows());
  await f.settle();
  const next = paint();
  assert.equal(v.older, false);
  assert.equal(v.historySpace, 0);
  assert.equal(next.find(r => r.key === edge).bottom - list.offset().y, y);
  assert.equal(v.fresh, 2, "history must not count as live arrivals");
  assert.ok(next.some(row => row.key === "user|u:179"), "the newly available rows precede the shared boundary");
  v.rows = [...v.rows, { kind: "user", key: "new", text: "new" }];
  assert.equal(paint().find(r => r.key === edge).bottom - list.offset().y, y);
});

test("a delayed older range does not pull the live window back after reversal, returning to end or switching sessions", async () => {
  for (const mode of ["reverse", "latest", "switch", "search"]) {
    const f = delayedHistory(), { v, reads, list, paint, scroll, cx } = f;
    const original = paint();
    scroll(350, 1);
    if (mode === "reverse") scroll(391, -1);
    if (mode === "latest") { v.goLatest(cx); paint(); }
    if (mode === "switch") v.reset(null);
    const shared = original.find(row => row.key && row.bottom > list.offset().y);
    const y = shared && shared.top - list.offset().y;
    if (mode === "search") { v.searchList = scrollHandle(); v.openSearch(cx); paint(); }
    reads[0].deliver(priorRows());
    await f.settle();
    if (mode === "switch") { assert.deepEqual(v.rows, []); continue; }
    if (mode === "search") { assert.ok(v.search); v.closeSearch(cx); }
    const rows = paint();
    assert.equal(v.pinned, mode === "latest");
    assert.equal(v.older, false);
    if (mode === "latest") {
      assert.equal(rows.findLast(row => row.key).key, "file|user|u:89");
      assert.equal(list.offset().y, bottomOf(list));
    } else {
      assert.equal(rows.find(row => row.key === shared.key).top - list.offset().y, y);
    }
    if (mode === "reverse") {
      scroll(75, 1);
      const earlier = paint();
      assert.ok(earlier.some(row => row.key === "user|u:100"), "the newly loaded start is reachable in one move");
    }
    assert.equal(reads.length, 1);
  }
});

test("A late SSH prepend leaves the actual last file reachable in one downward drag", async () => {
  for (const during of [true, false]) {
    const f = delayedHistory(), { v, reads, list, paint, scroll } = f;
    scroll(250, 1);
    assert.equal(reads.length, 1);
    const drag = () => { scroll(bottomOf(list), -1); paint(); };
    if (during) drag();
    reads[0].deliver(priorRows());
    await f.settle();
    paint();
    if (!during) drag();
    const rows = paint();
    assert.equal(v.pinned, true);
    assert.equal(v.fresh, 0);
    assert.equal(list.offset().y, bottomOf(list));
    assert.equal(rows.findLast(row => row.key).key, "file|user|u:89");
    assert.equal(reads.length, 1);
  }
});

test("no progress and failed reads keep history in place and retry only on request", async () => {
  for (const reject of [false, true]) {
    const f = delayedHistory(), { v, reads, paint, scroll } = f;
    scroll(0, 1);
    if (reject) reads[0].reject(new Error("timeout"));
    else reads[0].deliver([], 300);
    await f.settle();
    const first = v.firstKey;
    const before = paint().find(r => r.key === first).top;
    assert.equal(v.historyError, true);
    scroll(0, 1); scroll(0, 1);
    assert.equal(reads.length, 1);
    v.loadOlder(f.cx);
    assert.equal(v.historyError, false);
    assert.equal(paint().find(r => r.key === first).top, before);
    reads[1].deliver(priorRows());
    await f.settle(); paint();
    assert.notEqual(v.firstKey, first);
    assert.equal(v.historyError, false);
  }
});

test("a short live tail reads through metadata-only ranges without requiring a wheel", async () => {
  const f = delayedHistory([]), { v, paint, reads } = f;
  v.pinned = true;
  paint(true); f.tick();
  assert.equal(reads.length, 1);
  reads[0].deliver([], 50); await f.settle();
  paint(true); f.tick();
  assert.equal(reads.length, 2);
  reads[1].deliver(priorRows()); await f.settle();
  paint(true); f.tick();
  assert.equal(v.pinned, true);
  assert.equal(v.historySpace, 0);
  assert.equal(v.pageRows.length, 48);
  assert.equal(reads.length, 2);
});

test("a merged first command and a final empty range do not lose a reversed reader's place", async () => {
  const command = key => ({ kind: "command", name: "/model", key, args: "one" });
  for (const merged of [true, false]) {
    const f = delayedHistory([command("first"), ...longRows()]), { list, scroll, paint, reads } = f;
    const second = rows => rows.find(r => r.key === "user|u:0");
    scroll(220, 1); scroll(390, -1);
    const y = second(paint()).top - list.offset().y;
    const earlier = priorRows().map(r => ({ ...r, key: "earlier:" + r.key }));
    reads[0].deliver(merged ? [...earlier, command("before")] : []);
    await f.settle();
    assert.equal(second(paint())?.top - list.offset().y, y);
  }
});

test("Ctrl+F after sending from an older window opens at the latest logged message", () => {
  const f = scrolling(longRows());
  const { v, results, render, cx } = f;
  f.keys("escape");
  f.tick();
  render();
  assert.equal(v.firstKey, "user|u:70");
  // Keep delivery pending without starting a terminal. Search omits that row.
  v.currentTarget = () => () => true;
  v.busy = () => {};
  v.sendNow({ text: "follow up", images: [] }, cx, false);
  render();
  assert.equal(v.pinned, true);
  assert.equal(v.pageRows.at(-1).kind, "pending");
  f.keys("ctrl-f");
  f.tick();
  render();
  assert.equal(v.list, results);
  assert.equal(v.tail, "file|user|u:205");
  assert.equal(results.offset().y + results.viewport_size().height, results.content_size().height);
});

test("Ctrl+F between a native wheel movement and its deferred callback keeps the new offset", () => {
  const f = scrolling(longRows());
  const { v, live, results, render, cx } = f;
  f.keys("escape");
  f.tick();
  v.goLatest(cx);
  render();
  const y = live.offset().y - 120;
  live.set(y);
  v.scrolled(cx, 1);
  f.keys("ctrl-f");
  f.tick();
  render();
  assert.equal(v.list, results);
  assert.equal(results.offset().y, y);
  f.keys("escape");
  f.tick();
  render();
  assert.equal(v.pinned, false);
  assert.equal(live.offset().y, y);
});

test("Ctrl+F and Esc before a scheduled window shift is painted preserve the visible row", () => {
  const f = scrolling(longRows());
  const { v, live, results, render, cx } = f;
  f.keys("escape");
  f.tick();
  const position = (rows, list) => rows.find(row => row.key === "user|u:70").top - list.offset().y;
  const ordinary = render();
  live.set(ordinary.find(row => row.key === "user|u:70").top + 58);
  const y = position(ordinary, live);
  v.scrolled(cx, 1);
  f.tick(); // The wheel callback has run, but the native list still shows the original window.
  f.keys("ctrl-f");
  f.tick();
  assert.equal(position(render(), results), y);
  f.keys("escape");
  f.tick();
  assert.equal(position(render(), live), y);
});

function codeSelection() {
  const f = fixture([{ kind: "reply", key: "demo", parts: [
    { md: "Examples" }, { code: "const a = 1;" }, { code: "const b = 2;" },
  ] }]);
  const { v, cx } = f;
  v.list = scrollHandle();
  v.searchList = scrollHandle();
  v.consoleFocus = { focus: () => f.focus.push("console") };
  v.sourceIO = () => assert.fail("Escape must stay inside the Console");
  v.renderLedger({}, 800, 16, false, cx);
  const keys = v.pageRows.filter(row => row.kind === "code").map(row => row.key);
  assert.deepEqual(keys, ["code|demo:1", "code|demo:2"]);
  return { ...f, first: keys[0], second: keys[1] };
}

test("A click in the chooser at a fractional scroll limit is not a drag", () => {
  const { v, cx } = codeSelection();
  v.pinned = true;
  v.list.content_size = () => ({ height: 894.4 });
  v.list.viewport_size = () => ({ height: 312.8 });
  v.list.set(581.6);
  v.filePicker = { offset: 3 };
  v.trackDrag(cx, true, { local_position: { x: 170, y: 130 }, bounds: { width: 395, height: 313 } });
  assert.equal(v.filePicker?.offset, 3);
  assert.equal(v.scrollTurn, null);
});

test("Escape dismisses a file chooser before closing search, leaving code selection or stopping work", () => {
  const { v, cx, first, keys } = codeSelection();
  v.toggleCode(first, cx);
  const enter = () => { v.filePicker = { file: "review.md" }; };
  const root = v.bindConsoleFind(element()).props;
  enter();
  root.on_key_down({ keystroke: "escape" }, cx);
  assert.equal(v.filePicker, null);
  assert.ok(v.selectingCode.has(first));
  keys("ctrl-f");
  const snapshot = v.search;
  enter();
  keys("escape");
  assert.equal(v.filePicker, null);
  assert.equal(v.search, snapshot);
  enter();
  v.scrolled(cx, -24);
  assert.equal(v.filePicker, null);
  keys("escape");
  assert.equal(v.search, null);
  assert.ok(v.selectingCode.has(first));
  assert.equal(v.status, "working");
});

test("Focused Console Escape leaves one code block at a time in reverse activation order, without stopping Claude", () => {
  const { v, cx, first, second, focus } = codeSelection();
  let stopped = 0;
  cx.stop_propagation = () => stopped++;
  v.toggleCode(first, cx);
  v.toggleCode(second, cx);
  v.toggleCode(first, cx);
  assert.deepEqual([...v.selectingCode], [second]);
  v.toggleCode(first, cx);
  assert.equal(focus.at(-1), "console");
  const root = v.bindConsoleFind(element()).props;
  assert.equal(root.track_focus, v.consoleFocus);
  assert.equal(root.key_context, "TimelineTerminalChatView");
  root.on_key_down({ keystroke: "escape", composing: true }, cx);
  assert.deepEqual([...v.selectingCode], [second, first]);
  assert.equal(stopped, 0);
  root.on_key_down({ keystroke: "escape" }, cx);
  assert.deepEqual([...v.selectingCode], [second]);
  root.on_key_down({ keystroke: "escape" }, cx);
  assert.equal(v.selectingCode.size, 0);
  assert.equal(stopped, 2);
  root.on_key_down({ keystroke: "escape" }, cx);
  assert.equal(stopped, 2, "the transcript should not claim Escape after the last selection closes");
  assert.equal(v.status, "working");
});

test("Search and modal Escape take precedence over active code selection", () => {
  const { v, cx, first, focus, keys, tick } = codeSelection();
  v.toggleCode(first, cx);
  keys("ctrl-f");
  tick();
  assert.equal(focus.at(-1), "search");
  assert.equal(keys("escape"), true);
  tick();
  assert.equal(v.search, null);
  assert.ok(v.selectingCode.has(first));
  v.menu = { kind: "model", items: [] };
  assert.equal(keys("escape"), true);
  assert.equal(v.menu, null);
  assert.ok(v.selectingCode.has(first));
  v.preview = {};
  assert.equal(keys("escape"), true);
  assert.equal(v.preview, null);
  assert.ok(v.selectingCode.has(first));
  assert.equal(keys("escape"), true);
  assert.equal(v.selectingCode.size, 0);
  assert.equal(v.status, "working");
});

test("An idle draft claims Escape only while a code block is selectable", () => {
  const { v, cx, first, second, keys, draft } = codeSelection();
  v.status = "idle";
  assert.equal(v.wantedKeys().has("escape"), false);
  v.toggleCode(first, cx);
  v.toggleCode(second, cx);
  v.selection = { id: "log-" + first, text: "const a" };
  v.input.focus();
  assert.ok(keyContext(v.wantedKeys()).includes("TimelineTerminalChatEscape"));
  assert.equal(keys("escape"), true);
  assert.equal(v.selection.text, "const a", "an unrelated block must retain its selection");
  assert.equal(keys("escape"), true);
  assert.equal(v.selection, null);
  assert.equal(v.wantedKeys().has("escape"), false);
  assert.deepEqual(draft, { text: "中文 🌘", range: { start: 1, end: 4 } });
});

test("A native thumb can consume mouse-down and cross multiple windows before the next frame", () => {
  const f = scrolling(longRows()), { v, live, cx } = f;
  f.keys("escape"); f.tick();
  v.goLatest(cx);
  measure(f, f.render());
  const move = { pressed_button: "left", local_position: { x: 856, y: 210 }, bounds: { width: 860, height: 400 } };
  const drag = stops => {
    const events = live.events;
    for (const at of stops) {
      live.set(bottomOf(live) * at);
      events.on_window_mouse_move(move, cx);
      f.tick(); // Timers run while the old contents are still on screen.
    }
    events.on_window_mouse_up({}, cx);
    f.tick();
    const rows = measure(f, f.render());
    covered(rows, live);
    return rows;
  };
  drag([0.91, 0.78, 0.35, 0.13]);
  assert.ok(Math.abs(live.offset().y / bottomOf(live) - 0.13) < 0.06);
  assert.equal(v.pinned, false);
  const rows = drag([0.42, 0.68, 0.8, 1]);
  assert.equal(rows.findLast(row => row.key).key, "file|user|u:205");
  assert.equal(live.offset().y, bottomOf(live));
  assert.equal(v.pinned, true);
});

test("Folding a continued answer far from the start brings its own prompt into view", () => {
  const parts = Array.from({ length: 80 }, (_, i) => ({ md: "Step " + i }));
  const f = scrolling([...longRows().slice(0, 110), { kind: "user", key: "question", text: "question" },
    { kind: "reply", key: "reply", parts }, ...longRows().slice(110)]);
  const { v, live, cx } = f;
  f.keys("escape"); f.tick();
  v.pageAnchor = { around: "md|reply:47" };
  v.seek = { key: "md|reply:47", y: 50, height: live.viewport_size().height };
  measure(f, f.render());
  assert.ok(!v.pageRows.some(row => row.key === "user|question"));
  v.toggleTurn("question", cx);
  const rows = measure(f, f.render());
  const prompt = rows.find(row => row.key === "user|question");
  assert.ok(prompt.top >= live.offset().y && prompt.bottom <= live.offset().y + live.viewport_size().height);
  covered(rows, live);
});

test("Hiding and restoring tools above a middle reading position preserves the visible text", () => {
  const log = longRows().flatMap((user, i) => [user,
    { kind: "turn", key: "tool-" + i, items: [{ kind: "tool", tool: { id: String(i), name: "Read" } }] }]);
  const f = scrolling(log), { live, v, cx } = f;
  f.keys("escape"); f.tick();
  const before = measure(f, f.render()).find(row => row.key?.startsWith("user|") && row.top >= live.offset().y);
  const y = before.top - live.offset().y;
  for (let i = 0; i < 2; i++) {
    v.toggleQuiet(cx);
    const rows = measure(f, f.render());
    covered(rows, live);
    assert.equal(rows.find(row => row.key === before.key)?.top - live.offset().y, y);
  }
});

test("Reversing a quick drag just inside the lower spacer never exposes empty space", () => {
  const f = scrolling(longRows()), { cx, v, live } = f;
  f.keys("escape"); f.tick();
  const rows = measure(f, f.render());
  const tail = rows.findLast(row => row.key);
  const y = tail.bottom - live.viewport_size().height + 90;
  live.set(bottomOf(live) - 40);
  v.scrolled(cx, -1); f.tick();
  live.set(y);
  v.scrolled(cx, 1); f.tick();
  const next = measure(f, f.render());
  covered(next, live);
  assert.equal(next.find(row => row.key === tail.key).bottom - live.offset().y, tail.bottom - y);
});

test("The last collapsed prompt has real rows above it after folding a very long answer", () => {
  const parts = Array.from({ length: 80 }, (_, i) => ({ md: "Step " + i }));
  const f = scrolling([...longRows(), { kind: "user", key: "final", text: "last" },
    { kind: "reply", key: "reply", parts }]);
  const { v, live, cx } = f;
  f.keys("escape"); f.tick();
  v.goLatest(cx);
  measure(f, f.render());
  v.toggleTurn("final", cx);
  const rows = measure(f, f.render());
  covered(rows, live);
  assert.equal(rows.findLast(row => row.key).key, "user|final");
});
