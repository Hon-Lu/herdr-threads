// A draft can reattach a different file under the same name. Keep these previews
// out of the transcript cache, with a unique GPUI image path for each attachment.
import { imageSize } from "./pics.js";

let serial = 0;
export class DraftPictures {
  constructor(dir, io, refresh) {
    this.dir = dir;
    this.io = io;
    this.refresh = refresh;
    this.entries = new Map();
  }

  keep(paths) {
    for (const [path, entry] of this.entries) {
      if (paths.includes(path)) continue;
      this.entries.delete(path);
      if (entry.temp) this.io.unlink(entry.temp).catch(() => null);
    }
  }

  get(path) {
    if (this.hidden) return {};
    if (!this.entries.has(path)) {
      const entry = {};
      this.entries.set(path, entry);
      this.load(path, entry).catch(() => null);
    }
    return this.entries.get(path);
  }

  async load(path, entry) {
    const bytes = await this.io.readFile(path);
    const size = imageSize(bytes);
    if (!size || this.entries.get(path) !== entry) return;
    const p = path.replace(/\\/g, "/");
    let name;
    if (p.startsWith(this.dir + "/") && !p.includes("/../")) {
      // A pasted picture already lives under appHome. Never unlink the original.
      name = p.slice(this.dir.length + 1);
    } else {
      const ext = /\.(png|jpe?g|gif|webp|bmp)$/i.exec(p)?.[0];
      if (!ext) return;
      await this.io.mkdir(this.dir + "/drafts", { recursive: true });
      if (this.entries.get(path) !== entry) return;
      name = `drafts/${Date.now()}-${++serial}-${Math.random().toString(36).slice(2)}${ext}`;
      const temp = this.dir + "/" + name;
      try {
        await this.io.writeFile(temp, bytes);
        if (this.entries.get(path) !== entry) return;
        entry.temp = temp;
      } finally {
        // Removing an attachment can race both the read and the write.
        if (!entry.temp) await this.io.unlink(temp).catch(() => null);
      }
    }
    entry.rel = "data/terminal-chat/" + name;
    entry.size = size;
    this.refresh();
  }
}
