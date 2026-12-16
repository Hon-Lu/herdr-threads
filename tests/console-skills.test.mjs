import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildTimeline } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { skillInk } from "../threads/mods/timeline-terminal-chat/inline.js";
import { plainMd, fontFrom } from "../threads/mods/timeline-terminal-chat/rich.js";
import { findEntries, highlightMatches, activeMark } from "../threads/mods/timeline-terminal-chat/search.js";
import { ledger } from "../threads/mods/timeline-terminal-chat/ledger.js";
import { messageFont, turnLayout } from "../threads/mods/timeline-terminal-chat/appearance.js";
import { LOOK } from "../threads/mods/timeline-terminal-chat/look.js";

const user = (content, extra) => ({ type: "user", message: { content }, ...extra });
const command = (name, args = "") => user("<command-name>/" + name + "</command-name><command-args>" + args + "</command-args>", { origin: { kind: "human" } });
const call = skill => ({ type: "assistant", message: { content: [{ type: "tool_use", id: "s", name: "Skill", input: { skill } }] } });
const result = (is_error = false) => user([{ type: "tool_result", tool_use_id: "s", is_error, content: is_error ? "Unknown skill" : "Launching skill" }]);
const prompt = (...events) => buildTimeline(events).rows[0];
const marks = row => row.skillMarks?.map(({ start, end }) => row.text.slice(start, end)) ?? [];

test("The log confirms a manual skill without treating local settings or ordinary mentions as invocations", () => {
  assert.deepEqual(marks(prompt(command("demo:check", "more"))), ["/demo:check"]);
  const legacy = user("<command-name>/check</command-name>", { promptId: "1" });
  const body = user("hidden", { isMeta: true, invokedSkill: { name: "check" }, promptId: "1" });
  assert.deepEqual(marks(prompt(legacy)), []);
  assert.deepEqual(marks(prompt(legacy, body)), ["/check"]);
  assert.deepEqual(marks(prompt(legacy, { ...body, promptId: "2" })), []);
  for (const name of ["model", "effort", "compact", "help"]) assert.deepEqual(marks(prompt(command(name))), []);
  assert.deepEqual(marks(prompt(command("check"), user("<local-command-stderr>Not found</local-command-stderr>"))), []);
  assert.deepEqual(marks(prompt(user("/check"))), []);
});

test("Only successful Skill calls matching a command in the same user turn count", () => {
  const request = user("🌘 請 /check，接著比對 /other");
  const tool = call("demo:check");
  assert.deepEqual(marks(prompt(request, tool, result())), ["/check"]);
  assert.deepEqual(marks(prompt(request, tool)), []);
  assert.deepEqual(marks(prompt(request, tool, result(true))), []);
  assert.deepEqual(marks(prompt(command("check"), tool, result(true))), []);
  assert.deepEqual(marks(prompt(request, tool, { ...result(), toolUseResult: { success: false } })), []);
  assert.deepEqual(marks(prompt(request, { ...tool, isSidechain: true }, result())), []);
  assert.deepEqual(marks(prompt(request, user("next"), tool, result())), []);
  for (const text of ["Run the checks", "/check-later", "/check/log", "https://example.org/check", "> /check", "`/check`", "/other:check"])
    assert.deepEqual(marks(prompt(user(text), tool, result())), []);
});

function card(row, { query, ink = "#edc589", pending = false } = {}) {
  const documents = [], tips = [];
  const el = (id, text) => {
    const props = { id, text, highlights: [] };
    if (text) documents.push(props);
    return new Proxy({}, { get: (_, op, api) => (...args) => {
      if (op === "when") { if (args[0]) args[1](api); }
      else if (op === "tooltip") tips.push(args[0]);
      else if (op === "highlight_range") props.highlights.push(args);
      else props[op] = args[0];
      return api;
    } });
  };
  const host = { LOOK, ICON: () => "", baseName: s => s, messageFont, plainMd, fontFrom, skillInk, highlightMatches, TextView: { markdown: el },
    h_flex: el, v_flex: el, div: el, svg: () => el(), icon: () => el() };
  const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/timeline.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const render = new Function(...Object.keys(host), source + "\nreturn prompt;")(...Object.values(host));
  const [item] = ledger([row]);
  const view = { scope: {}, search: query ? { query, at: 0, hits: findEntries([item], query) } : null };
  if (pending) item.kind = "pending";
  render(view, item, { skillInk: ink, messageText: "#eee" }, 640, turnLayout(640), "p", "You");
  assert.equal(documents.length, 1);
  return { document: documents[0], tips, view };
}

test("A confirmed skill stays in one selectable and searchable document, including escaped punctuation", () => {
  const row = prompt(command("demo:quick-check", "原文 **123**\n下一行"));
  const { document: doc, tips, view } = card(row, { query: "/demo:quick-check" });
  assert.equal(doc.text.replace(/<mark color="#18181b01">|<\/mark>/g, ""), plainMd(row.text));
  assert.ok(doc.text.startsWith("/demo:quick\\-check <mark"));
  assert.equal(doc.text_color, "#edc589");
  assert.equal(doc.raw_html, true);
  assert.deepEqual(doc.highlights, [[0, "/demo:quick\\-check".length, activeMark]]);
  doc.on_selection_change({ text: row.text }, { notify() {} });
  assert.deepEqual(view.selection, { id: "p-0", source: "You", text: row.text });
  assert.deepEqual(tips, []);
  const middle = prompt(user("請用 /check 測試"), call("demo:check"), result());
  assert.match(card(middle).document.text, /<\/mark> \/check <mark/);
});

test("Fallback uses the header on other themes or unsafe markup, and pending prompts remain unmarked", () => {
  const row = prompt(command("check", "<img src='untrusted'>"));
  for (const c of [card(row), card(prompt(command("check")), { ink: null })]) {
    assert.equal(c.document.raw_html, false);
    assert.deepEqual(c.tips, ["Skill invoked · /check"]);
  }
  const waiting = card(prompt(command("check")), { pending: true });
  assert.equal(waiting.document.raw_html, false);
  assert.deepEqual(waiting.tips, []);
});
