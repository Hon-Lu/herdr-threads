import assert from "node:assert/strict";
import { test } from "node:test";
import { codePreview, codeRows } from "../threads/mods/timeline-terminal-chat/text.js";

test("Wrapping uses the full original code, including long coloured strings and CJK", () => {
  for (const line of ["const a = '" + "word_".repeat(200) + "END_A';", "一句話".repeat(60) + "END_B", "😀".repeat(200), ""]) {
    const rows = codeRows(line, "js", 42);
    assert.equal(rows.flat().map((r) => r.text).join(""), line);
    assert.ok(rows.every((row) => Array.from(row.map((r) => r.text).join("")).length <= 42));
    assert.ok(rows.every((row) => !row.some((r) => /[\uD800-\uDFFF]/u.test(r.text))));
  }
});

test("Only very large previews clip and continuation rows retain their indent", () => {
  const normal = codePreview("const abcdef = 3;\nfoo()", "js", 12);
  assert.deepEqual(normal.rows.map((x) => x.indent), [false, true, false]);
  assert.equal(normal.clipped, false);
  for (const line of ["🙂".repeat(50000), "1,".repeat(9000), "lines\n".repeat(81)]) {
    const preview = codePreview(line, "js", 80);
    assert.ok(preview.clipped);
    assert.ok(preview.rows.length <= 320);
    assert.ok(preview.rows.flatMap((r) => r.runs).length <= 4096);
  }
});

test("A narrow syntax preview wraps before a number without changing the copied source", () => {
  const line = "const values = [" + "123, ".repeat(23) + "];";
  const rows = codeRows(line, "js", 47);
  const numbers = rows.flat().filter(run => run.kind === "number");
  assert.equal(numbers.length, 23);
  assert.ok(numbers.every(run => run.text === "123"));
  assert.equal(rows.flat().map(run => run.text).join(""), line);
});
