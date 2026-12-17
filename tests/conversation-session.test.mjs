// Regression fixtures use disposable registrations and synthetic terminal screens only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = id => new URL("../threads/mods/" + id + "/providers/claude/", import.meta.url);
const hr = "─".repeat(36);
const owner = "81111111-1111-4111-8111-111111111111";
const parked = "82222222-2222-4222-8222-222222222222";
const resumed = "83333333-3333-4333-8333-333333333333";
const cwd = "C:\\Demo";
const terminal = { address: "t1", state: "live", title: "Current work", foreground: { pid: 10, name: "claude.exe", cwd } };
const screen = "Update installed · claude respawn 83333333 when idle\n" + hr + " Current work ─❯\u00a0\n" + hr + "  ⏵⏵ auto mode on";
for (const id of ["timeline-terminal-chat", "terminal-chat"]) {
  const dir = mod(id);
  const { promptBody, dialogOn } = await import(new URL("live.js", dir));
  const { projectSlug, parseLines } = await import(new URL("parse.js", dir));
  test(id + " reads wrapped attachment frames, preserving drafts and rejecting menus", () => {
    assert.equal(promptBody(screen)?.text, "");
    const joined = "✻ Done" + " ".repeat(367) + hr + " Current work ─❯\u00a0\n" + hr + "  ⏸ manual mode on";
    assert.equal(promptBody(joined)?.text, "");
    assert.equal(promptBody(joined.replace("❯\u00a0", "❯\u00a0草稿"))?.text, "草稿");
    assert.equal(promptBody(hr + "❯\u00a0中文\n  第二行\n" + hr)?.text, "中文\n第二行");
    assert.equal(promptBody(hr + "\n❯ " + hr + "\n" + hr)?.text, hr);
    assert.equal(promptBody(hr + "\n❯ quote " + hr + "❯\n" + hr)?.text, "quote " + hr + "❯");
    assert.equal(promptBody(hr + " example ❯\n" + hr), null);
    assert.equal(promptBody(hr + "❯ 1. Allow\n2. Deny\n" + hr), null);
    assert.equal(promptBody(hr + "\n  Resume session\n  ❯ Item\n  enter to resume · esc to close"), null);
    assert.ok(dialogOn(hr + "\nApprove?\n❯ 1. Yes\n2. No\nEnter to confirm", true));
  });

  test(id + " resolves /resume from the visible background worker, never the parked fork", async () => {
    const registrations = new Map();
    const worker = (pid, sessionId, name) => ({ pid, sessionId, name, kind: "bg", cwd, jobId: sessionId.slice(0, 8) });
    registrations.set("10.json", { pid: 10, sessionId: owner, kind: "interactive", cwd, parkedJobId: parked.slice(0, 8) });
    registrations.set("20.json", { ...worker(20, parked, "Old"), unwatched: true });
    registrations.set("30.json", worker(30, resumed, "Current work"));
    const host = {
      ...await import(new URL("attached.js", dir)), home: () => "C:/User", projectSlug, parseLines, window: () => ({ platform: "windows" }),
      readdir: async p => p.endsWith("/sessions") ? [...registrations.keys(), "invalid.json"] : [owner, parked, resumed].map(i => i + ".jsonl"),
      readTextFile: async p => JSON.stringify(registrations.get(p.split("/").at(-1))),
      hc: async () => ({code:0,stdout:shown}),
    };
    let shown = screen;
    const code = readFileSync(new URL("reader.js", dir), "utf8").replace(/^import .*$/gm,"").replace(/^export /gm,"");
    const find = new Function(...Object.keys(host), code + "\nreturn findSession")(...Object.values(host));
    const active = (term = terminal, prev) => find(10, prev, cwd, null, term);
    const s = await active();
    assert.equal(s?.id, resumed);
    assert.equal(s.pid, 10);
    assert.equal(s.workerPid, 30);
    assert.ok(s.path.endsWith("/" + resumed + ".jsonl"));
    shown = hr + " Current work ─❯\n" + hr;
    assert.equal((await active())?.id, resumed);
    shown = "Session opened in another window\n";
    assert.equal(await active(), null);
    shown = hr + " Current work ─❯\n" + hr;
    const other = worker(40, "84444444-4444-4444-8444-444444444444", "Current work");
    registrations.set("40.json", other);
    assert.equal(await active(terminal, s), null);
    shown = screen;
    assert.equal((await active())?.id, resumed);
    registrations.get("30.json").unwatched = true;
    assert.equal(await active(), null);
    registrations.get("30.json").unwatched = false;
    registrations.get("30.json").cwd = "C:\\Other";
    assert.equal(await active(), null);
    registrations.get("30.json").cwd = cwd;
    registrations.delete("10.json");
    const direct = { ...terminal, foreground: { ...terminal.foreground, argv: ["claude.exe", "attach", resumed.slice(0,8)] } };
    assert.equal((await active(direct))?.id, resumed);
    assert.equal(await active(), null);
    registrations.set("10.json", { pid:10, sessionId:owner, kind:"interactive", cwd });
    assert.equal((await active(terminal, s))?.id, owner, "A real foreground session wins over content on screen");
  });
}
