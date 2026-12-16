// Only operate on a verified machine. Do not interpret a transcript path on the client.
import { remoteExec } from "./remote-exec.js";

const listNode = String.raw`
const fs = require("fs"), path = require("path"), root = process.argv[1], files = [];
for (const d of fs.readdirSync(root, {withFileTypes:true})) {
  if (d.name.startsWith(".")) continue;
  if (d.isDirectory()) {
    try { for (const f of fs.readdirSync(path.join(root,d.name)).slice(0,200)) files.push(d.name + "/" + f); } catch {}
  } else if (d.isFile()) files.push(d.name);
  if (files.length >= 20000) break;
}
console.log(JSON.stringify(files));
`;

const listPython = String.raw`
import json, os, sys
files = []
for d in os.scandir(sys.argv[1]):
    if d.name.startswith("."): continue
    if d.is_dir(follow_symlinks=False):
        try: files.extend(d.name + "/" + f for f in os.listdir(d.path)[:200])
        except OSError: pass
    elif d.is_file(follow_symlinks=False): files.append(d.name)
    if len(files) >= 20000: break
print(json.dumps(files))
`;

export async function remoteFiles(machine, cwd) {
  const r = await remoteExec(machine, listNode, listPython, [cwd]);
  if (r.code !== 0) return [];
  return JSON.parse(r.stdout).filter(p => typeof p === "string" && !/[\r\n\0]/.test(p)).slice(0, 20000);
}

// checkFileBatch asks for up to eight files synchronously. One round trip for the batch.
export function remoteProbe(machine) {
  const paths = [];
  let request;
  return async path => {
    const i = paths.push(path) - 1;
    request ??= Promise.resolve().then(async () => {
      const r = await remoteExec(machine,
        'const fs=require("fs");console.log(JSON.stringify(process.argv.slice(1).map(p=>{try{return fs.statSync(p).isFile()}catch{return false}})))',
        'import os, sys, json; print(json.dumps([os.path.isfile(p) for p in sys.argv[1:]]))', paths);
      return r.code === 0 ? JSON.parse(r.stdout) : [];
    });
    return (await request)[i] === true;
  };
}

// exec has bounded text output. Fetch binary images a chunk at a time, keep
// dimensions from the same bytes, and never treat a remote path as a local one.
const imageNode = String.raw`
const fs=require("fs"), [file, start, count]=process.argv.slice(1), info=fs.statSync(file);
if(!info.isFile())throw Error("Not a file");
const fd=fs.openSync(file,"r"), bytes=Buffer.alloc(+count);
const n=fs.readSync(fd,bytes,0,+count,+start);
fs.closeSync(fd);
process.stdout.write(info.size+" "+info.mtimeMs+"\n"+bytes.subarray(0,n).toString("base64"));
`;
const imagePython = String.raw`
import base64,sys,os
p,start,count=sys.argv[1:]
if not os.path.isfile(p): raise ValueError()
with open(p,'rb') as file:
    info=os.fstat(file.fileno())
    file.seek(int(start))
    print(info.st_size,info.st_mtime_ns)
    print(base64.b64encode(file.read(int(count))).decode('ascii'))
`;

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// Limit background downloads so a page full of screenshots does not flood
// the same SSH connection used for messages and approvals.
const downloads = new Set();
export async function remotePicture(machine, path, current = () => true, pause) {
  while (downloads.size >= 2) await Promise.race(downloads);
  if (!current()) return null;
  const pending = readPicture(machine, path, current, pause);
  const slot = pending.catch(() => null);
  downloads.add(slot);
  try { return await pending; }
  finally { downloads.delete(slot); }
}

async function readPicture(machine, path, current, pause) {
  const chunk = 3 * 1024 * 1024;
  let dest, snapshot, at = 0;
  do {
    const r = await remoteExec(machine, imageNode, imagePython, [path, at, chunk]);
    if (!current() || r.code !== 0) return null;
    const nl = r.stdout.indexOf("\n");
    if (nl < 0) return null;
    const header = r.stdout.slice(0, nl).trim();
    if (snapshot && header !== snapshot) return null;
    snapshot = header;
    const size = Number(header.split(" ")[0]);
    if (!Number.isSafeInteger(size) || size <= 0 || size > 32 * 1024 * 1024) return null;
    const data = r.stdout.slice(nl + 1).trim();
    const n = Math.min(chunk, size - at), end = at + n;
    if (data.length !== 4 * Math.ceil(n / 3)) return null;
    dest ??= new Uint8Array(size);
    let buf = 0, bits = 0;
    for (let i = 0; i < data.length && at < end; i++) {
      // A full SSH chunk is 4 MiB of base64. Yield within the chunk too:
      // long synchronous loops can exhaust the view's render time budget.
      if (pause && i && i % 65536 === 0) {
        await pause();
        if (!current()) return null;
      }
      const digit = alphabet.indexOf(data[i]);
      if (digit < 0) return null;
      buf = (buf << 6) | digit;
      bits += 6;
      if (bits >= 8) { bits -= 8; dest[at++] = buf >> bits; }
    }
    if (at !== end) return null;
  } while (at < dest.length);
  return dest;
}
