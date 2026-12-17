// Real byte-range helpers, with an interrupted last record and a large single attachment.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const python = process.platform === "win32" ? "python" : "python3";
const runtimes = ["node"];
if (spawnSync(python, ["-c", "pass"], { windowsHide: true }).status === 0) runtimes.push("python");
if (process.platform === "win32") runtimes.push("powershell");

for (const mod of ["timeline-terminal-chat", "terminal-chat"]) {
  const dir = new URL("../threads/mods/" + mod + "/providers/claude/", import.meta.url);
  const { parseLines } = await import(new URL("parse.js", dir));
  const src = readFileSync(new URL("reader.js", dir), "utf8").replace(/^import .*$/gm, "").replace(/^export /gm, "");
  for (const runtime of runtimes) {
    test(mod + " " + runtime + " keeps the original byte cursor until a pasted image record is whole", async t => {
      const tmp = mkdtempSync(join(tmpdir(), "conversation-read-"));
      t.after(() => rmSync(tmp, { recursive: true, force: true }));
      const path = join(tmp, "fixture.jsonl");
      const host = {
        parseLines, appHome: () => fileURLToPath(new URL("../threads", import.meta.url)),
        nodeBin: async () => runtime === "node" ? process.execPath : null, window: () => ({ platform: "windows" }),
        exec: async (cmd, args) => {
          if (cmd.startsWith("python")) {
            if (runtime !== "python") throw Error("disabled");
            cmd = python;
          }
          const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, maxBuffer: 8 << 20 });
          assert.equal(r.status, 0, r.stderr);
          assert.ok(!r.stdout.includes("Z".repeat(300)));
          return { code: r.status, stdout: r.stdout };
        },
      };
      const Log = new Function(...Object.keys(host), src + "\nreturn Log")(...Object.values(host));
      const line = '{"id":1}\r\n', partial = Buffer.from('{"id":2,"text":"中文"}\r\n');
      const cut = partial.indexOf("文") + 1;
      writeFileSync(path, Buffer.concat([Buffer.from(line), partial.subarray(0, cut)]));
      const log = new Log(path);
      await log.open();
      assert.equal(log.end, Buffer.byteLength(line));
      appendFileSync(path, partial.subarray(cut));
      const big = '{"id":3,"data" : "' + "Z".repeat(5 * 1048576) + '"}\n';
      appendFileSync(path, big + '{"id":4}\n');
      assert.equal(await log.more(), true);
      assert.equal(await log.more(), true);
      assert.deepEqual(log.records, [{ id: 1 }, { id: 2, text: "中文" }, { id: 3, data: "" }, { id: 4 }]);
      assert.equal(log.end, log.size);
      const cold = new Log(path);
      await cold.open(line.length + partial.length);
      assert.deepEqual(cold.records.map(r => r.id), [3, 4]);
      writeFileSync(path, '{"id":5}');
      await cold.open();
      assert.deepEqual(cold.records, [{ id: 5 }]);
    });
  }
}
