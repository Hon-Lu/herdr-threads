import { test } from "node:test";
import assert from "node:assert/strict";
import { DraftPictures } from "../threads/mods/terminal-chat/draft-pictures.js";

const gif = (w, h) => Uint8Array.from([71, 73, 70, 56, 57, 97, w, w >> 8, h, h >> 8, ...Array(24).fill(0)]);
const dir = "/app/data/terminal-chat";
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(overrides = {}) {
  const files = new Map();
  const io = {
    readFile: async (p) => files.get(p), mkdir: async () => {},
    writeFile: async (p, b) => files.set(p, b), unlink: async (p) => files.delete(p),
  };
  const cache = new DraftPictures(dir, Object.assign(io, overrides), () => {});
  return { cache, files, io };
}

test("reattaching an overwritten path reads new bytes and gets a new native image key", async () => {
  const { cache, files } = fixture();
  const path = "/tmp/photo.gif";
  files.set(path, gif(480, 960));
  const first = cache.get(path);
  await tick();
  assert.deepEqual(first.size, { w: 480, h: 960 });
  cache.keep([path]); // remove just one of two identical attachments
  assert.equal(cache.get(path), first);
  cache.keep([]);
  assert.deepEqual([...files.keys()], [path]);
  files.set(path, gif(960, 480));
  const again = cache.get(path);
  await tick();
  assert.notEqual(again.rel, first.rel);
  assert.deepEqual(again.size, { w: 960, h: 480 });
  assert.equal(files.get("/app/" + again.rel), files.get(path));
});

test("removing a draft cannot delete a pasted original or a different view's preview", async () => {
  const { cache, files, io } = fixture();
  const other = new DraftPictures(dir, io, () => {});
  const pasted = dir + "/paste-1.gif", path = "/tmp/dropped.gif";
  files.set(pasted, gif(30, 50));
  files.set(path, gif(12, 16));
  const original = cache.get(pasted);
  cache.get(path);
  const second = other.get(path);
  await tick();
  assert.equal(original.rel, "data/terminal-chat/paste-1.gif");
  cache.keep([]);
  assert(files.has(pasted));
  assert(files.has("/app/" + second.rel));
  other.keep([]);
  assert.equal(files.size, 2);
});

test("a late copy cannot leak or replace a reattached image", async () => {
  let release;
  const wait = new Promise((r) => { release = r; });
  const { cache, files } = fixture({ async writeFile(p, bytes) {
    if (bytes[6] === 10) await wait;
    files.set(p, bytes);
  } });
  const path = "/tmp/photo.gif";
  files.set(path, gif(10, 20));
  const old = cache.get(path);
  await tick();
  cache.keep([]);
  files.set(path, gif(30, 40));
  const current = cache.get(path);
  await tick();
  release();
  await tick();
  assert.equal(old.rel, undefined);
  assert.deepEqual(current.size, { w: 30, h: 40 });
  assert.equal(files.size, 2);
  assert.equal(files.get("/app/" + current.rel), files.get(path));
});

test("failed and hidden previews do not write files or delete originals", async () => {
  const { cache, files } = fixture();
  cache.get("/missing.png");
  files.set("/invalid.png", new Uint8Array(0));
  cache.get("/invalid.png");
  cache.hidden = true;
  assert.equal(cache.get("/hidden.png").rel, undefined);
  await tick();
  cache.keep([]);
  assert.deepEqual([...files.keys()], ["/invalid.png"]);
});
