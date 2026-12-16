// node tests/chat-nodebin.test.mjs
// No shell or agent is started. The real resolver, fallback order and probe run against fake processes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix as path } from "node:path";

const source = (name) => readFileSync(new URL("../threads/mods/terminal-chat/" + name, import.meta.url), "utf8");
function load(file, fn, host) {
  const code = source(file).replace(/^import .*$/gm, "").replace(/^export /gm, "");
  return new Function(...Object.keys(host), code + "\nreturn " + fn)(...Object.values(host));
}
function fixture(reply, platform = "macos") {
  const calls = [];
  const host = {
    window: () => ({ platform }), appHome: () => "/app",
    async exec(cmd, args) {
      calls.push([cmd, ...args]);
      const r = reply(cmd, args);
      if (!r) throw Error("not installed");
      return r;
    },
  };
  host.nodeBin = load("nodebin.js", "nodeBin", host);
  const reader = load("providers/claude/reader.js", "helper", host);
  const relay = load("providers/claude/relay.js", "findRunner", host);
  return { calls, nodeBin: host.nodeBin, reader, relay };
}
const ok = (stdout) => ({ code: 0, stdout });
const version = ok("v24.1.0\n");
const bin = "/Users/a/My $Tools/bin/node";
{
  const f = fixture((cmd) => cmd === "node" && version);
  assert.equal(await f.nodeBin(), "node");
  assert.equal((await f.reader()).name, "node");
  assert.match((await f.relay()).command("data"), /^node "/);
  assert.deepEqual(f.calls, [["node", "--version"]], "reuse the verified executable across helpers");
}
{
  const f = fixture((cmd) => cmd === "/bin/zsh" ? ok("Welcome!\n" + bin + "\n") : cmd === bin && version);
  assert.equal(await f.nodeBin(), bin);
  assert.deepEqual(f.calls, [["node", "--version"], ["/bin/zsh", "-lic", "command -v node"], [bin, "--version"]]);
  const relay = await f.relay();
  assert.ok(relay.command("data").startsWith('"/Users/a/My \\$Tools/bin/node" '));
  await relay.ask(["--config-dir"]);
  assert.equal(f.calls.at(-1)[0], bin, "exec receives the unescaped path");
  await (await f.reader()).run(["log"]);
  assert.equal(f.calls.at(-1)[0], bin);
}
for (const bad of [{ code: 1, stdout: "/stale/node" }, ok("alias node=bad"), ok("relative/node"), ok("/wrong/node")]) {
  const f = fixture((cmd) => ({
    "/bin/zsh": bad, "/bin/bash": ok(bin), [bin]: version, "/wrong/node": ok("not node"),
  })[cmd]);
  assert.equal(await f.nodeBin(), bin, "fall through to Bash for a failed shell or invalid candidate");
  assert.ok(!f.calls.some(([cmd]) => ["/stale/node", "relative/node", "alias node=bad"].includes(cmd)));
}
{
  let installed = false;
  const f = fixture((cmd) => installed && cmd === "node" && version);
  assert.equal(await f.nodeBin(), null);
  installed = true;
  assert.equal(await f.nodeBin(), "node", "a failed lookup is not cached");
}
{
  let attempts = 0;
  const f = fixture(() => ++attempts === 1 ? new Promise(() => {}) : version);
  void f.reader(); // simulated stopped build: the first exec never resolves
  const retry = f.reader();
  assert.equal(attempts, 2, "a new build can retry even when the first lookup is pending");
  assert.equal((await retry).name, "node");
}
for (const platform of ["windows", "linux", "macos"]) {
  const f = fixture((cmd) => cmd === "python3" && ok("ok"), platform);
  assert.equal((await f.reader()).name, "python3");
  assert.match((await f.relay()).command("data"), /^python3 "/);
  assert.equal(f.calls.some(([cmd]) => cmd.startsWith("/bin/")), platform === "macos");
}
{
  const f = fixture(() => null, "windows");
  assert.equal((await f.reader()).name, "powershell");
  assert.match((await f.relay()).command("data"), /^powershell /);
}

// The probe must keep PATH precedence while finding Claude outside the Dock's PATH.
for (const platform of ["darwin", "win32", "linux"]) {
  const env = { PATH: "/custom/bin:/usr/bin:/bin", KEEP: "yes" };
  const proc = { argv: [bin, "probe.cjs", "/project", "out"], execPath: bin, platform, env };
  let options;
  function spawn(cmd, _args, opts) {
    assert.equal(cmd, "claude");
    options = opts;
    return { on() {}, stdout: { on() {} } };
  }
  const modules = { child_process: { spawn }, fs: { readFileSync: () => "{}" }, os: { homedir: () => "/Users/a" }, path };
  new Function("require", "process", "setTimeout", source("providers/claude/probe.cjs"))((id) => modules[id], proc, () => {});
  assert.equal(env.PATH, "/custom/bin:/usr/bin:/bin");
  if (platform === "darwin") {
    assert.equal(options.env.KEEP, "yes");
    assert.equal(options.env.PATH, env.PATH + ":/Users/a/My $Tools/bin:/Users/a/.local/bin:/opt/homebrew/bin:/usr/local/bin");
  } else assert.equal(options.env, undefined);
}
console.log("ok   Node lookup, retries, reader and relay fallbacks, probe child PATH");
