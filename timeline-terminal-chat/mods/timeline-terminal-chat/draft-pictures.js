// A history path is not a request to upload. Only a single newly inserted
// Finder path can offer an attachment, and only its inserted range is replaced.
import { imageSize } from "./pics.js";

export function pastedPath(before, content, selection, platform = "macos") {
  const now = content.text, added = now.length - before.length;
  const { start, end } = selection, from = end - added;
  if (added < 6 || start !== end || from < 0 || now.slice(0, from) + now.slice(end) !== before) return null;
  if (content.tokens?.some(t => t.range.start < end && t.range.end > from)) return null;
  const chunk = now.slice(from, end), raw = chunk.trim();
  let path = raw.replace(/^(['"])(.*)\1$/, "$2");
  if (path.startsWith("file://")) {
    if (!/^file:\/\/(?:localhost)?\/(?!\/)/.test(path)) return null;
    try { path = decodeURIComponent(path.replace(/^file:\/\/(?:localhost)?/, "")); } catch { return null; }
    if (platform === "windows") path = path.replace(/^\/(?=[a-z]:\/)/i, "");
  } else if (platform !== "windows") path = path.replace(/\\ /g, " ");
  if (platform === "windows" ? !/^[a-z]:[\\/]/i.test(path) : !/^\/[^/\s]+\//.test(path)) return null;
  if (/[\x00-\x1f\x7f]/.test(path) || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(path)) return null;
  const at = from + chunk.indexOf(raw);
  return { path, text: now, range: { start: at, end: at + raw.length }, caret: end };
}

// Draft thumbnails and the large preview use the same bytes. Always allocate
// a unique app-relative filename so GPUI cannot reuse an earlier attachment.
let serial = 0;
export class DraftPictures {
  constructor(dir, io, refresh) {
    this.dir = dir;
    this.io = io;
    this.refresh = refresh;
    this.entries = new Map();
  }

  keep(paths) {
    const pending = [];
    for (const [path, entry] of this.entries) {
      if (paths.includes(path)) continue;
      this.entries.delete(path);
      if (entry.file) pending.push(this.io.unlink(entry.file).catch(() => null));
    }
    return Promise.all(pending);
  }

  get(path, upload) {
    if (this.entries.has(path)) return this.entries.get(path);
    const entry = {};
    this.entries.set(path, entry);
    entry.ready = this.load(path, entry, upload).catch(() => null).finally(() => {
      if (this.entries.get(path) !== entry) return;
      if (!entry.rel) entry.failed = true;
      this.refresh();
    });
    return entry;
  }

  async load(path, entry, upload) {
    const ext = /\.(png|jpe?g|gif|webp|bmp)$/i.exec(path)?.[0];
    if (!ext) return;
    const bytes = await this.io.read(path, upload);
    const size = imageSize(bytes);
    if (!size || size.w * size.h > 64000000 || this.entries.get(path) !== entry) return;
    await this.io.mkdir(this.dir + "/drafts", { recursive: true });
    if (this.entries.get(path) !== entry) return;
    const name = `drafts/${Date.now()}-${++serial}-${Math.random().toString(36).slice(2)}${ext}`;
    const file = this.dir + "/" + name;
    try {
      await this.io.writeFile(file, bytes);
      if (this.entries.get(path) !== entry) return;
      entry.file = file;
      entry.rel = "data/timeline-terminal-chat/" + name;
      entry.size = size;
    } finally {
      if (!entry.file) await this.io.unlink(file).catch(() => null);
    }
  }
}

export function clipboardCommand(platform, dir, file) {
  if (platform === "windows") return ["powershell", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", dir + "/paste-image.ps1", file]];
  if (platform !== "macos") return null;
  const lines = ["on run argv", "set pngData to the clipboard as «class PNGf»",
    "set f to open for access (POSIX file (item 1 of argv)) with write permission", "try", "set eof f to 0",
    "write pngData to f", "on error msg", "close access f", "error msg", "end try", "close access f", 'return "ok"', "end run"];
  return ["osascript", [...lines.flatMap(line => ["-e", line]), file]];
}
