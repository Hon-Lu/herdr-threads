// Exercise the remote programs without connecting to Herdr, SSH or Claude.
import { test } from "node:test";
import { contextInfo, contextWindow, modelKey } from "../threads/mods/timeline-terminal-chat/providers/claude/usage.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import * as attachment from "../threads/mods/timeline-terminal-chat/providers/claude/attached.js";
import { projectSlug, parseLines } from "../threads/mods/timeline-terminal-chat/providers/claude/parse.js";

function load(file, env, exports) {
  const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/" + file, import.meta.url), "utf8")
    .replace(/^import .* from .*;$/gm, "").replace(/^export /gm, "");
  return new Function(...Object.keys(env), source + "\nreturn {" + exports + "};")(...Object.values(env));
}

function reader(exec, machines = () => [], hc) {
  const { remoteExec } = load("remote-exec.js", { exec, machines }, "remoteExec");
  const remote = load("providers/claude/remote.js", { remoteExec }, "remoteSession,remoteRange,remoteCompact");
  const local = [];
  const forbidden = () => { local.push("local"); throw Error("unexpected host file access"); };
  const api = load("providers/claude/reader.js", {
    ...remote, ...attachment, hc, parseLines, projectSlug, exec: forbidden, appHome: forbidden, home: forbidden,
    readTextFile: forbidden, window: forbidden, readdir: forbidden,
  }, "findSession,Log");
  const compact = load("providers/claude/compact.js", {
    ...remote, modelKey, readTextFile: forbidden, home: forbidden,
  }, "compactWindow");
  return { ...api, ...compact, remoteExec, local };
}

test("Explicit machine and separate arguments are required, even for a cached runtime", async () => {
  const calls = [];
  const { remoteExec } = reader(async (cmd, argv, opts) => {
    calls.push([cmd, argv, opts]);
    if (argv.at(-1).includes("stdout.write('ok')")) return { code: 0, stdout: "ok" };
    return { code: 7, stderr: "failed" };
  });
  for (const bad of ["", undefined, null, "-flag", "local/tty", "   ", "space\n", "a\\b"])
    await assert.rejects(remoteExec(bad, "fixed", "python"), /machine/);
  assert.equal(calls.length, 0);
  const args = ["--help", "C:\\folder named 'X'\\", '繁體 & "more" $HOME ; `command`', "line\nbreak"];
  const r = await remoteExec("demo", "fixed", "python", args);
  assert.equal(r.code, 7);
  assert.deepEqual(calls[1].slice(0, 2), ["node", ["-e", "fixed", "--", ...args]]);
  assert.equal(calls.length, 2, "a nonzero exit code must not trigger a second program");
  await remoteExec("demo", "fixed", "python", ["again"]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([, , opts]) => opts.on === "demo" && opts.timeout > 0));
});

test("A disconnected operation is never repeated or redirected to local files", async () => {
  let tries = 0;
  const api = reader(async (_cmd, argv, { on }) => {
    assert.equal(on, "host");
    if (argv.at(-1).includes("stdout.write('ok')")) return { code: 0, stdout: "ok" };
    tries++;
    throw Error("unreachable");
  });
  assert.equal(await api.findSession(321, null, "/tmp/demo", "host"), null);
  assert.equal(tries, 1);
  await assert.rejects(new api.Log("/tmp/demo/chat.jsonl", "host").open(), /open/);
  assert.equal(tries, 2);
  assert.equal(await api.findSession(321, null, "/tmp/demo", ""), null);
  assert.deepEqual(api.local, []);
});

test("A missing interpreter and an offline core require different recovery steps", async () => {
  const unavailable = async () => { throw Error("could not start the program"); };
  const api = reader(unavailable, () => [{ name: "online", layout: "ready" }, { name: "away", layout: "unavailable" }]);
  await assert.rejects(api.findSession(42, null, "/repo", "online"), { code: "NO_RUNTIME" });
  assert.equal(await api.findSession(42, null, "/repo", "away"), null);
  assert.deepEqual(api.local, []);
});

test("Windows and POSIX registrations stay separate even with identical PID and session IDs", async () => {
  const registry = {
    win: { home: "D:\\Users\\Lee\\", platform: "windows", root: "C:\\Config\\Claude", found: true,
      session: { pid: 30, cwd: "E:\\Repo 資料", sessionId: "id" } },
    ssh: { home: "/users/remote", platform: "linux", root: "/mnt/config", found: false,
      session: { pid: 30, cwd: "/remote/src", sessionId: "id" } },
  };
  const { findSession, local } = reader(async (_cmd, argv, { on }) => ({
    code: 0, stdout: argv.at(-1) === "30" ? JSON.stringify(registry[on]) : "ok",
  }));
  const win = await findSession(30, null, "e:/repo 資料/", "win");
  assert.equal(win.path, "C:/Config/Claude/projects/E--Repo---/id.jsonl");
  assert.equal(win.home, "D:/Users/Lee");
  assert.equal(win.platform, "windows");
  assert.equal(win.machine, "win");
  const ssh = await findSession(30, win, "/remote/src/", "ssh");
  assert.equal(ssh.path, null, "a different host may still be waiting for its first prompt");
  assert.equal(ssh.dir, "/mnt/config/projects/-remote-src");
  assert.equal(await findSession(30, ssh, "/remote/Src", "ssh"), null);
  assert.equal(await findSession(30, ssh, "/remote\\src", "ssh"), null);
  registry.ssh.found = true;
  assert.ok((await findSession(30, ssh, "/remote/src", "ssh")).path);
  registry.ssh.found = false;
  assert.equal(await findSession(30, null, "/remote/src", "ssh"), null);
  assert.ok(await findSession(30, win, null, "win"));
  for (const bad of [{ kind: "background" }, { pid: 44 }, { pid: undefined }, { sessionId: "../other" },
    { cwd: "\\\\server\\share" }, { cwd: "/linux" }]) {
    const saved = registry.win.session;
    registry.win.session = { ...saved, ...bad };
    assert.equal(await findSession(30, null, null, "win"), null);
    registry.win.session = saved;
  }
  assert.deepEqual(local, []);
});

const python = process.platform === "win32" ? "python" : "python3";
const noPython = spawnSync(python, ["-I", "-c", "pass"], { windowsHide: true }).status !== 0;

function fixture(t, runtime, hc) {
  const parent = resolve(tmpdir()), prefix = "console-reader-";
  const dir = mkdtempSync(join(parent, prefix));
  t.after(() => {
    assert.equal(dirname(dir), parent);
    assert.ok(basename(dir).startsWith(prefix));
    rmSync(dir, { recursive: true, force: true });
  });
  const home = join(dir, "home"), root = join(dir, "custom settings"), cwd = join(dir, "專案 'demo' 💡 & $1");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: root };
  const log = join(root, "projects", projectSlug(cwd), "demo.jsonl");
  const reg = join(root, "sessions", "42.json");
  const registration = { pid: 42, sessionId: "demo", kind: "interactive", cwd };
  mkdirSync(home);
  mkdirSync(cwd);
  mkdirSync(dirname(reg), { recursive: true });
  writeFileSync(reg, JSON.stringify(registration));
  const calls = [], transfers = [];
  const api = reader(async (cmd, argv, options) => {
    calls.push({ cmd, argv, options });
    if (cmd !== runtime) throw Error("missing program");
    const r = spawnSync(cmd === "node" ? process.execPath : python, argv, {
      windowsHide: true, env, cwd: home, encoding: "utf8", maxBuffer: 8 << 20, timeout: options.timeout,
    });
    if (r.error) throw r.error;
    transfers.push(r.stdout);
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }, undefined, hc);
  t.after(() => {
    assert.deepEqual(api.local, []);
    assert.ok(calls.every(c => c.options.on === "target" && !c.options.cwd));
    assert.ok(calls.every(c => !c.argv.slice(0, 2).some(arg => arg.includes(dir))));
  });
  return { ...api, home, root, cwd, env, reg, log, registration, transfers };
}

for (const runtime of ["node", "python3"]) {
  const skip = runtime !== "node" && noPython;
  test(runtime + " resolves compression on its own host and emits only a scope and a threshold", { skip }, async t => {
    const f = fixture(t, runtime), model = "us.anthropic.claude-opus-5-5[1m]";
    const session = { cwd: f.cwd, machine: "target" };
    const dir = join(f.cwd, ".claude");
    mkdirSync(dir);
    const set = (base, setting, local = false) => writeFileSync(join(base, local ? "settings.local.json" : "settings.json"),
      JSON.stringify({ ...setting, env: { secret: "NEVER_TRANSFER" } }));
    const get = async (expected, source) => {
      const setting = await f.compactWindow(model, session, "target");
      assert.equal(setting?.source, source);
      assert.equal(contextInfo(164000, contextWindow({ model }), setting?.tokens, { model, version: "2.1.334" }).left, expected);
    };
    await get(203000, "Model default");
    set(f.root, { autoCompactWindow: 1000000 });
    await get(803000, "User");
    set(dir, { autoCompactWindow: 267000 });
    await get(70000, "Project");
    set(dir, { modelSettings: { "claude-opus-5-5": { autoCompactWindow: 467000 } } }, true);
    await get(270000, "Project local");
    set(dir, { modelSettings: { "claude-opus-5-5@20261216": { autoCompactWindow: "auto" } } }, true);
    await get(203000, "Project local");
    writeFileSync(join(dir,"settings.local.json"),'{"invalid":"NEVER_TRANSFER",');
    assert.equal(await f.compactWindow(model, session, "target"), null);
    assert.equal(await f.compactWindow(model, session, "other"), null);
    assert.ok(f.transfers.every(s => /^(?:ok|null|\[[0-3],\s*(?:\d+|null)\])$/.test(s.trim())));
  });

  test(runtime + " follows the visible worker on the remote host without leaking other registrations", { skip }, async t => {
    let screen = "─".repeat(40) + " Work ─❯\n" + "─".repeat(48);
    const f = fixture(t, runtime, async args => {
      assert.deepEqual(args, ["read", "target/t1", "--lines", "0"]);
      return { code: 0, stdout: screen };
    });
    const terminal = { address: "target/t1", foreground: { pid: 42 }, title: "Work" };
    const sessionId = "12345678-1111-4222-8333-000000000000";
    const job = { kind: "bg", name: "Work", jobId: "12345678", pid: 43, cwd: f.cwd, sessionId, secret: "NEVER_TRANSFER" };
    const add = worker => writeFileSync(join(dirname(f.reg), worker.pid + ".json"), JSON.stringify(worker));
    add({ ...f.registration, parkedJobId: "aaaaaaaa" });
    add(job);
    add({ ...job, pid: 41, cwd: f.home, name: "NEVER_TRANSFER" });
    mkdirSync(dirname(f.log), { recursive: true });
    writeFileSync(join(dirname(f.log), sessionId + ".jsonl"), '{"id":1}\n');
    const find = () => f.findSession(42, null, f.cwd, "target", terminal);
    const active = await find();
    assert.equal(active?.id, sessionId);
    assert.equal(await f.findSession(42, null, f.cwd, "target", { ...terminal, address: "t1" }), null);
    assert.equal(active.workerPid, 43);
    assert.ok(active.path.endsWith(sessionId + ".jsonl"));
    add({ ...job, pid: 44, jobId: "bbbbbbbb", sessionId: sessionId.replace("12345678", "bbbbbbbb") });
    assert.equal(await find(), null, "same title must not decide");
    screen = "Update installed · claude respawn 12345678 when idle\n" + screen;
    assert.equal((await find())?.workerPid, 43);
    add({ ...job, unwatched: true });
    assert.equal(await find(), null);
    add(job);
    unlinkSync(f.reg);
    terminal.foreground.argv = ["claude", "attach", job.jobId];
    assert.equal((await find())?.id, sessionId);
    assert.ok(f.transfers.every(s => !s.includes("NEVER_TRANSFER")));
  });

  test(runtime + " discovers only the registered session on the remote machine", { skip }, async t => {
    const f = fixture(t, runtime);
    const find = known => f.findSession(42, known, f.cwd, "target");
    const session = await find(null);
    assert.equal(session.root, f.root.replaceAll("\\", "/"));
    assert.equal(session.home, f.home.replaceAll("\\", "/"));
    assert.equal(session.path, null);
    mkdirSync(dirname(f.log), { recursive: true });
    writeFileSync(f.log, "");
    const current = await find(session);
    assert.equal(current.path, f.log.replaceAll("\\", "/"));
    const empty = new f.Log(current.path, "target");
    assert.equal(await empty.open(), true);
    assert.deepEqual([empty.start, empty.end, empty.size], [0, 0, 0]);
    unlinkSync(f.log);
    assert.equal(await find(null), null);
    writeFileSync(f.reg, JSON.stringify({ ...f.registration, sessionId: "../bad" }));
    assert.equal(await find(null), null);
    delete f.env.CLAUDE_CONFIG_DIR;
    const root = join(f.home, ".claude");
    mkdirSync(join(root, "sessions"), { recursive: true });
    writeFileSync(join(root, "sessions", "42.json"), JSON.stringify({ ...f.registration, sessionId: "fresh" }));
    assert.equal((await find(null)).root, root.replaceAll("\\", "/"));
  });

  test(runtime + " reads older and new records by original bytes and removes large image payloads", { skip }, async t => {
    const f = fixture(t, runtime);
    const line = (id, text) => JSON.stringify({ id, text }) + "\r\n";
    const first = line(1, "A".repeat(640000)), second = line(2, "B".repeat(620000));
    const third = line(3, "文字 🌙"), partial = line(4, "正在寫入");
    mkdirSync(dirname(f.log), { recursive: true });
    writeFileSync(f.log, first + second + third + partial.slice(0, -5));
    const log = new f.Log(f.log, "target");
    await log.open();
    assert.deepEqual(log.records.map(r => r.id), [2, 3]);
    assert.equal(log.start, Buffer.byteLength(first));
    assert.equal(log.end, Buffer.byteLength(first + second + third));
    assert.equal(await log.older(), 1);
    assert.equal(log.prepended, 1);
    assert.equal(await log.more(), false);
    appendFileSync(f.log, partial.slice(-5));
    assert.equal(await log.more(), true);
    const big = '{"id":5,"source":{"data" : "' + "Z".repeat(5 * 1048576) + '"}}\n';
    appendFileSync(f.log, big);
    assert.equal(await log.more(), true);
    assert.deepEqual(log.records.map(r => r.id), [1, 2, 3, 4, 5]);
    assert.equal(log.records.at(-1).source.data, "");
    assert.equal(log.end, Buffer.byteLength(first + second + third + partial + big));
    assert.ok(f.transfers.every(out => !out.includes("Z".repeat(300))));
    assert.equal(await log.more(), false);
    writeFileSync(f.log, line(6, "重寫"));
    assert.equal(await log.more(), true);
    assert.deepEqual(log.records, [{ id: 6, text: "重寫" }]);
  });

  test(runtime + " reopens from the dispatch byte when a three-image prompt falls outside the tail", { skip }, async t => {
    const f = fixture(t, runtime);
    const image = n => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "Z".repeat(n) } });
    const line = (uuid, type, text, ...images) => JSON.stringify({
      uuid, type, message: { content: [...images, { type: "text", text }] },
    }) + "\r\n";
    const prior = line("old", "user", "先前的圖 🌙", image(850000));
    const prompt = line("new", "user", "核對三張圖", image(450000), image(450000), image(450000));
    const answer = line("reply", "assistant", "收到");
    mkdirSync(dirname(f.log), { recursive: true });
    writeFileSync(f.log, prior);
    const before = new f.Log(f.log, "target");
    await before.more();
    const since = before.end;
    assert.equal(since, Buffer.byteLength(prior));
    appendFileSync(f.log, prompt + answer);
    const tail = new f.Log(f.log, "target");
    await tail.more();
    assert.deepEqual(tail.records.map(r => r.uuid), ["reply"]);

    const log = new f.Log(f.log, "target");
    assert.equal(await log.more(since), true);
    assert.deepEqual(log.records.map(r => r.uuid), ["new", "reply"]);
    assert.deepEqual(log.records[0].message.content.filter(b => b.type === "image").map(b => b.source.data), ["", "", ""]);
    assert.equal(log.records[0].message.content.at(-1).text, "核對三張圖");
    assert.equal(log.start, since);
    assert.equal(log.end, Buffer.byteLength(prior + prompt + answer));
    assert.equal(await log.more(), false);
    appendFileSync(f.log, line("next", "user", "下一步"));
    assert.equal(await log.more(), true);
    assert.equal(await log.older(), 1);
    assert.deepEqual(log.records.map(r => r.uuid), ["old", "new", "reply", "next"]);
    assert.equal(await log.more(), false);
    assert.ok(f.transfers.every(out => !out.includes("Z".repeat(300))));
  });
}

test("An older SSH page arriving after more() reopens a truncated log cannot enter the replacement history", async () => {
  // Both files happen to start their visible tail at the same byte. Checking
  // only the offset would let a response from the previous file slip through.
  const start = 1300000, oldSize = 2000000, newSize = 1700000;
  const reply = (size, from, to, id) => ({
    code: 0, stdout: [size, from, to].join(" ") + "\n" + (id ? JSON.stringify({ id }) + "\n" : ""),
  });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const modes = [];
  const remoteRange = async (machine, [path, mode]) => {
    assert.equal(machine, "target");
    assert.equal(path, "/remote/chat.jsonl");
    modes.push(mode);
    if (mode === "before") return pending;
    if (mode === "after") return reply(newSize, newSize, newSize);
    return modes.length === 1 ? reply(oldSize, start, oldSize, "old") : reply(newSize, start, newSize, "new");
  };
  const { Log } = load("providers/claude/reader.js", { parseLines, remoteRange }, "Log");
  const log = new Log("/remote/chat.jsonl", "target");
  await log.open();
  const earlier = log.older();
  assert.equal(await log.more(), true);
  assert.deepEqual(modes, ["tail", "before", "after", "tail"]);
  assert.deepEqual(log.records, [{ id: "new" }]);
  release(reply(oldSize, 510000, start, "stale"));
  assert.equal(await earlier, 0);
  assert.deepEqual(log.records, [{ id: "new" }]);
  assert.deepEqual([log.start, log.end, log.size, log.prepended], [start, newSize, newSize, 0]);
});
