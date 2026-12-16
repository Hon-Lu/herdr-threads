// node --test tests/console-reading.test.mjs
import test from "node:test";
import { readFileSync } from "node:fs";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";
import assert from "node:assert/strict";
import { findEntries, activeMark, otherMark, matchRanges, highlightMatches, toolFields, revealEntry } from "../threads/mods/timeline-terminal-chat/search.js";
import { outputPage, toolInk } from "../threads/mods/timeline-terminal-chat/tool-output.js";
import { textLines } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { inlineInk } from "../threads/mods/timeline-terminal-chat/inline.js";
import { messageFont, turnLayout, readingColumn, resolveAppearance, normalizeReading, consoleTheme, presentPage } from "../threads/mods/timeline-terminal-chat/appearance.js";
import { baseName, toolState, toolTime, codePreview, plainCode } from "../threads/mods/timeline-terminal-chat/text.js";
import { fontFrom, scaled, mathCode, plainMd } from "../threads/mods/timeline-terminal-chat/rich.js";
import { ledger, pageOf, outputOf } from "../threads/mods/timeline-terminal-chat/ledger.js";

const mark = s => '<mark color="#18181b01">' + s + "</mark>";
const strip = s => s.replaceAll('<mark color="#18181b01">', "").replaceAll("</mark>", "");

test("The approved rail leaves equal prose widths in wide and narrow panes", () => {
  for (const [width, inset, gutter, text, line] of [[871, 17, 46, 761, 24], [410, 10, 33, 338, 24]]) {
    const col = readingColumn(width);
    assert.equal(col.inset, inset);
    const g = turnLayout(col.w);
    assert.equal(g.left, gutter);
    assert.equal(col.w - g.left - g.pad - g.right, text);
    const style = resolveAppearance({}, null, new Set(["Noto Sans TC"]), width);
    assert.equal(style.line, line);
    assert.equal(style.cjkWeight, 400);
    assert.equal(style.weight, 400);
  }
  assert.equal(consoleTheme({canvas:"#111113"}).inlineInk, "#8bd5e2");
  assert.equal(consoleTheme({canvas:"#111113"}).codeInk, "#b9c0fa");
  assert.equal(consoleTheme({canvas:"#111113"}).skillInk, "#edc589");
  assert.equal(consoleTheme({canvas:"#ffffff"}).skillInk, undefined);
  assert.equal(consoleTheme({canvas:"#ffffff"}).inlineInk, undefined);
  assert.equal(consoleTheme({canvas:"#ffffff"}).codeInk, undefined);
});

test("Reading overrides allow installed families and valid steps only", () => {
  const fonts = new Set(["Latin", "Han", "Mono"]);
  const prefs = Object.freeze({ latin:"Latin", cjk:"Han", code:"Mono", size:19, weight:600, leading:1.759, follow:true, extra:1 });
  assert.deepEqual(normalizeReading(prefs, fonts),
    { latin:"Latin", cjk:"Han", code:"Mono", size:19, weight:600, leading:1.76, follow:true });
  for (const bad of [null, [], "Human", false, {follow:"true", size:"20", weight:"600", leading:"1.6"},
    {latin:"Missing", cjk:"han", code:"", size:11.2, weight:450, leading:Infinity},
    {size:10, weight:200, leading:1.299, follow:false}, {size:25, weight:800, leading:2.201}]) {
    assert.deepEqual(normalizeReading(bad, fonts), {});
  }
  for (const valid of [{size:11, weight:300, leading:1.3}, {size:24, weight:700, leading:2.2}]) {
    assert.deepEqual(normalizeReading(valid, fonts), valid);
  }
  assert.deepEqual(normalizeReading(prefs, new Set()), {size:19, weight:600, leading:1.76, follow:true});
});

test("Restore matches a manual 14 px setting at every width and leaves controls unchanged", () => {
  const fonts = new Set(["JetBrains Mono", "Noto Sans TC", "Consolas", "Latin", "Han", "Mono"]);
  const prefs = { latin:"Latin", cjk:"Han", code:"Mono", size:20, weight:500, leading:1.78 };
  for (const [width,uiSize] of [[410,14], [809,14], [810,15], [1400,15]]) {
    const read = overrides => resolveAppearance({}, null, fonts, width, overrides);
    const base = read();
    const custom = read(prefs);
    assert.deepEqual([base.size, base.line], [14,24]);
    assert.deepEqual(read({size:14}), base);
    assert.deepEqual([read({size:15}).size, read({size:15}).line], [15,26]);
    assert.deepEqual(messageFont("中文", custom), {family:"Han", weight:500});
    assert.deepEqual(messageFont("Hello", custom), {family:"Latin", weight:500});
    assert.deepEqual([custom.code, custom.size, custom.line], ["Mono",20,35.6]);
    assert.deepEqual([custom.tool, custom.uiSize, custom.uiWeight], [base.tool, uiSize, 400]);
    assert.ok(read({size:24}).line > base.line && read({size:11}).line < base.line);
    assert.notEqual(read({leading:1.6}).key, base.key);
    assert.deepEqual(read({}), base);
    assert.deepEqual(read({size:30, latin:"Missing", code:"Missing", weight:425, leading:0.9}), base);
  }
});

test("Follow terminal overrides typography only while enabled, preserving custom settings", () => {
  const fonts = new Set(["Han", "Latin", "Mono"]);
  const terminal = { font_family:"Terminal", font_size:17.5, font_weight:550 };
  const prefs = Object.freeze({ follow:true, latin:"Latin", cjk:"Han", code:"Mono", size:22, weight:700, leading:1.9 });
  const style = resolveAppearance(terminal, null, fonts, 900, prefs);
  assert.deepEqual(style, resolveAppearance(terminal, "terminal", fonts, 900));
  assert.deepEqual([style.size, style.weight, style.cjkWeight, style.line], [17.5,550,550,28]);
  assert.deepEqual([style.latin, style.cjk, style.code, style.tool], Array(4).fill("Terminal"));
  const custom = resolveAppearance(terminal, null, fonts, 900, {...prefs, follow:false});
  assert.deepEqual([custom.latin, custom.cjk, custom.code, custom.weight, custom.size, custom.line], ["Latin","Han","Mono",700,22,41.8]);
});

test("One Markdown document keeps prose, emphasis and links around colored literals", () => {
  const s = inlineInk("請看 **兩份** `client/issue.md`，以及 `server/issue.md` [來源](https://example.org)");
  assert.equal(s, mark("請看 **兩份**") + " client/issue\\.md" + mark("，以及") +
    " server/issue\\.md " + mark("[來源](https://example.org)"));
  assert.equal(inlineInk("正文沒有行內片段"), null);
  assert.equal(inlineInk("``檔名`示例``"), "檔名\\`示例");
});

test("Table bars, numbering and indentation stay outside the prose marks", () => {
  const text = inlineInk("### 說明\n\n1. 跑 `npm test`\n- `run`\n\n| 名稱 | 行號 |\n| --- | --- |\n| `a.md` | **12** |");
  assert.match(text, /^### <mark /);
  assert.ok(text.includes("\n1. " + mark("跑") + " npm test\n- run"));
  assert.ok(text.includes("| --- | --- |\n| a\\.md | " + mark("**12**") + " |"));
});

test("Untrusted tags never enter enabled HTML and inline syntax remains literal", () => {
  for (const s of ["<a> `file`", "`a` <script>", "<mark color='red'>x</mark> `x`", "`a`\n<img src='path'>",
    "```js\n`a`\n```", "`a` and `unfinished", "    `a`", "`x` ".repeat(260), "[`text`](path)", "`unfinished",
    "`a` " + "x".repeat(65536), "escaped \\`name\\`"]) assert.equal(inlineInk(s), null);
  const md = inlineInk("文字 `<a href='#'>**hi**</a>` 和 `[link](url)`，以及 `a & b`");
  assert.equal(strip(md).includes("<"), false);
  assert.match(md, /&lt;a/);
  assert.ok(md.includes("\\*\\*hi\\*\\*"));
  assert.ok(md.includes("\\[link\\]\\(url\\)"));
  assert.ok(md.includes("a &amp; b"));
});

test("Files continue the rail, while terminal events end a reply and cannot enter its copy text", () => {
  const rows = ledger([
    {kind:"user",key:"u",text:"Which?"},
    {kind:"reply",key:"r",text:"`file.md`"},
    {kind:"command",key:"m",name:"/model",args:"sonnet"},
    {kind:"reply",key:"a",text:"Next answer"}
  ]);
  const input = pageOf(rows).rows;
  const original = structuredClone(input);
  const result = presentPage([input[0], input[1], {kind:"file",key:"f"}, ...input.slice(2)]);
  assert.deepEqual(input, original);
  assert.equal(presentPage(input, 3)[0].digits, 3);
  assert.equal(presentPage([{ ...input[0], n: 1000 }], 3)[0].digits, 4);
  assert.ok(result[1].connectDown);
  assert.ok(result[2].connectUp);
  assert.equal(result[2].connectDown, false);
  assert.deepEqual(result.map(row => row.turnKey), ["u", "u", "u", null, null]);
  const pages = presentPage([input[0], input[1], {kind:"file",key:"f"}, {kind:"file-page",key:"p"}]);
  assert.equal(pages.at(-1).turnKey, "u");
  assert.equal(pages.at(-1).connectDown, false);
  assert.deepEqual(result[1].reply.parts, ["`file.md`"]);
  assert.equal(result[3].role, "event");
  assert.equal(result[3].reply, undefined);
  assert.ok(result[4].first);
  assert.deepEqual(result[4].reply.parts, ["Next answer"]);
});

test("Pending terminal commands have their own author before the transcript confirms them", () => {
  const rows = ["/model sonnet", "/effort low", "!pwd", "請說明 /model", "> /model"].map(text=>({kind:"pending",r:{text}}));
  rows.push({kind:"pending",r:{text:"/local explain",skill:true}});
  assert.deepEqual(presentPage(rows).map(r => r.role === "event"), [true,true,true,false,false,false]);
});

test("An answer has one set of controls across text, tools and code", () => {
  const items = ledger([
    { kind:"user", key:"u", text:"ask" },
    { kind:"turn", key:"t", items:[{ kind:"text", key:"first", text:"Checking…" },
      { kind:"tool", tool:{status:"ok",id:"op"} }] },
    { kind:"reply", key:"r", parts:[{md:"First `file`"},{code:"abc"},{md:"Last"}] }
  ]);
  const page = presentPage(pageOf(items).rows);
  assert.deepEqual(page[1].reply.parts, ["Checking…", "First `file`", "abc", "Last"]);
  assert.equal(page[1].reply, page.at(-1).reply);
  assert.equal(page.filter(x=>x.first).length,1);
});

// Exercise the native targets and callbacks with a recorded GPUI surface.
function timeline() {
  const nodes = new Map(), timers = [], active = [], painted = [];
  const el = () => {
    const props = {};
    return new Proxy(props, { get: (_, op, api) => (...args) => {
      if (op === "when") { if (args[0]) args[1](api); }
      else {
        props[op] = args[0];
        if (op === "id") nodes.set(args[0], props);
        if (op === "child" && typeof args[0] === "string" && props.text_color) painted.push([args[0], props.text_color]);
        if (op === "child" && props.bg === activeMark) active.push(args[0]);
        if (op === "highlight_range" && args[2] === activeMark) active.push(props.markdown.slice(args[0], args[1]));
      }
      return api;
    } });
  };
  const markdown = (id, md) => el().id(id).markdown(md);
  const host = { LOOK, outputPage, toolInk, messageFont, turnLayout, inlineInk, baseName, fontFrom, scaled, mathCode, plainMd, toolState, toolTime, outputOf, toolFields, codePreview, plainCode, activeMark, otherMark, matchRanges, highlightMatches,
    isMermaid: () => false, div: el, h_flex: el, v_flex: el, icon: el, svg: el, TextView: {markdown} };
  const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/timeline.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const { draw, prepareMotion } = new Function(...Object.keys(host), source + "\nreturn {draw, prepareMotion}")(...Object.values(host));
  const view = { pinned:true, folded:new Set(), open:new Set(), fileGroups:new Map(), scope:{}, p:{name:"Claude"},
    selectingCode: new Set(),
    toggleCode(key) { if (!this.selectingCode.delete(key)) this.selectingCode.add(key); } };
  const cx = { notify() { cx.calls++; }, calls:0, timer:{ after(_ms, fn) { timers.push(() => fn(cx)); } } };
  const render = (records, visible = true, w = 760) => {
    const rows = presentPage(ledger(records, view));
    prepareMotion(view, rows, visible, cx);
    nodes.clear();
    painted.length = active.length = 0;
    for (const row of rows) draw(view, row, consoleTheme({canvas:"#111113"}), w);
  };
  return { render, view, cx, nodes, timers, active, painted };
}

test("Inline code uses the brighter lavender while normal prose and controls keep their colours", () => {
  const { render, nodes } = timeline();
  render([{ kind:"reply", key:"r", parts:[{md:"請執行 `git status`"}, {md:"結束"}] }]);
  assert.equal(nodes.get("log-md_r_0").text_color, "#b9c0fa");
  assert.equal(nodes.get("log-md_r_1").text_color, LOOK.reading.text);
  assert.equal(consoleTheme({canvas:"#111113"}).inlineInk, "#8bd5e2");
});

test("A sub-agent speaks inside the turn, with a separate disclosure and selectable report", () => {
  const { render, nodes, view, cx } = timeline();
  const report = { kind:"hc", key:"h", from:{name:"reviewer",address:"t9"}, at:123, text:"已比對兩份檔案。\n\n完整記錄 <file> & ✓" };
  const rows = [{kind:"user",key:"q",text:"Check"}, report, {kind:"reply",key:"r",text:"Done"}];
  const id = "log-hc_h";
  render(rows);
  assert.equal(nodes.get("agent-" + id).border_color, "#44746c");
  assert.equal(nodes.get("agent-" + id).pl, 13);
  assert.equal(nodes.get("sender-" + id).child, "reviewer");
  assert.equal(nodes.get("sender-" + id).text_color, "#83d9ca");
  assert.equal(nodes.get("preview-" + id).child, "已比對兩份檔案。");
  assert.ok(nodes.has("fold-" + id));
  assert.equal(nodes.has(id + "-body"), false);
  nodes.get(id).on_click({}, cx);
  assert.deepEqual([...view.open], ["hc|h"]);
  assert.equal(view.folded.size, 0);
  render(rows);
  const full = nodes.get(id + "-body");
  assert.equal(nodes.has("preview-" + id), false);
  assert.equal(full.markdown, plainMd(report.text));
  assert.equal(full.raw_html, false);
  full.on_selection_change({text:"完整記錄"}, cx);
  assert.equal(view.selection.source, "reviewer");
  assert.equal(view.selection.text, "完整記錄");
  nodes.get(id).on_click({}, cx);
  assert.equal(view.selection, null);
  render(rows);
  assert.equal(nodes.has("preview-" + id), true);
  render([{...report,notice:true}]);
  assert.equal(nodes.has("agent-" + id), false);
  assert.ok(nodes.has("right-" + id));
});

test("A short report needs no toggle, long single lines fit narrow panes, and search opens the full text", () => {
  const { render, nodes, view, cx } = timeline();
  const short = { kind:"hc", key:"h", from:{address:"home/t1"}, text:"Done." };
  const id = "log-hc_h";
  render([short]);
  assert.equal(nodes.get("sender-" + id).child, "home/t1");
  assert.equal(nodes.get(id).on_click, undefined);
  assert.equal(nodes.get(id + "-body").markdown, plainMd(short.text));
  const long = { ...short, text:"測試結果".repeat(12) + " needle" };
  render([long], true, 280);
  nodes.get("preview-" + id).on_click({}, cx);
  assert.ok(view.open.has("hc|h"));
  const hits = findEntries(ledger([long]), "needle");
  view.search = {query:"needle",hits,at:0};
  render([long], true, 280);
  assert.ok(nodes.get(id + "-body").highlight_range > 0);
  assert.equal(nodes.has("preview-" + id), false);
  render([short], true, 280);
  assert.equal(nodes.get(id).on_click, undefined);
});

test("Only new rows fade, with a single wake-up per batch and none when reading history", () => {
  const {render, view, cx, nodes, timers} = timeline();
  const prompt = {kind:"user", key:"u", text:"Ask"};
  const first = [prompt, {kind:"reply", key:"r", text:"Checking"}];
  const answer = [...first, {kind:"reply", key:"a", text:"Done"}, {kind:"reply", key:"b", text:"Details"}];
  render(first);
  assert.equal(timers.length, 0);
  render(answer);
  const body = () => nodes.get("reveal-log-md_a_0");
  assert.equal(body().transition, "opacity");
  assert.ok(body().opacity > 0 && body().opacity < 1);
  assert.equal(body().top, undefined);
  assert.equal(nodes.get("reveal-log-user_u")?.transition, undefined);
  assert.equal(timers.length, 1);
  timers.shift()();
  render(answer);
  assert.equal(body().opacity, 1);
  view.pinned = false;
  render(first);
  render(answer);
  view.pinned = true;
  render(answer);
  render(first, false);
  render(answer);
  assert.equal(timers.length, 0);
  view.folded = new Set(["u"]);
  render(answer);
  assert.equal(timers.length, 0);
  view.folded = new Set();
  render(answer);
  assert.equal(timers.length, 1);
  assert.ok(body().opacity < 1);
  const before = cx.calls;
  view.scope = {};
  render(first);
  timers.shift()();
  assert.equal(cx.calls, before, "old animation does not notify a new session");
});

test("Disclosures keep their target while fading and Quote still prefers a selected excerpt", () => {
  const {render, view, cx, nodes, timers} = timeline();
  const records = [
    {kind:"user",key:"u",text:"Ask"},
    {kind:"reply",key:"r",text:"Full reply"},
    {kind:"turn",key:"t",items:[{kind:"group",tools:["a","b"].map(id=>({id,status:"ok",name:"Read"}))}]},
    {kind:"command",key:"m",name:"/model",output:{text:"Sonnet"}},
  ];
  render(records);
  const quote = nodes.get("quote-log-md_r_0");
  assert.equal(quote.tooltip, "Quote in draft");
  const quoted = [];
  view.insertQuote = (_source, text) => quoted.push(text);
  view.quoteSelection = () => quoted.push(view.selection.text);
  quote.on_click({}, cx);
  view.selection = {id:"log-md_r_0",text:"excerpt"};
  quote.on_click({}, cx);
  assert.deepEqual(quoted, ["Full reply", "excerpt"]);
  for (const id of ["ops_a", "op-a", "log-command_m"]) {
    assert.equal(nodes.get("right-" + id).opacity, 1);
    nodes.get(id).on_click({}, cx);
    render(records);
    assert.equal(nodes.get("down-" + id).opacity, 1);
    assert.equal(nodes.get("reveal-detail-" + id).transition, "opacity");
    assert.equal(timers.length, 1);
    timers.shift()();
    render(records);
    assert.equal(nodes.get("reveal-detail-" + id).opacity, 1);
  }
  nodes.get("ops_a").on_click({}, cx);
  render(records);
  assert.equal(nodes.get("op-a"), undefined);
  assert.equal(nodes.get("right-ops_a").opacity, 1);
});

test("Search aims within the rendered preview for early and late hits in 300 lines", () => {
  const lines = Array.from({length:300}, (_, i) => [70,160,295].includes(i) ? "needle" : "a normal line");
  const {view, render} = timeline();
  const tool = {name:"Bash",status:"ok",id:"t",input:{command:"cat"},output:{lines}};
  view.open.add("t");
  for (const item of [
    {kind:"reply", key:"code", parts:[{lang:"js",code:lines.join("\n")}]},
    {kind:"turn", key:"tool", items:[{kind:"tool",tool}]}
  ]) {
    const hits = findEntries(ledger([item]), "needle");
    assert.equal(hits.length, 3);
    const ratios = hits.map((hit, at) => {
      const aim = {key:hit.key,ratio:hit.ratio};
      view.search = {aim, hits, at, preview:hit, query:"needle"};
      render([item]);
      return aim.ratio;
    });
    assert.ok(ratios[0] > 0.8, ratios);
    assert.ok(ratios[1] > 0.2 && ratios[1] < 0.32, ratios);
    if (item.kind === "turn") assert.ok(ratios[2] > 0.9, ratios);
    else assert.ok(ratios[2] > 0.7 && ratios[2] < 0.9, ratios);
  }
});

test("The last tool on the second page includes the nine preceding rows when aiming", () => {
  const {view, render} = timeline();
  const tools = Array.from({length:20}, (_,i) => ({name:"Bash",status:"ok",id:"t"+i,
    target:"read",input:{command:i === 19 ? "cat needle" : "cat data"},output:{lines:["result"]}}));
  const item = {kind:"turn",key:"group",items:[{kind:"group",tools}]};
  const hits = findEntries(ledger([item]), "needle");
  const preview = hits[0], aim = {key:preview.key,ratio:0};
  view.search = {query:"needle",hits,at:0,aim,preview};
  view.open.add(preview.key);
  view.open.add(preview.tool);
  view.fileGroups.set(preview.key,preview.start);
  render([item]);
  assert.equal(aim.head, 350);
  assert.equal(aim.tail, 0);
});

test("Markdown keeps double underscores inside identifiers while removing paired emphasis", () => {
  const md = "🌘 API__TOKEN **API__TOKEN** __API__TOKEN__ `API__TOKEN`";
  const items = ledger([{ kind: "reply", key: "r", text: md }]);
  assert.equal(findEntries(items, "API__TOKEN").length, 4);
  assert.equal(findEntries(items, "APITOKEN").length, 0);
  for (const [source, mode] of [[md, "markdown"], [inlineInk(md), "inline"]]) {
    const ranges = matchRanges(source, "api__token", mode);
    assert.equal(ranges.length, 4);
    assert.deepEqual(ranges.map(r => source.slice(r.start, r.end).replace(/\\_/g, "_")), Array(4).fill("API__TOKEN"));
  }
  assert.deepEqual(matchRanges("「__結果__」", "「結果」", "markdown"), [{ start: 0, end: 8 }]);
  assert.deepEqual(matchRanges("left__middle__right", "leftmiddleright", "markdown"), []);
  for (const text of ["__PREFIX", "SUFFIX__", "__x__", "x__y"]) {
    assert.equal(matchRanges(plainMd(text), text, "literal").length, 1);
    assert.equal(matchRanges("`" + text + "`", text, "markdown").length, 1);
  }
  assert.equal(matchRanges("__PREFIX", "__PREFIX", "markdown").length, 1);
  assert.equal(matchRanges("__PREFIX\n\nSUFFIX__", "__", "markdown").length, 2);
  assert.equal(matchRanges("SUFFIX__", "SUFFIX__", "markdown").length, 1);
  assert.equal(matchRanges("__open `code__`", "__open", "markdown").length, 1);
});

function paintedCode(code, query) {
  const { view, render, active } = timeline();
  const item = { kind: "reply", key: "code", parts: [{ lang: "txt", code }] };
  const hits = findEntries(ledger([item]), query);
  const at = hits.length - 1, preview = hits[at];
  assert.ok(preview);
  const aim = { key: preview.key, ratio: preview.ratio };
  view.search = { query, hits, at, preview, aim };
  render([item]);
  assert.equal(item.parts[0].code, code, "Copy keeps the complete source");
  return active.join("");
}

test("Code highlights the complete match on either side of the 16,384-unit preview cutoff", () => {
  for (const n of [16378, 16379, 16380, 16383, 16384, 18000]) {
    assert.equal(paintedCode("x".repeat(n) + "Needle" + "x".repeat(512), "needle"), "Needle", "offset " + n);
  }
  assert.equal(paintedCode("\t" + "x".repeat(16380) + "🌘abc", "🌘abc"), "🌘abc");
});

test("A cropped code preview keeps the indexed occurrence even when a repeated match straddles its start", () => {
  const query = "abc".repeat(73);
  assert.equal(paintedCode(query.repeat(81), query), query);
});

test("An extremely long code match highlights its visible prefix without exceeding preview limits", () => {
  const query = "a".repeat(17000);
  const active = paintedCode("header" + query, query);
  assert.equal(active.length, 16384);
  assert.ok(query.startsWith(active));
});

test("A single code document supports a partial multiline quote, with tabs, soft wraps and literal markup", () => {
  const { render, view, nodes, cx, timers } = timeline();
  const part = "\tconst name = '🌘';\n\treturn name + '" + "中文".repeat(64) + "';";
  const code = "function demo() {\n" + part + "\n}\n~~~\n```\n~~~~~\n<img src='x'>";
  const record = { kind:"reply", key:"demo", parts:[{md:"Example"}, {lang:"js", code}] };
  render([record], true, 320);
  assert.equal(nodes.get("select-code-demo_1").child, "Select");
  nodes.get("select-code-demo_1").on_click({}, cx);
  render([record], true, 320);
  assert.equal(nodes.get("select-code-demo_1").child, "Done");
  const block = nodes.get("log-code_demo_1");
  assert.equal(block.selectable, true);
  assert.equal(block.scrollable, false);
  assert.equal(block.raw_html, false);
  assert.equal(block.markdown, "~~~~~~\n" + code + "\n~~~~~~");
  const start = block.markdown.indexOf(part);
  block.on_selection_change({ text:part.trim(), range:{start, end:start + part.length} }, cx);
  assert.deepEqual(view.selection, { id:"log-code_demo_1", source:"Claude", text:part });
  let quote, copy;
  view.quoteSelection = () => { quote = view.selection.text; };
  view.copy = (_, text) => { copy = text; };
  block.on_selection_change(null, cx);
  nodes.get("quote-log-md_demo_0").on_click({}, cx);
  assert.equal(quote, part);
  nodes.get("copy-code-demo_1").on_click({}, cx);
  assert.equal(copy, code);
  block.on_selection_change({text:"name"}, cx);
  timers.forEach(fn => fn());
  assert.equal(view.selection.text, "name");
  view.scope = {};
  block.on_selection_change({text:"old"}, cx);
  assert.equal(view.selection.text, "name");
});

test("Search and partial selection in a shortened preview leave Copy bound to the full reply", () => {
  const { render, view, nodes, cx, active } = timeline();
  const code = "header\n".repeat(140) + "\t🌕\tlet needle = 1;\n" + "tail\n".repeat(100);
  const item = { kind:"reply", key:"deep", parts:[{lang:"js",code}] };
  const query = "needle", hits = findEntries(ledger([item]), query);
  view.search = { query, hits, at:0, aim:{key:hits[0].key,ratio:0.5} };
  render([item]);
  assert.deepEqual(active, ["needle"]);
  nodes.get("select-code-deep_0").on_click({}, cx);
  render([item]);
  const doc = nodes.get("log-code_deep_0");
  assert.ok(doc.markdown.includes("\t🌕\tlet needle"));
  assert.ok(doc.markdown.length < code.length);
  assert.deepEqual(active, ["needle"]);
  doc.on_selection_change({text:"let needle"}, cx);
  assert.equal(view.selection.text, "let needle");
  let copy;
  view.copy = (_, text) => { copy = text; };
  nodes.get("copy-code-deep_0").on_click({}, cx);
  assert.equal(copy, code);
});

test("Select and Done affect only their code block and leave full Copy available in both modes", () => {
  const { render, view, nodes, cx, painted } = timeline();
  const first = 'const rows = read("before", 48);';
  const parts = [{lang:"js", code:first}, {lang:"python", code:"return 19"}, {lang:"text", code:"literal text"}, {code:"untagged"}];
  const records = [{kind:"reply", key:"a", parts}];
  const copies = [];
  view.copy = (key, source) => copies.push([key, source]);
  const toggle = () => nodes.get("select-code-a_0").on_click({}, cx);
  const copy = () => nodes.get("copy-code-a_0").on_click({}, cx);
  render(records);
  for (const [token, ink] of [["const","#c792ea"], ["read","#82aaff"], ['"before"',"#a5d6a7"], ["48","#f78c6c"]])
    assert.ok(painted.some(([text, color]) => text === token && color === ink), token);
  assert.equal(nodes.get("select-code-a_0").child, "Select");
  assert.equal(nodes.get("select-code-a_1").child, "Select");
  for (const n of [2,3]) {
    assert.equal(nodes.has("select-code-a_" + n), false);
    assert.equal(nodes.get("log-code_a_" + n).selectable, true);
  }
  copy();
  toggle();
  render(records);
  assert.equal(nodes.get("select-code-a_0").child, "Done");
  assert.equal(nodes.get("log-code_a_0").selectable, true);
  assert.equal(nodes.get("select-code-a_1").child, "Select");
  assert.ok(painted.some(([text, color]) => text === "return" && color === "#c792ea"));
  copy();
  assert.deepEqual(copies, [["a:0",first],["a:0",first]]);
  toggle();
  render(records);
  assert.equal(nodes.get("select-code-a_0").child, "Select");
  assert.ok(painted.some(([text, color]) => text === "const" && color === "#c792ea"));
});

test("Search stays on the same occurrence across tokens, soft wraps, tabs and mode changes", () => {
  const { render, view, nodes, cx, active } = timeline();
  const query = 'read("before", 48)';
  const code = 'const a = ' + query + ';\n\tconst b = "🌕" + ' + query + ';';
  const item = {kind:"reply", key:"hit", parts:[{lang:"js",code}]};
  const hits = findEntries(ledger([item]), query);
  const aim = {key:hits[1].key,ratio:0.5};
  view.search = {query,hits,at:1,aim};
  render([item], true, 220);
  const ratio = aim.ratio;
  assert.equal(active.join(""), query);
  for (let i = 0; i < 2; ++i) {
    nodes.get("select-code-hit_0").on_click({},cx);
    render([item], true, 220);
    assert.equal(active.join(""), query);
    assert.equal(aim.ratio, ratio);
    assert.equal(view.search.at, 1);
  }
});

test("A 1000-line result exposes line 81, retained copy, bounded quotes and independent search", () => {
  const { render, nodes, view, cx, active } = timeline();
  const lines = Array.from({length:1000}, (_,i) => "測試 😀  " + (i+1) + " •");
  const output = textLines(lines.join("\n"));
  const tool = { name:"Bash", id:"demo", input:{ command:'cat "src/示範.js"' }, output, status:"ok" };
  const records = [{kind:"turn",key:"t",items:[{kind:"tool",tool}]}];
  const value = () => nodes.get("op-demo-output").markdown;
  let copy, quote;
  Object.assign(view, { W:860, firstKey:"head", list:{viewport_size:()=>({height:700})},
    copy:(_id,s)=>copy=s, insertQuote:(_source,s)=>quote=s });
  view.open.add("demo"); render(records);
  assert.ok(value().includes("80 •") && !value().includes("81 •"));
  assert.ok(nodes.get("op-demo-cmd").markdown.includes("<mark "));
  assert.equal(nodes.get("copy-op-demo").tooltip,"Copy 400 kept lines");
  nodes.get("copy-op-demo").on_click({},cx);
  assert.equal(copy, lines.slice(0,400).join("\n"));
  nodes.get("more-op-demo").on_click({},cx); render(records);
  assert.equal(view.pageAnchor, "head"); assert.equal(view.pinned,false);
  assert.ok(value().includes("81 •") && value().includes("400 •"));
  nodes.get("quote-op-demo").on_click({},cx);
  assert.equal(quote,lines.slice(0,12).join("\n"));
  nodes.get("op-demo-output").on_selection_change({text:"測試 😀  320 •"},cx);
  nodes.get("quote-op-demo").on_click({},cx);
  nodes.get("copy-op-demo").on_click({},cx);
  assert.equal(copy,quote); assert.equal(copy,"測試 😀  320 •");
  const original = view.open;
  for (const n of [79,80,81,320,400]) {
    const query = "😀  " + n + " •", hits = findEntries(ledger(records), query);
    const hit = hits.at(-1), aim={key:hit.key,ratio:hit.ratio};
    view.open = new Set(["demo"]);
    view.search = {hits,at:hits.length-1,query:query.trim(),preview:hit,aim};
    render(records);
    assert.ok(value().includes(query), JSON.stringify({n,first:value().slice(0,60),last:value().slice(-60),hit:hit.field,off:hit.offset,query}));
    assert.ok(active.includes(query.trim()), "active " + n);
    assert.ok(aim.ratio > 0 && aim.ratio < 1);
    assert.ok(aim.previewHeight >= 80 * 16);
  }
  view.search=null;view.open=original;render(records);
  assert.ok(value().includes("400 •"));
  nodes.get("more-op-demo").on_click({},cx); render(records);
  assert.ok(!value().includes("81 •"));
  tool.status="error";render(records);
  assert.equal(nodes.get("op-demo-output").text_color,"#f87171");
  assert.ok(!nodes.get("op-demo-cmd").markdown.includes("<mark "));
});

test("Omitted rows and character limits are distinct, with bounded accents and literal fallback", () => {
  const o = textLines(("x".repeat(5000)+"\n").repeat(1000));
  const page = outputPage(o.lines.join("\n"), o, false);
  assert.match(page.note,/not kept/); assert.match(page.note,/shortened/);
  assert.equal(page.button,"");assert.ok(page.quote.length<=1601);
  for(const value of ["operation completed", "<script>hello</script>", "https://test.test", "a".repeat(12001),
    ('{"key":true,"key":false},'.repeat(100)+"\n").repeat(12)]) assert.equal(toolInk(value),null);
  for(const code of ['const filename = "中文/😀.js";\nreturn filename;', '$ cat "C:\\測試 目錄\\a.ini"']) {
    const md = toolInk(code,code.startsWith("$")); assert.ok(md);
    assert.equal(strip(md),plainMd(code));
  }
});

test("Search inside a fully expanded log uses a private excerpt and maps escaped literals exactly", () => {
  const prev = {open:new Set(["one","output|one","output|two"]), folded:new Set(["u"]),fileGroups:new Map()};
  const cur = revealEntry(prev, {tool:"one",field:"output",key:"ops|one",turnKey:"u",start:0});
  assert.equal(cur.open.has("output|one"), false);
  assert.ok(cur.open.has("output|two") && cur.open.has("one") && prev.open.has("output|one"));
  assert.ok(prev.folded.has("u") && !cur.folded.has("u"));
  const s = plainMd(("  中文 😀 +a_b | x&y\n").repeat(400).trimEnd());
  const found = matchRanges(s, "😀 +a_b | x&y\n  中", "literal");
  assert.equal(found.length, 399);
  assert.ok(found.every(r => s.slice(r.start,r.end) === "😀 \\+a\\_b \\| x\\&y  \n\u00a0\u00a0中"));
});
