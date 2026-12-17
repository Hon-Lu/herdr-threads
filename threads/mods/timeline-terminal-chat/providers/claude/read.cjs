// Chat mode's log reader (reader.js): one byte range of a session log, whole lines only, with
// pasted pictures' data emptied out. Prints "<size> <from> <to>\n" and then the lines.
// node read.cjs <file> <tail|after|before> <a> <b> <most>
"use strict";
const fs = require("fs");

const [path, mode, a, b, most] = process.argv.slice(2);
const A = Number(a), B = Number(b), X = Number(most);
const fd = fs.openSync(path, "r");
const size = fs.fstatSync(fd).size;
let from, to;
if (mode === "tail") { to = size; from = Math.max(0, size - X); }
else if (mode === "after") { from = Math.min(A, size); to = Math.min(size, A + X); }
else { to = Math.min(B, size); from = Math.max(0, to - X); }
const buf = Buffer.alloc(Math.max(0, to - from));
if (fs.readSync(fd, buf, 0, buf.length, from) !== buf.length) throw Error("Short read");
fs.closeSync(fd);
// A tail read can land inside a write. Leave the cursor before the partial record.
const s = from && mode !== "after" ? buf.indexOf(10) + 1 || buf.length : 0;
let e = buf.lastIndexOf(10) + 1;
if (mode === "tail" && e < buf.length && s < buf.length) {
  try { JSON.parse(buf.toString("utf8", e)); e = buf.length; } catch {}
}
e = Math.max(s, e);
const text = buf.toString("utf8", s, e).replace(/"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"/g, '"data":""');
if (Buffer.byteLength(text) > 6 * 1048576) throw Error("Oversized record");
process.stdout.write(`${size} ${from + s} ${from + e}\n${text}`);
