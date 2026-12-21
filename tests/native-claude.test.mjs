// Native Claude Code names its process after its version (2.1.351). Its argv[0] still says claude.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as chatSend from "../threads/mods/terminal-chat/providers/claude/send.js";
import * as timelineSend from "../threads/mods/timeline-terminal-chat/providers/claude/send.js";
import { isClaude } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";
import { claudeProcess } from "../threads/shared/claude-process.js";

const native = { state: "live", status: { state: "idle" }, foreground: { name: "2.1.351", argv: ["claude", "--resume"], pid: 19 } };
const prompt = "─".repeat(40) + "\n❯ \n" + "─".repeat(40);
const withArgv0 = (argv0, more = {}) => ({ ...native, ...more, foreground: { ...native.foreground, argv: [argv0] } });

test("isClaude matches the executable name in argv[0], not a folder on its path", () => {
  assert.equal(isClaude(withArgv0("claude")), true);
  assert.equal(isClaude(withArgv0("/usr/local/bin/claude")), true);
  assert.equal(isClaude(withArgv0("C:\\Tools\\CLAUDE.EXE")), true);
  assert.equal(isClaude(withArgv0("/home/claude/bin/sh")), false);
});

test("isClaude keeps the shell and conflicting-app checks for argv[0]", () => {
  assert.equal(isClaude({ ...native, foreground: { name: "zsh", argv: ["claude"] } }), false);
  assert.equal(isClaude(withArgv0("claude", { app: "codex" })), false);
  assert.equal(isClaude(withArgv0("claude", { status: { state: "idle", app: "codex" } })), false);
});

for (const [name, send] of [["Agent Chat", chatSend], ["Timeline", timelineSend]]) {
  test(`${name} refuses a stale Claude identity before sending`, async () => {
    for (const terminal of [
      { ...native, status: { app: "claude-code", state: "idle" }, foreground: { name: "zsh", argv: ["claude"] } },
      { ...native, program: { key: "claude" }, foreground: { argv: ["/bin/bash"] } },
      { ...native, program: { key: "claude" }, report: { app: "codex" } },
      withArgv0("node", { program: { key: "claude" } }),
    ]) {
      const writes = [];
      const io = {
        hc: async args => {
          if (args[0] === "get") return { code: 0, stdout: JSON.stringify(terminal) };
          if (args[0] === "read") return { code: 0, stdout: prompt };
          writes.push(args);
          return { code: 0 };
        },
      };
      const r = await send.sendText(io, "t1", "must stay in the composer");
      assert.deepEqual(writes, []);
      assert.equal(r.reason, "gone");
    }
  });

  test(`${name} sends to native Claude Code when hc get has no app or program`, async () => {
    const sent = [];
    const io = {
      pause: async () => {},
      hc: async (args) => {
        if (args[0] === "get") return { code: 0, stdout: JSON.stringify(native) };
        if (args[0] === "read") return { code: 0, stdout: prompt };
        if (args[0] === "send") { sent.push(args.at(-1)); return { code: 0 }; }
        return { code: 0 };
      },
    };

    const r = await send.sendText(io, "t1", "hello");

    assert.deepEqual(r, { ok: true, aside: false });
    assert.deepEqual(sent, ["hello"]);
  });
}

function mentions({ name = "2.1.351", argv0 = "claude", pid = 19 } = {}) {
  const calls = [];
  const source = readFileSync(new URL("../threads/mods/threads-mentions/transcript.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const local = "/home/me/.claude";
  const record = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "local transcript" }] } });
  const host = {
    claudeProcess,
    hc: async (args) => { calls.push(args.join(" ")); return { stdout: JSON.stringify({ foreground: { name, argv: [argv0], pid } }) }; },
    exec: async () => ({ stdout: "\n" + record + "\n" }),
    home: () => "/home/me",
    window: () => ({ platform: "macos" }),
    readTextFile: async (p) => p === `${local}/sessions/${pid}.json` ? JSON.stringify({ sessionId: "s1" }) : null,
    fs: { readdir: async () => ["proj"], exists: async (p) => p === `${local}/projects/proj/s1.jsonl` },
  };
  const { transcriptText } = new Function(...Object.keys(host), source + "\nreturn { transcriptText };")(...Object.values(host));
  return { transcriptText, calls };
}

test("Mentions reads the local transcript of native Claude Code found by argv[0]", async () => {
  const m = mentions({ argv0: "/usr/local/bin/claude" });

  assert.equal(await m.transcriptText("t2"), "local transcript");
});

test("Mentions does not take a program in a folder named claude for Claude", async () => {
  const m = mentions({ argv0: "/home/claude/bin/sh" });

  assert.equal(await m.transcriptText("t2"), "");
});

test("Mentions ignores a shell even when its path or argv still says claude", async () => {
  for (const name of ["zsh", "/home/claude/bin/sh"]) {
    const m = mentions({ name, argv0: "claude" });
    assert.equal(await m.transcriptText("t2"), "");
  }
});

test("Mentions never reads a local transcript for a remote terminal with the same PID", async () => {
  const m = mentions();
  assert.equal(await m.transcriptText("t2"), "local transcript");

  const remote = await m.transcriptText("dev/t2");

  assert.equal(remote, "");
  assert.deepEqual(m.calls, ["get t2 --json"]);
});
