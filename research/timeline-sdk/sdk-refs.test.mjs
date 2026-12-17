import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { projection } from "../../threads/mods/timeline-terminal-chat/providers/sdk.js";
import { verified } from "../../threads/mods/timeline-terminal-chat/providers/sdk-probe.mjs";
import { ledger } from "../../threads/mods/timeline-terminal-chat/ledger.js";
import { checkFileBatch, withFileRows } from "../../threads/mods/timeline-terminal-chat/file-links.js";
import { sdkAttachments, sdkFileContext, sdkFileProbe } from "../../threads/mods/timeline-terminal-chat/sdk-refs.js";

const cwd = "C:/Project One", home = "D:/App Profile";
const tool = (file_path, name = "Write", status = "ok") =>
  ({ id: file_path, name, input: { file_path }, at: 1, status, output: "", offset: 0 });
const turn = (answer, tools = [], role = "user") => ({ role, answer, tools, at: 1, text: "Question", status: "done" });
function fixture(turns, changes = {}) {
  const sdkData = { session: "session", develop: true, cwd,
    turns: turns.map((t, i) => ({ ...t, uuid: "turn-" + i })), ...changes };
  const { rows } = projection(sdkData);
  const localFiles = sdkFileContext(sdkData, rows);
  const steps = ledger(rows), index = new Map();
  const view = { sdkData, localFiles };
  const render = () => withFileRows(steps, index, steps.length, localFiles);
  const calls = [];
  async function exec(command, [file, root, ...paths]) {
    assert.equal(command, "node");
    assert.equal(file, home + "/mods/timeline-terminal-chat/providers/sdk-probe.mjs");
    assert.equal(root, cwd);
    calls.push(paths);
    return { code: 0, stdout: JSON.stringify(paths.map(() => true)) };
  }
  async function links() {
    await checkFileBatch(render().flatMap(item => item.links ?? []), sdkFileProbe(view, exec, home));
    return render().filter(r => r.kind === "file").map(r => r.file);
  }
  return { view, render, calls, exec, links };
}

test("only successful same-turn operations create a verified file row and inline target", async () => {
  const { links, render, calls } = fixture([
    turn("See `one.js:42`, `two.md` and `other.md`.", [
      tool("src/one.js", "Edit"), tool(cwd + "\\docs\\two.md", "Read"), tool("other.md", "Write", "denied")]),
    turn("See one.js and `C:/Project One/docs/two.md` again."),
  ]);
  assert.equal(render().some(r => r.kind === "file"), false);
  const files = await links();
  assert.deepEqual(files.map(f => f.path), [cwd + "/src/one.js", cwd + "/docs/two.md"]);
  assert.equal(files[0].line, 42);
  assert.deepEqual(calls, [files.map(f => f.path)]);
  const [linked, plain] = render().filter(r => r.kind === "md");
  assert.deepEqual([...linked.inlineFiles.targets.values()], files);
  assert.equal(plain.inlineFiles, undefined);
});

test("ambiguous restored files stay a choice even when one is at project root", async () => {
  const { links, calls } = fixture([{ ...turn("Open `log.md`.", [tool("log.md"), tool("docs/log.md")]), restored: true }]);
  const [file] = await links();
  assert.equal(file.path, null);
  assert.deepEqual(file.choices.map(f => f.path), [cwd + "/log.md", cwd + "/docs/log.md"]);
  assert.equal(calls.length, 1);
});

test("peer replies, background tasks and assistant guesses never trigger disk lookups", async () => {
  const { links, calls } = fixture([
    turn("", [tool("a.md")]),
    turn("a.md b.md", [tool("b.md")], "task"),
    turn("a.md c.md", [tool("c.md")], "peer"),
    turn("`C:/Project One/other.md` [fake](./a.md) a.md c.md", [tool("a.md", "Bash"), tool("c.md", "Edit", "error")]),
  ]);
  assert.deepEqual(await links(), []);
  assert.equal(calls.length, 0);
});

test("reject outside, hidden, protected and malformed paths and stale or remote sessions", async () => {
  const paths = ["../escape.md", cwd + "/a/../escape.md", cwd + "-other/file.md", "D:/outside.md", "//host/docs/file.md",
    ".git/config", "src/.env", "build/.data/state.json", "src/private-key.txt", "token.txt", "a.pem",
    "credential.json", "id_rsa", "a.txt:stream", "a\nb.md", "test\u202Etxt", "nul.md", "dir/#.md."];
  const { view, exec, calls } = fixture([turn("Open `escape.md`.", paths.map(p => tool(p)))]);
  assert.deepEqual([...view.localFiles.paths], []);
  for (const file of paths) {
    assert.equal(await sdkAttachments(view, [file], exec, home), null, file);
  }
  assert.equal(calls.length, 0);
  for (const changes of [{ develop: false }, { remoteText: true }, { remoteMachine: "home" }, { cwd: "relative" }]) {
    assert.equal(fixture([], changes).view.localFiles, null);
  }
  const active = fixture([turn("a.md", [tool("a.md")])]);
  const check = () => sdkFileProbe(active.view, active.exec, home)(cwd + "/a.md");
  assert.equal(await check(), true);
  active.view.readError = "worker paused";
  assert.equal(await check(), false);
  active.view.readError = null;
  active.view.sdkData.session = "new";
  assert.equal(await check(), false);
  assert.equal(active.calls.length, 1);
});

test("fresh metadata on click, also after a file disappears or session changes", async () => {
  const { view, links } = fixture([turn("a.md", [tool("a.md")])]);
  const [file] = await links();
  for (const response of [{ code: 1 }, { code: 0, stdout: "[false]" }, { code: 0, stdout: "[1]" }, { code: 0, stdout: "bad" }]) {
    assert.equal(await sdkFileProbe(view, async () => response, home)(file.path), false);
  }
  const delayed = async () => {
    view.sdkData.cwd = "C:/Changed";
    return { code: 0, stdout: "[true]" };
  };
  assert.equal(await sdkFileProbe(view, delayed, home)(file.path), false);
});

test("explicit project file picks are relative mentions, mixed pictures keep the image path", async () => {
  const { view, exec, calls } = fixture([]);
  const picture = "C:/My pictures/snapshot.PNG";
  const doc = cwd + "/notes/計畫 & notes.md";
  const prepare = paths => sdkAttachments(view, paths, exec, home);
  assert.deepEqual(await prepare([picture, doc]), [picture, "notes/計畫 & notes.md"]);
  assert.deepEqual(calls, [[doc]]);
  for (const files of [[picture, doc, cwd + "/.env"], ["relative.md"], [cwd + "/[Image 1].md"], [cwd + "/a.gif"], Array(9).fill(doc)]) {
    assert.equal(await prepare(files), null);
  }
  assert.equal(calls.length, 1);
  const lower = fixture([], { cwd: "c:/Project One" });
  assert.deepEqual(await sdkAttachments(lower.view, ["c:/Project One/readme.md"], lower.exec, home), ["readme.md"]);
  assert.equal(await sdkAttachments(view, [doc], async () => ({ code: 0, stdout: "[]" }), home), null);
});

test("real metadata check rejects hard links, directory junctions and files outside the project", t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sdk-refs-")));
  const base = path.join(dir, "project"), other = path.join(dir, "other"), junction = path.join(base, "shortcut");
  const local = path.join(base, "read me.txt"), outside = path.join(other, "secret.txt"), hard = path.join(base, "hard");
  t.after(() => {
    for (const file of [junction, hard, local, outside]) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const folder of [base, other, dir]) if (fs.existsSync(folder)) fs.rmdirSync(folder);
  });
  fs.mkdirSync(base);
  fs.mkdirSync(other);
  fs.writeFileSync(local, "ok");
  fs.writeFileSync(outside, "outside");
  fs.symlinkSync(other, junction, "junction");
  fs.linkSync(outside, hard);
  assert.equal(verified(base, local), true);
  for (const file of [base, outside, hard, path.join(junction, "secret.txt"), local + ".missing"]) {
    assert.equal(verified(base, file), false, file);
  }
  assert.equal(verified(junction, path.join(junction, "secret.txt")), false);
});
