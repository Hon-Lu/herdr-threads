// Background activity is a read-only observation of the Claude Code footer.
// It must never grant permission to send a message to a busy terminal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { background, backgroundActivity } from "../threads/mods/timeline-terminal-chat/providers/claude/live.js";

const fixture = name => readFileSync(new URL(`fixtures/console/screen-${name}.txt`, import.meta.url), "utf8");
const rule = "─".repeat(54);
const mode = "⏵⏵ auto mode on (shift+tab to cycle)";
const screen = (footer, before = "", draft = "") => [before, rule, "❯ " + draft, rule, "  " + footer].join("\r\n");
const activity = (footer, before) => backgroundActivity(screen(footer, before));
const done = "✻ Brewed for 0s · done 11:05 AM · ";
const none = { count: 0, groups: [], label: "" };

test("count current groups once, with or without the wide management hint", () => {
  const mixed = { count: 2, groups: [{kind:"shell", count:1}, {kind:"monitor", count:1}], label:"1 shell, 1 monitor" };
  for (const footer of ["1 shell, 1 monitor", mode + " · 1 shell, 1 monitor · ↓ to manage",
    mode + " · 1 shell · 1 monitor\n  1 shell, 1 monitor", "2 background tasks · 1 shell, 1 monitor"]) {
    assert.deepEqual(activity(footer, done + "1 shell, 2 monitors still running"), mixed);
  }
  assert.deepEqual(activity("1 shell, 2 monitors"), {
    count:3, groups:[{kind:"shell",count:1},{kind:"monitor",count:2}], label:"1 shell, 2 monitors",
  });
  assert.deepEqual(activity("2 shells · ↓ to manage"), {
    count:2, groups:[{kind:"shell",count:2}], label:"2 shells",
  });
  assert.deepEqual(activity(mode + " · 1 background task"), {
    count:1, groups:[{kind:"task",count:1}], label:"1 background task",
  });
});

test("a total covers more specific labels, and duplicate agent indicators do not add up", () => {
  assert.deepEqual(activity("1 shell, 1 background task"), {
    count:1, groups:[{kind:"shell",count:1}], label:"1 shell",
  });
  assert.deepEqual(activity("3 background tasks · 1 background agent · 1 MCP task"), {
    count:3, groups:[{kind:"agent",count:1},{kind:"mcp",count:1},{kind:"task",count:1}],
    label:"1 agent, 1 MCP task, 1 background task",
  });
});

test("working and background activity are independent, including a retained done line", () => {
  const busy = fixture("working").replace(" · esc to interrupt", " · 1 shell · esc to interrupt");
  assert.deepEqual(backgroundActivity(busy), {count:1, groups:[{kind:"shell",count:1}], label:"1 shell"});
  assert.equal(background(busy), null);
  assert.deepEqual(activity(mode, done + "1 monitor still running"), {
    count:1, groups:[{kind:"monitor",count:1}], label:"1 monitor",
  });
  assert.deepEqual(activity(mode, done + "1 monitor still running\n✻ Crunched for 4s · done 11:06 AM"), none);
  assert.deepEqual(activity(mode, done + "1 monitor still running\n✻ Orbiting… (3s · ↓ 50 tokens)"), none);
  assert.deepEqual(activity(mode, "The report mentions 1 agent still running"), none);
});

test("empty activity requires a recognizable footer, not an empty transport response or picker", () => {
  for (const name of ["idle","working","thinking"]) assert.deepEqual(backgroundActivity(fixture(name)), none);
  for (const name of ["ask","permission","switch-model","write-named","plan-named"]) assert.equal(backgroundActivity(fixture(name)), null);
  for (const raw of ["", null, "1 shell", screen(""), screen("unrelated text"),
    screen("1 shell · Enter to select · Esc to cancel"), screen("1 shell · esc to deselect")]) {
    assert.equal(backgroundActivity(raw), null);
  }
});

test("ignore mentions, completed-agent hints, and numbers in drafts, tool output, and todo lists", () => {
  const raw = screen(mode + " · /tasks to see subagents", "Ran 1 shell command", "1 shell, 1 monitor");
  assert.deepEqual(backgroundActivity(raw), none);
  for (const extra of ["1 shell command", "2 tasks (1 done)", "3 agents completed", "/tasks to see subagents",
    "3 tasks · 1 in progress · 2 pending", "1 shell stopped", "time to run 3 monitors"]) {
    assert.deepEqual(activity(mode + " · " + extra), none);
  }
});

test("the main row is not a task, and a separate active agent is counted just once", () => {
  const panel = "  ● main\n  ◯ general-purpose  Demo Agent   4s";
  const agent = { count:1, groups:[{kind:"agent",count:1}], label:"1 agent" };
  assert.deepEqual(activity(panel), agent);
  assert.deepEqual(activity(mode + " · 1 background agent\n" + panel), agent);
  assert.deepEqual(activity(mode + " · 1 shell\n" + panel), {
    count:2, groups:[{kind:"shell",count:1},{kind:"agent",count:1}], label:"1 shell, 1 agent",
  });
  assert.deepEqual(activity("1 background task\n" + panel), agent);
  assert.deepEqual(activity(mode + "\n  ● main\n  ✗ reviewer    Failed\n  ✓ QA    Done"), none);
  assert.equal(activity("❯ " + panel), null);
  assert.equal(activity(panel + "\n  esc to deselect"), null);
  assert.deepEqual(activity(mode, panel), none);
});

test("prefer current footer to a stale done line and ignore completed rows in an agent panel", () => {
  const stale = done + "1 shell, 1 monitor still running";
  const partial = {count:1, groups:[{kind:"agent",count:1}], label:"1 agent"};
  const cleared = "✻ Cooked for 0s · done 11:05 AM\n❯ shell demo\n  Ran 1 shell command\n● demo\n✻ Brewed for 0s · done 11:05 AM";
  assert.deepEqual(activity(mode, cleared), none);
  assert.deepEqual(activity(mode + " · /tasks to see subagents", stale), none);
  assert.deepEqual(activity(mode + " · 0 background tasks", stale), none);
  assert.deepEqual(activity("● main\n ◯ general-purpose  Demo Agent   4s\n ◯ Reviewer   failed\n ◯ Docs   stopped", stale), partial);
  assert.deepEqual(activity(mode, "Reminder · done · 1 shell still running"), none);
  assert.equal(activity("1 shell · ↑/↓ to select"), null);
  assert.equal(activity("1 shell · tab to amend"), null);
});
