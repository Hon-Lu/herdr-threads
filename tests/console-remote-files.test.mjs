// Exercise the real remote helpers via argv, in isolated directories. No Core,
// Herdr App, desktop opener, shell or existing relay / session files are used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { dirname, basename, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { readSaved } from "../threads/mods/timeline-terminal-chat/providers/claude/usage.js";
import { imageSize } from "../threads/mods/timeline-terminal-chat/pics.js";
import { pathKey, resolveFile, standaloneOpen, withFileRows, checkFileBatch } from "../threads/mods/timeline-terminal-chat/file-links.js";

const python = process.platform === "win32" ? "python" : "python3";
const noPython = spawnSync(python, ["-I", "-c", "pass"], { windowsHide: true }).status !== 0;
const platform = process.platform === "win32" ? "windows" : "linux";
const slash = path => path.replaceAll("\\", "/");

function load(file, env, expr) {
  const source = readFileSync(new URL("../threads/mods/timeline-terminal-chat/" + file, import.meta.url), "utf8")
    .replace(/^import .* from .*;$/gm, "").replace(/^export (?:default )?/gm, "");
  return new Function(...Object.keys(env), source + "\nreturn " + expr + ";")(...Object.values(env));
}

function fixture(t, runtime) {
  const parent = resolve(tmpdir()), prefix = "console-files-";
  const dir = mkdtempSync(join(parent, prefix));
  t.after(() => {
    assert.equal(dirname(dir), parent);
    assert.ok(basename(dir).startsWith(prefix));
    rmSync(dir, { recursive: true, force: true });
  });
  const local = slash(join(dir, "client")), remote = slash(join(dir, "遠端 'docs' & $1 [專案]"));
  const machine = "box", clientHome = local + "/App", remoteHome = remote + "/設定 & app";
  mkdirSync(local);
  mkdirSync(remote);
  const calls = [], localReads = [], commands = [], shared = [], warnings = [], pending = [];
  const env = { ...process.env, USERPROFILE: remote, HOME: remote, HERDR_APP_HOME: remoteHome };
  const state = { panel: true, active: true, afterExec: null };
  const exec = async (cmd, argv, { on, timeout }) => {
    assert.equal(on, machine);
    if (cmd !== runtime) throw Error("unavailable");
    const args = argv.slice(3);
    const r = spawnSync(cmd === "node" ? process.execPath : python, argv, {
      windowsHide: true, encoding: "utf8", cwd: remote, env, timeout, maxBuffer: 8 << 20,
    });
    if (r.error) throw r.error;
    if (args.length) {
      calls.push(args);
      state.afterExec?.(r, args);
    }
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const { remoteExec } = load("remote-exec.js", { exec, machines: () => [] }, "{ remoteExec }");
  const files = load("remote-files.js", { remoteExec }, "{ remoteProbe, remoteFiles, remotePicture }");
  const { findNode } = load("ui.js", {}, "{ findNode }");
  // Both hosts expose the same absolute workspace paths. Redirect the client's
  // filesystem to a different tree to detect accidental reads of a namesake.
  const clientPath = p => {
    localReads.push(p);
    const path = p.startsWith(remote + "/") ? local + p.slice(remote.length) : p;
    const normalized = slash(resolve(path));
    assert.ok(normalized === local || normalized.startsWith(local + "/"));
    return path;
  };
  const readTextFile = async (path, options) => {
    if (options?.on != null) {
      assert.equal(options.on, machine);
      assert.ok(slash(resolve(path)).startsWith(remote + "/"));
      return readFileSync(path, "utf8");
    }
    const p = clientPath(path);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  const host = {
    remoteExec, ...files, findNode, pathKey, resolveFile, standaloneOpen, readSaved, readTextFile,
    exists: async p => existsSync(clientPath(p)), readdir: async (p, opts) => readdirSync(clientPath(p), opts),
    layout: () => state.panel ? { id: "panel-body", children: [{ id: "files", content: { mod: "threads-files" } }] } : null,
    run: (...args) => commands.push(args), setShared: (...args) => shared.push(args),
    notify: notice => warnings.push(notice), appHome: () => clientHome,
    window: () => ({ platform: platform === "windows" ? "linux" : "windows" }),
    exec: () => assert.fail("the desktop must not open a remote path"),
    writeTextFile: () => assert.fail("reading usage must not update settings"), View: class {},
  };
  const links = load("open-link.js", host, "{ fileProbe, openChatFile }");
  const { readUsage } = load("providers/claude/relay.js", host, "{ readUsage }");
  const view = {
    machine, sess: { machine, platform }, addr: machine + "/t1", fileIndex: new Map(),
    currentTarget: () => () => state.active, pvFocus: { focus() {} },
    openRemoteFile: load("main.js", host, "TimelineTerminalChat.prototype.openRemoteFile"),
    openPreview: (paths, i) => { state.picture = paths[i]; },
  };
  const click = async (file, attached) => {
    const cx = { notify() {}, spawn: fn => pending.push(fn(cx)) };
    links.openChatFile(file, view, cx, attached);
    await Promise.all(pending.splice(0));
  };
  return { ...files, ...links, local, remote, machine, calls, localReads, env, clientHome, remoteHome,
    state, view, click, shared, commands, warnings, readUsage };
}

function put(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

for (const runtime of ["node", "python3"]) {
  const skip = runtime !== "node" && noPython;
  test(runtime + " lists the remote directory and batches eight candidate checks into one call", { skip }, async t => {
    const f = fixture(t, runtime);
    const name = "資料 '甲' & $x/說明 💡.md";
    const path = put(f.remote + "/" + name, "remote");
    put(f.remote + "/.hidden/ignore", "hidden");
    put(f.local + "/" + name, "client");
    put(f.local + "/only-client.md", "client");
    assert.deepEqual(await f.remoteFiles(f.machine, f.remote), [name]);
    const paths = [path, dirname(path), f.remote + "/only-client.md"];
    assert.deepEqual(await Promise.all(paths.map(f.remoteProbe(f.machine))), [true, false, false]);
    assert.deepEqual(f.calls, [[f.remote], paths]);
    const names = Array.from({ length: 10 }, (_, i) => put(f.remote + "/" + i + "/review.md", "remote"));
    const r = { fileContext: { paths: names } }, index = new Map();
    const items = ["a", "b"].map(key => ({ key, r, kind: "md", md: "review.md" }));
    const render = () => withFileRows(items, index, 2, { platform, home: f.remote });
    for (const expected of [names.slice(0, 8), names.slice(8)]) {
      const rows = render();
      assert.equal(rows.length, 2, "do not offer a partial result");
      const count = f.calls.length;
      await checkFileBatch(rows.map(row => row.links), f.fileProbe(f.machine));
      assert.deepEqual(f.calls.slice(count), [expected]);
    }
    assert.equal(render()[1].file.choices.length, 10);
    assert.deepEqual(f.localReads, []);
    assert.equal(await f.fileProbe()(f.remote + "/only-client.md"), true);
    assert.equal(await f.fileProbe()(names[0]), false);
  });

  test(runtime + " shares a remote probe across inline mentions and the footer, then rechecks just the chosen location", { skip }, async t => {
    const f = fixture(t, runtime);
    const paths = ["01", "02"].map(dir => put(f.remote + "/" + dir + "/review.md", "remote"));
    put(f.local + "/01/review.md", "client");
    const row = { key: "reply", kind: "md", md: "`review.md:7-11` → [details](review.md#L7-L11)", r: { fileContext: { paths } } };
    const render = () => withFileRows([row], f.view.fileIndex, 1, { platform, home: f.remote });
    const [initial] = render();
    assert.equal(initial.inlineFiles, undefined);
    await checkFileBatch([initial.links], f.fileProbe(f.machine));
    const [text, footer] = render();
    const [file] = text.inlineFiles.targets.values();
    assert.equal(text.inlineFiles.markdown.match(/acref:/g).length, 2);
    assert.equal(file, footer.file);
    assert.equal(file.path, null);
    assert.deepEqual(f.calls, [paths]);
    await f.click(file.choices[1]);
    assert.deepEqual(f.calls, [paths, [paths[1]]]);
    const { at, ...target } = f.shared[0][1];
    assert.deepEqual(target, { path: paths[1], line: 7, endLine: 11, on: f.machine, from: "box/t1" });
    assert.deepEqual(f.localReads, []);
  });

  test(runtime + " sends the chosen machine, source and range to Files, ignoring stale or missing targets", { skip }, async t => {
    const f = fixture(t, runtime);
    const path = put(f.remote + "/查閱 & '文件' $1.md", "remote");
    const file = { path, line: 7, endLine: 11 };
    await f.click(file);
    const [key, { at, ...data }] = f.shared[0];
    assert.equal(key, "threads.file");
    assert.ok(Number.isFinite(at));
    assert.deepEqual(data, { ...file, on: f.machine, from: "box/t1" });
    assert.deepEqual(f.commands, [["layout.select", { stack: "panel-body", child: "files" }], ["layout.show", { id: "panel" }]]);
    const missing = { path: f.remote + "/missing.md" };
    put(f.local + "/missing.md", "client");
    f.view.fileIndex.set("message", { files: [{ choices: [file, missing] }] });
    await f.click(missing);
    assert.equal(f.view.fileIndex.has("message"), false);
    assert.equal(f.warnings.length, 1);
    f.state.afterExec = () => { f.view.sess = { ...f.view.sess }; };
    await f.click(file);
    f.view.sess.machine = "somewhere-else";
    await f.click(file);
    assert.deepEqual(f.calls, [[path], [missing.path], [path]]);
    assert.equal(f.shared.length, 1);
    assert.deepEqual(f.localReads, []);
  });

  test(runtime + " standalone previews only the remote text or image, never a local namesake", { skip }, async t => {
    const f = fixture(t, runtime);
    f.state.panel = false;
    const path = put(f.remote + "/review.md", "header\r\nremote line\r\n遠端\r\nend");
    put(f.local + "/review.md", "local line");
    await f.click({ path, line: 2, endLine: 3 });
    assert.equal(f.view.preview.file, true);
    assert.ok(f.view.preview.label.includes(f.machine));
    assert.equal(f.view.preview.text, "  1  header\n> 2  remote line\n> 3  遠端\n  4  end");
    f.view.preview = null;
    await f.click({ path: put(f.remote + "/binary.bin", "data\0bytes") });
    assert.equal(f.view.preview, null);
    assert.match(f.view.note, /box/);
    const picture = put(f.remote + "/screen.png", "not opened on desktop");
    await f.click({ path: picture });
    assert.equal(f.state.picture, picture);
    assert.deepEqual([f.shared, f.commands, f.localReads], [[], [], []]);
  });

  test(runtime + " reconstructs a multi-part image and rejects a change between reads", { skip }, async t => {
    const f = fixture(t, runtime);
    const chunk = 3 * 1024 * 1024, bytes = Buffer.alloc(chunk + 17);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    bytes.write("GIF89a", "ascii");
    bytes.writeUInt16LE(211, 6);
    bytes.writeUInt16LE(73, 8);
    const file = put(f.remote + "/圖像 & '一' 💡.gif", bytes);
    put(f.local + "/圖像 & '一' 💡.gif", "not a picture");
    const data = await f.remotePicture(f.machine, file);
    assert.ok(data instanceof Uint8Array && Buffer.from(data).equals(bytes));
    assert.deepEqual(imageSize(data), { w: 211, h: 73 });
    assert.deepEqual(f.calls, [[file, "0", String(chunk)], [file, String(chunk), String(chunk)]]);
    f.state.afterExec = (_, args) => { if (args[1] === "0") appendFileSync(file, "changed"); };
    assert.equal(await f.remotePicture(f.machine, file), null);
    f.state.afterExec = null;
    assert.equal(await f.remotePicture(f.machine, put(f.remote + "/empty.png", "")), null);
    assert.equal(await f.remotePicture(f.machine, f.remote), null);
    assert.deepEqual(f.localReads, []);
  });

  test(runtime + " uses only the requested host's newest valid usage snapshot", { skip }, async t => {
    const f = fixture(t, runtime);
    const id = "session_1";
    const save = (home, name, at, pct, session = id) => put(home + "/data/" + name + "/usage/" + id + ".json",
      JSON.stringify({ session_id: session, at, rate_limits: { five_hour: { used_percentage: pct } } }));
    save(f.clientHome, "timeline-terminal-chat", 100, 99);
    for (const bad of ["relay", "RELay", "../other", " "]) {
      assert.deepEqual(await f.readUsage(bad, true, f.machine), { on: true, saved: null });
    }
    assert.deepEqual(await f.readUsage(id, false, f.machine), { on: false, saved: null });
    assert.equal(f.calls.length, 0);
    assert.deepEqual(await f.readUsage(id, true, f.machine), { on: true, saved: null });
    save(f.remoteHome, "timeline-terminal-chat", 20, 23);
    save(f.remoteHome, "terminal-chat", 30, 39);
    save(f.remoteHome, "threads-chat", 40, 14, "wrong-session");
    put(f.remoteHome + "/data/agent-chat/usage/" + id + ".json", "not-json");
    const { saved } = await f.readUsage(id, true, f.machine);
    assert.equal(saved.session, id);
    assert.equal(saved.at, 30);
    assert.equal(saved.five.pct, 39);
    delete f.env.HERDR_APP_HOME;
    save(f.remote + "/.config/herdr-app", "timeline-terminal-chat", 5, 62);
    assert.equal((await f.readUsage(id, true, f.machine)).saved.five.pct, 62);
    assert.deepEqual(f.localReads, []);
    assert.equal((await f.readUsage(id, null, f.machine)).saved.five.pct, 62);
    assert.deepEqual(f.localReads, []);
    assert.equal((await f.readUsage(id, true)).saved.five.pct, 99);
    assert.equal(f.calls.length, 4);
  });
}

test("Remote pictures are private to one view, retry on failure and expire with the view", async () => {
  const saved = new Set(), path = "/host/screenshot.png";
  let pending, block = false, failed = true;
  const Console = load("main.js", {
    View: class {}, appHome: () => "/client", localImage: () => true,
    remotePicture: async () => failed ? null : new Uint8Array(1),
    imageSize: () => ({ w: 200, h: 100 }), mkdir: async () => {},
    writeFile: async file => {
      if (block) await new Promise(resolve => { pending = resolve; });
      saved.add(file);
    },
    unlink: async file => { saved.delete(file); },
  }, "TimelineTerminalChat");
  const view = () => Object.assign(new Console(), {
    machine: "home", sess: { platform: "linux" }, pictureCache: new Map(),
  });
  const a = view(), b = view(), pic = a.remotePic(path);
  await pic.ready;
  assert.equal(pic.rel, null);
  assert.equal(a.remotePic(path), pic);
  failed = false;
  pic.retry = Date.now() - 1;
  await Promise.all([a.remotePic(path).ready, b.remotePic(path).ready]);
  assert.equal(saved.size, 2);
  await a.releasePictures();
  assert.equal(saved.size, 1);
  assert.ok(saved.has(b.remotePic(path).file));
  block = true;
  const late = a.remotePic(path);
  await new Promise(resolve => setImmediate(resolve));
  await a.releasePictures();
  pending(); await late.ready;
  assert.equal(late.rel, null);
  await b.close();
  assert.equal(saved.size, 0);
});

test("Background image reads share two slots and cancel the remaining chunks when hidden", async () => {
  let current = true, calls = 0;
  const release = [];
  const { remotePicture } = load("remote-files.js", {
    remoteExec: async () => {
      calls++;
      return new Promise(resolve => release.push(() => resolve({ code: 0, stdout: "4194304 1\\n" + "A".repeat(4194304) })));
    },
  }, "{ remotePicture }");
  const images = Array.from({length: 4}, (_, i) => remotePicture("host", "/image" + i, () => current));
  assert.equal(calls, 2);
  current = false;
  release.forEach(r => r());
  assert.deepEqual(await Promise.all(images), [null, null, null, null]);
  assert.equal(calls, 2);
});

test("A hidden view cancels decoding inside a large SSH image without starting another transfer", async () => {
  let current = true, calls = 0, pauses = 0;
  const bytes = Buffer.alloc(550000, 251);
  const picture = load("remote-files.js", {remoteExec:async () => {
    calls++;
    return {code:0, stdout:bytes.length + " 1\n" + bytes.toString("base64")};
  }}, "remotePicture");
  assert.equal(await picture("box", "/big.png", () => current, async () => { current = false; }), null);
  const data = await picture("box", "/big.png", () => true, async () => { pauses++; });
  assert.ok(pauses > 1 && Buffer.from(data).equals(bytes));
  assert.equal(calls, 2);
});
