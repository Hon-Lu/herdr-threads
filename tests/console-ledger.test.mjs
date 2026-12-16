// The console consumes Claude's timeline, including the two recorded session fixtures.
// No running Herdr window, model calls or credentials are needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { localImage } from "../threads/mods/timeline-terminal-chat/pics.js";
import { withFileRows } from "../threads/mods/timeline-terminal-chat/file-links.js";
import { presentPage } from "../threads/mods/timeline-terminal-chat/appearance.js";
import { PAGE, failureLine, ledger, outputOf, pageOf, quoted } from "../threads/mods/timeline-terminal-chat/ledger.js";
import { askAnswers, buildTimeline, parseLines } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";

const fixture = name => parseLines(readFileSync(new URL(`./fixtures/console/${name}.jsonl`, import.meta.url), "utf8"));
const user = (uuid, content) => ({ type: "user", uuid, message: { role: "user", content } });
const reply = (uuid, ...blocks) => ({ type: "assistant", uuid, message: { role: "assistant",
  content: blocks.map(b => typeof b === "string" ? { type: "text", text: b } : b) } });
const call = (id, name, input) => ({ type: "tool_use", id, name, input });
const result = (id, content, is_error = false) => user("out-" + id, [{ type: "tool_result", tool_use_id: id, content, is_error }]);
const kinds = rows => rows.map(row => row.kind);
const keys = rows => rows.map(row => row.key);
const ops = rows => rows.flatMap(row => row.tools ?? []);

test("recorded session keeps sender, tool result and display order", () => {
  const tl = buildTimeline(fixture("session"));
  const items = ledger(tl.rows);
  assert.deepEqual(kinds(items), ["hc", "ops", "md", "hc", "ops", "md"]);
  assert.deepEqual(items[0].r.from, { address: "t9", name: "lead" });
  assert.ok(items.every(x => x.n === 0 && x.turnKey === null && !x.connectUp && !x.connectDown));
  assert.deepEqual(kinds(items.filter(x => x.first)), ["ops", "ops"]);
  assert.equal(ops(items)[0].name, "Bash");
  assert.deepEqual(outputOf(ops(items)[0]), { lines: ["hi"], total: 1 });
  assert.equal(items[2].md, tl.rows[2].text);
});

test("recorded session keeps local commands, answers, attachments and references even in quiet mode", () => {
  const tl = buildTimeline(fixture("session-v2"), { cwd: "C:/work/demo" });
  const normal = ledger(tl.rows);
  const quiet = ledger(tl.rows, { quiet: true });
  assert.deepEqual(keys(quiet), keys(normal.filter(row => row.kind !== "ops")));
  assert.deepEqual(quiet.filter(row => row.kind === "user").map(row => row.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(quiet.find(row => row.n === 2).r.images, ["C:\\work\\demo\\pic.png"]);
  assert.deepEqual(quiet.find(row => row.kind === "bash").r.output.lines, ["hi-from-bash"]);
  const cmds = quiet.filter(row => row.kind === "command").map(row => row.r);
  assert.deepEqual(cmds.map(c => c.name), ["/effort", "/model", "/context"]);
  assert.match(cmds[2].output.md, /^## Context Usage/);
  const skill = quiet.at(-2);
  assert.equal(skill.r.text, "/find-skills list nothing, just reply ok");
  assert.equal(quiet.at(-1).turnKey, skill.r.key);
  assert.equal(ledger(tl.rows, { folded: new Set([skill.r.key]) }).at(-1).r.key, skill.r.key);
  assert.deepEqual(askAnswers(ops(normal)[1]), { "Pick a color": "Green", "Pick fruits": "Apple, Plum" });
  assert.ok(quiet.some(row => row.kind === "md" && row.r.fileContext.paths.length));
});

const turn = [
  user("q", "Check the result"),
  reply("a", "First.", call("read", "Read", { file_path: "src/a.js" })),
  result("read", "one"),
  reply("b", call("grep", "Grep", { pattern: "item" })),
  result("grep", "found"),
  reply("c", call("check", "Bash", { command: "node test.js" })),
  result("check", "Exit code 1\n\nExpected 12, received 1\n  at test.js:48", true),
  reply("d", "Result.\n\n~~~js\nconst a = 1;\n~~~\n\nNext.", "Last."),
];

test("panel width never splits successes or merges failures into them", () => {
  const tl = buildTimeline(turn);
  assert.deepEqual(tl.rows.find(r => r.kind === "turn").items.map(x => x.kind), ["group", "tool"]);
  for (const columns of [1, 2, 3]) {
    const items = ledger(tl.rows, { columns });
    assert.deepEqual(ops(items).map(tool => tool.id), ["read", "grep", "check"]);
    assert.deepEqual(items.filter(row => row.kind === "ops").map(row => row.tools.map(t => t.id)), [["read", "grep"], ["check"]]);
    assert.equal(new Set(keys(items)).size, items.length);
    const prose = items.filter(row => row.kind === "md" || row.kind === "code");
    assert.deepEqual(prose.map(row => row.md ?? row.p.code), ["First.", "Result.", "const a = 1;", "Next.", "Last."]);
    assert.equal(prose[2].p.lang, "js");
    assert.deepEqual(prose[1].r.fileContext.paths, ["src/a.js"]);
  }
  const error = ops(ledger(tl.rows, {}))[2];
  assert.equal(error.status, "error");
  assert.equal(failureLine(error), "Expected 12, received 1");
  assert.equal(outputOf(error).lines.at(-1), "  at test.js:48");
});

test("successful tools share a row, while errors, denials and live work stay separate in order", () => {
  const calls = [
    ["b1", "Bash", "ok"], ["w", "WebSearch", "ok"], ["b2", "Bash", "ok"],
    ["fail", "Bash", "error"], ["deny", "Edit", "denied"], ["busy", "Read", "running"],
    ["again", "Bash", "ok"], ["last", "Read", "ok"],
  ].map(([id, name, status]) => ({ id, name, status }));
  const rows = [
    { kind: "turn", key: "a", items: [{ kind: "group", tools: calls.slice(0, 2) }] },
    { kind: "turn", key: "b", running: true, items: calls.slice(2).map(tool => ({ kind: "tool", tool })) },
  ];
  const items = ledger(rows, {});
  assert.deepEqual(items.map(row => row.tools.map(t => t.id)), [["b1", "w", "b2"], ["fail"], ["deny"], ["busy"], ["again", "last"]]);
  assert.deepEqual(ops(items), calls);
  assert.deepEqual(ledger(rows, { quiet: true }), []);
  assert.equal(rows[0].items[0].tools.length, 2);
});

test("only one signature per response, including the first visible item when a page splits it", () => {
  const rows = ledger(buildTimeline(turn).rows, {});
  assert.equal(rows[0].role, "user");
  assert.equal(rows[0].connectUp, false);
  assert.equal(rows[0].connectDown, true);
  assert.deepEqual(rows.filter(x => x.first).map(x => x.md), ["First."]);
  assert.ok(rows.slice(1).every(x => x.role === "assistant" && x.n === 1 && x.connectUp));
  assert.ok(rows.slice(1, -1).every(x => x.connectDown));
  assert.equal(rows.at(-1).connectDown, false);
  const page = pageOf(rows, rows[2].key, 2);
  assert.deepEqual(page.rows.map(x => [x.first, x.connectUp, x.connectDown]), [[true, false, true], [false, true, false]]);
  const single = pageOf(rows, rows[3].key, 1).rows[0];
  assert.deepEqual([single.first, single.connectUp, single.connectDown], [true, false, false]);
  assert.equal(rows[2].first, false);
  assert.equal(rows[3].connectDown, true);
});

test("a response on another page can fold back to its original prompt", () => {
  const tl = buildTimeline([...turn, user("q2", "Continue")]);
  const all = ledger(tl.rows);
  const page = pageOf(all, all[2].key, 2);
  assert.deepEqual(kinds(page.rows), ["ops", "ops"]);
  const { turnKey } = page.rows[0];
  assert.equal(turnKey, tl.rows[0].key);
  assert.ok(all.slice(0, -1).every(x => x.turnKey === turnKey));
  assert.equal(all.at(-1).turnKey, "u:q2");
  const folded = ledger(tl.rows, { folded: new Set([turnKey]) });
  const anchored = pageOf(folded, "user|" + turnKey, 1);
  assert.equal(anchored.rows[0].turnKey, turnKey);
  assert.equal(anchored.rows[0].hidden, true);
  assert.equal(anchored.next, all.at(-1).key);
});

test("orphan replies and unsent prompts never inherit a fold target", () => {
  const items = ledger([
    { kind: "reply", key: "orphan", text: "Earlier" },
    { kind: "user", key: "q", text: "Hi" },
    { kind: "turn", key: "t", items: [], running: true },
    { kind: "pending", key: "p", text: "Waiting" },
  ]);
  assert.deepEqual(kinds(items), ["md", "user", "working", "pending"]);
  assert.deepEqual(items.map(x => x.turnKey), [null, "q", "q", null]);
  assert.equal(items[2].connectDown, false);
});

test("a tool-first answer changes its signature to the code block when tools are hidden", () => {
  const tl = buildTimeline([user("u", "Show code"), reply("a", call("t", "Bash", { command: "pwd" })),
    result("t", "demo"), reply("b", "~~~js\nconst a = 1;\n~~~\nDone.")]);
  for (const quiet of [false, true]) {
    const items = ledger(tl.rows, { quiet });
    assert.deepEqual(kinds(items.filter(x => x.first)), [quiet ? "code" : "ops"]);
    const folded = ledger(tl.rows, { folded: new Set(["u:u"]), quiet });
    assert.deepEqual(kinds(folded), ["user"]);
    assert.equal(folded[0].connectDown, false);
  }
});

const model = (key, args = "", output = null) => ({ kind: "command", key, name: "/model", args, output });
test("adjacent identical /model receipts keep every original row and output, even across pagination", () => {
  const records = [0, 1, 2].flatMap(i => [
    user("cmd" + i, "<command-name>/model</command-name><command-args>haiku</command-args>"),
    user("out" + i, "<local-command-stdout>Set model to Haiku</local-command-stdout>"),
  ]);
  const tl = buildTimeline([...records, user("next", "Continue")]);
  const items = ledger(tl.rows, {});
  assert.deepEqual(kinds(items), ["command", "user"]);
  const cmds = pageOf(items, items[0].key, 1).rows[0];
  assert.equal(cmds.key, "command|" + tl.rows[0].key);
  assert.equal(cmds.r, tl.rows[0]);
  assert.equal(cmds.records.length, 3);
  cmds.records.forEach((row, i) => {
    assert.equal(row, tl.rows[i]);
    assert.equal(row.output.text, "Set model to Haiku");
  });
  assert.equal(items[1].n, 1);
});

test("commands separated by arguments, output, errors or a hidden tool remain distinct", () => {
  const rows = [
    model("a"), model("b"), model("c", "opus"), model("d", "opus", { text: "ready" }),
    model("e", "opus", { text: "failed" }), model("f", "opus", { md: "failed" }),
    { ...model("g", "opus", { md: "failed" }), error: true },
    { ...model("h"), name: "/effort" }, { ...model("i"), name: "/effort" },
    model("j"), { kind: "turn", key: "t", items: [{ kind: "tool", tool: { id: "x", status: "ok" } }] }, model("k"),
  ];
  const items = ledger(rows, { quiet: true });
  assert.deepEqual(items.map(x => x.records.map(r => r.key)), [["a", "b"], ["c"], ["d"], ["e"], ["f"], ["g"], ["h"], ["i"], ["j"], ["k"]]);
});

test("an independent event ends a folded turn even if another agent reports afterwards", () => {
  for (const event of [model("c"), { kind: "bash", key: "b", command: "pwd" }, { kind: "pending", key: "p" }, { kind: "divider", key: "d" }]) {
    const rows = [
      { kind: "user", key: "q" }, { kind: "reply", key: "hidden", text: "Hidden" },
      event, { kind: "hc", key: "h", text: "Done" },
      { kind: "reply", key: "after", text: "Visible" }, { kind: "user", key: "next" },
    ];
    const items = ledger(rows, { folded: new Set(["q"]) });
    assert.deepEqual(kinds(items), ["user", event.kind, "hc", "md", "user"]);
    assert.deepEqual(items.map(x => x.n), [1, 0, 0, 0, 2]);
    assert.deepEqual(items.map(x => x.turnKey), ["q", null, null, null, "next"]);
    assert.deepEqual(items.map(x => x.role), ["user", "event", "event", "assistant", "user"]);
    assert.equal(items[3].first, true);
    assert.ok(items.every(x => !x.connectUp && !x.connectDown));
  }
});

test("empty prose does not take the assistant signature or split a run, but fenced code survives", () => {
  const ok = id => ({ kind: "tool", tool: { id, status: "ok" } });
  const items = ledger([
    { kind: "user", key: "u" }, { kind: "reply", key: "a", text: " " },
    { kind: "turn", key: "b", items: [ok("first"), { kind: "text", key: "s", text: "\t" }, ok("last")] },
    { kind: "reply", key: "c", parts: [{ md: "\n" }, { code: "" }, { md: "Done" }] },
  ]);
  assert.deepEqual(kinds(items), ["user", "ops", "code", "md"]);
  assert.deepEqual(kinds(items.filter(x => x.first)), ["ops"]);
  assert.deepEqual(items[1].tools.map(t => t.id), ["first", "last"]);
  assert.equal(items[2].p.code, "");
});

test("an approval prompt alone has no extra working row or dangling connector", () => {
  const waiting = buildTimeline([
    user("u", "Check"), reply("a", call("b", "Bash", { command: "pwd" })),
  ], { live: true });
  const items = ledger(waiting.rows, { blockedId: waiting.pending.id });
  assert.deepEqual(kinds(items), ["user"]);
  assert.equal(items[0].connectDown, false);
  const active = ledger(waiting.rows);
  assert.deepEqual(kinds(active), ["user", "ops"]);
  assert.equal(active[1].tools[0].status, "running");
  assert.equal(active[1].first, true);
});

test("inline text steps split a tool run, and survive hiding tools", () => {
  const [a, b, c] = ops(ledger(buildTimeline(turn).rows, {}));
  const row = { kind: "turn", key: "t:1", items: [
    { kind: "group", tools: [a, b] },
    { kind: "text", key: "text:1", text: "Keep this line." },
    { kind: "tool", tool: c },
  ] };
  const normal = ledger([row]);
  assert.deepEqual(kinds(normal), ["ops", "md", "ops"]);
  const quiet = ledger([row], { quiet: true });
  assert.deepEqual(keys(quiet), [normal[1].key]);
  assert.equal(quiet[0].md, "Keep this line.");
});

test("a tool awaiting approval is excluded once, without hiding earlier output or a live reply", () => {
  const tl = buildTimeline(turn.slice(0, 6), { live: true });
  assert.equal(tl.pending.id, "check");
  const rows = ledger(tl.rows, { blockedId: tl.pending.id });
  assert.deepEqual(ops(rows).map(t => t.id), ["read", "grep"]);
  assert.equal(rows[1].md, "First.");
  const live = buildTimeline([user("u", "Hi"), reply("r", "One moment.")], { live: true });
  assert.deepEqual(kinds(ledger(live.rows, {})), ["user", "md", "working"]);
  assert.deepEqual(kinds(ledger(live.rows, { quiet: true })), ["user", "md"]);
});

test("edit preview uses the applied patch when available and the actual error on failure", () => {
  const edit = id => reply(id, call(id, "Edit", { file_path: "a.js", old_string: "old", new_string: "proposed" }));
  const tl = buildTimeline([
    user("q", "Edit a.js"), edit("ok"),
    { ...result("ok", "updated"), toolUseResult: { structuredPatch: [{ lines: ["-old", "+applied"] }] } },
    edit("bad"), result("bad", "File was modified", true),
    edit("deny"), result("deny", "User rejected this edit", true),
  ]);
  const [ok, bad, denied] = ops(ledger(tl.rows));
  assert.deepEqual(outputOf(ok).lines, ["-old", "+applied"]);
  assert.deepEqual(outputOf(bad).lines, ["File was modified"]);
  assert.deepEqual(outputOf(denied).lines, ["User rejected this edit"]);
});

test("folding hides only the selected turn and keeps numbering stable", () => {
  const tl = buildTimeline([...turn, user("q2", "Retry"), reply("r2", "Passed.")]);
  const folded = new Set([tl.rows[0].key]);
  const items = ledger(tl.rows, { folded });
  assert.deepEqual(kinds(items), ["user", "user", "md"]);
  assert.deepEqual(items.map(r => r.n), [1, 2, 2]);
  assert.equal(items[0].hidden, true);
  assert.equal(items[2].md, "Passed.");
  assert.equal(ops(ledger(tl.rows, { folded: new Set() })).length, 3);
});

test("hc reports share the turn but stay out of both assistant replies", () => {
  const tl = buildTimeline([
    user("q", "Review"), reply("a", "Checking."),
    user("report", '<hc from="t9 reviewer">Report\nPassed.</hc>'),
    user("exit", "<hc>t9 reviewer exited with code 0</hc>"),
    reply("b", call("verify", "Bash", { command: "pwd" })), result("verify", "demo"),
    reply("c", "Confirmed."), user("next", "Next"),
  ]);
  assert.deepEqual(tl.history, ["Review", "Next"]);
  for (const quiet of [true, false]) {
    const items = presentPage(ledger(tl.rows, { quiet }));
    assert.deepEqual(kinds(items), ["user", "md", "hc", "hc", ...(quiet ? [] : ["ops"]), "md", "user"]);
    assert.ok(items.slice(0, -1).every(x => x.n === 1 && x.turnKey === "u:q"));
    assert.ok(items.slice(1, -1).every(x => x.connectUp));
    assert.ok(items.slice(0, -2).every(x => x.connectDown));
    assert.equal(items.at(-2).connectDown, false);
    assert.equal(items.at(-1).n, 2);
    assert.equal(items.at(-1).turnKey, "u:next");
    for (const event of items.slice(2, 4)) {
      assert.equal(event.role, "event");
      assert.equal(event.r.from.name, "reviewer");
      assert.equal(event.reply, undefined);
    }
    assert.deepEqual(items.filter(x => x.first).map(x => x.reply.parts), [["Checking."], ["Confirmed."]]);
    assert.deepEqual(kinds(ledger(tl.rows, { quiet, folded: new Set(["u:q"]) })), ["user", "user"]);
  }
});

test("a clipped hc row keeps its fold target without a stray line or assistant signature", () => {
  const items = ledger([
    { kind: "user", key: "q" }, { kind: "hc", key: "h", text: "Done" },
    { kind: "reply", key: "a", text: "Thanks." },
  ]);
  const page = pageOf(items, "hc|h", 2);
  assert.deepEqual(page.rows.map(x => [x.turnKey, x.first, x.connectUp, x.connectDown]),
    [["q", false, false, true], ["q", true, true, false]]);
  const only = pageOf(items, "hc|h", 1).rows[0];
  assert.equal(only.role, "event");
  assert.ok(!only.connectUp && !only.connectDown && !only.first);
  assert.ok(items[1].connectUp && items[1].connectDown);
});

test("a queued sub-agent hand-back keeps its own card inside the preceding fold", () => {
  const report = "Found two issues.\n\n| file | line |\n| --- | --- |\n| a.js | 12 |";
  const handoff = { type: "attachment", uuid: "queued", attachment: {
    type: "queued_command", commandMode: "prompt", isMeta: true,
    prompt: `<agent-message from="a01234">\n[Subagent hand-back] The report follows:\n  ${report}\n</agent-message>`,
    origin: { kind: "peer", from: "a01234", handback: true, handbackReportText: report },
  } };
  const tl = buildTimeline([user("q", "Review"), reply("a", "Checking."), handoff, reply("b", "Confirmed.")]);
  const items = ledger(tl.rows, { quiet: true });
  assert.deepEqual(kinds(items), ["user", "md", "hc", "md"]);
  assert.equal(items[2].r.text, report);
  assert.deepEqual(items[2].r.from, { name: "Sub-agent", address: "a01234" });
  assert.equal(items[3].md, "Confirmed.");
  assert.deepEqual(kinds(ledger(tl.rows, { folded: new Set([tl.rows[0].key]), quiet: true })), ["user"]);
  assert.deepEqual(tl.history, ["Review"]);
});

test("quotes preserve empty lines and prefix every command, envelope and source label", () => {
  const quote = quoted("t7\nBash", "/compact\r\n\r<agent-message from=\"a1\">\n!pwd");
  assert.equal(quote, "> t7 Bash\n> /compact\n> \n> <agent-message from=\"a1\">\n> !pwd\n\n");
});

test("quoted command markup stays literal when it returns through Claude's transcript", () => {
  for (const text of ["[Image #23]", "<command-name>/compact</command-name>", "<bash-input>pwd</bash-input>", "<local-command-stdout>done</local-command-stdout>"]) {
    const prompt = quoted("t7", text) + "Explain this.";
    const tl = buildTimeline([user("q", prompt)]);
    assert.deepEqual(kinds(ledger(tl.rows, {})), ["user"]);
    assert.deepEqual(tl.history, [prompt]);
  }
});

const prompts = count => ledger(buildTimeline(Array.from({ length: count }, (_, i) => user("q" + i, "Prompt " + i))).rows, {});

test("older pages partition history without duplicates and walking forward restores the newest page", () => {
  for (const count of [0, 1, PAGE - 1, PAGE, PAGE + 3, PAGE * 2, PAGE * 2 + 1]) {
    const all = prompts(count);
    const newest = pageOf(all, null);
    assert.equal(newest.next, null);
    assert.deepEqual(keys(newest.rows), keys(all.slice(-PAGE)));
    const pages = [newest];
    while (pages[0].previous != null) {
      assert.ok(pages.length < Math.ceil(count / PAGE), "previous must advance");
      pages.unshift(pageOf(all, pages[0].previous));
    }
    const flattened = pages.flatMap(p => p.rows);
    assert.equal(flattened.length, count, "page overlap for " + count + " rows");
    assert.deepEqual(keys(flattened), keys(all));
    for (let i = 1; i < pages.length; i++) {
      assert.deepEqual(keys(pageOf(all, pages[i - 1].next).rows), keys(pages[i].rows));
    }
  }
});

test("loading earlier records or receiving new output does not shift an anchored page", () => {
  const all = prompts(28);
  const page = pageOf(all.slice(3, -3), all[10].key, 8);
  const expanded = pageOf(all, page.rows[0].key, 8);
  assert.deepEqual(keys(page.rows), keys(all.slice(10, 18)));
  assert.deepEqual(keys(expanded.rows), keys(page.rows));
  const older = pageOf(all.slice(1, -3), page.previous, 8);
  assert.deepEqual(keys(older.rows), keys(all.slice(2, 10)));
  assert.deepEqual(keys(pageOf(all, page.previous, 8).rows), keys(older.rows));
  assert.deepEqual(keys(pageOf(all, older.next, 8).rows), keys(page.rows));
  assert.deepEqual(keys(pageOf(all, "missing", 8).rows), keys(all.slice(-8)));
});

test("Only canonical local pictures and generated diagrams can open a preview", () => {
  const data = "C:/app/data/timeline-terminal-chat";
  const valid = path => localImage(path, "windows", data);
  assert.equal(valid("C:\\local\\picture.jpg"), true);
  assert.equal(valid(data + "/mermaid/0sg8v2j1hg0z7h.svg"), true);
  assert.equal(localImage("/home/demo/hello.webp", "linux"), true);
  for (const path of ["//share/1.png", "\\\\?\\C:\\image.png", "C:/con.jpg", "C:/cache/../1.png",
    "C:/tmp/report.svg", data + "/bad.svg", "/tmp/x.png", "relative.png", "C:/a.png.txt", "C:/x.exe"]) {
    assert.equal(valid(path), false, path);
  }
});

test("Large lists of files have a bounded set of buttons under the same reply", () => {
  const item = { key: "md|key", kind: "md", md: "path.txt" };
  const files = Array.from({ length: 200 }, (_, i) => ({ path: "C:/demo/" + i + ".txt" }));
  const index = new Map([[item.key, { text: item.md, markdown: item.md, targets: [], files }]]);
  const page = i => withFileRows([item], index, 10, {}, new Map([[item.key, i]]));
  assert.equal(page(0).length, 6);
  assert.equal(page(4)[1].file, files[4]);
  assert.equal(page(4).at(-1).kind, "file-page");
  assert.equal(page(400).at(-2).file, files.at(-1));
});

test("an interrupt belongs to the last visible segment exactly once, including with hidden tools", () => {
  const bash = call("x", "Bash", { command: "pwd" });
  const stop = user("stop", "[Request interrupted by user]");
  const thinking = { type: "thinking", thinking: "" };
  for (const [blocks, expected] of [
    [["Checking.", bash], ["md", "ops"]],
    [[bash, "Checking."], ["ops", "md"]],
    [[bash], ["ops"]],
    [["Checking.", thinking], ["md"]],
    [[thinking], []],
    [[], []],
  ]) {
    const tl = buildTimeline([user("q", "Hi"), reply("r", ...blocks), stop, user("after", "Next")]);
    assert.equal(tl.rows.filter(r => r.interrupted || r.kind === "note").length, 1);
    for (const quiet of [false, true]) {
      const items = ledger(tl.rows, { quiet });
      assert.deepEqual(kinds(items), ["user", ...expected.filter(x => !quiet || x !== "ops"), "note", "user"]);
      assert.equal(items.at(-2).r.text, "Interrupted");
      assert.equal(items.at(-2).turnKey, "u:q");
      assert.equal(items.at(-2).connectDown, false);
      assert.deepEqual(kinds(ledger(tl.rows, { quiet, folded: new Set(["u:q"]) })), ["user", "user"]);
    }
  }
});

test("An interrupted reply and an interrupted tool carry a visible stop marker", () => {
  const rows = [{ kind: "reply", key: "r", text: "hello", interrupted: true },
    { kind: "turn", key: "t", items: [], interrupted: true }];
  assert.deepEqual(ledger(rows, {quiet:true}).map(x => x.kind), ["md", "note", "note"]);
  const first = {key: "first"};
  assert.deepEqual(pageOf([first], {before: "first"}).rows, [first]);
});
