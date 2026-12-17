// Resolve on the terminal host. Only local paths may reach the desktop file manager.
import { appHome, exec, layout, notify, run, setShared, window } from "herdr";
import { sdkFileProbe } from "./sdk-refs.js";
import { exists, readdir } from "fs/promises";
import { remoteProbe } from "./remote-files.js";
import { findNode } from "./ui.js";
import { pathKey, resolveFile, standaloneOpen } from "./file-links.js";

// Herdr has no stat. Share one parent listing per batch and never read file contents.
export function fileProbe(machine = null) {
  if (machine != null) return remoteProbe(machine);
  const dirs = new Map();
  return async (path) => {
    if (!await exists(path).catch(() => false)) return false;
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    if (!dirs.has(dir)) {
      dirs.set(dir, readdir(dir, { withFileTypes: true }).then((entries) =>
        new Set(entries.filter((e) => !e.isDirectory()).map((e) => pathKey(dir + e.name)))));
    }
    return (await dirs.get(dir)).has(pathKey(path));
  };
}

export function openChatFile(file, view, cx, attached = () => true) {
  if (!file || file.choices || !attached() || view.preview || Date.now() - (view.previewShutAt ?? 0) < 500) return;
  const warn = (body) => notify({ title: "Could not open file", body, level: "warning" });
  const { addr, sess } = view;
  const on = view.machine ?? null;
  if (addr?.includes("/") && (!on || !addr.startsWith(on + "/") || sess?.machine !== on)) {
    warn("This file is on another machine."); return;
  }
  const { path, line, endLine } = file;
  const platform = on ? sess.platform : window()?.platform;
  // A click may only open the absolute file shown, even if the working folder has changed.
  if (!path || resolveFile(path, "", "") !== path || (platform === "windows") !== /^[a-z]:\//i.test(path)) { warn(path); return; }
  const current = view.currentTarget();
  if (!current()) return;
  cx.spawn(async task => {
    const probe = view.p?.sdk ? sdkFileProbe(view, exec, appHome()) : fileProbe(on);
    const ok = await probe(path).catch(() => false);
    if (!current() || !attached() || view.sess !== sess || view.preview || Date.now() - (view.previewShutAt ?? 0) < 500) return;
    if (!ok) {
      // The file was moved or removed after display. Drop stale rows in this session.
      const matches = f => pathKey(f.path) === pathKey(path);
      for (const [key, hit] of view.fileIndex) {
        if (hit.files.some(f => matches(f) || f.choices?.some(matches))) view.fileIndex.delete(key);
      }
      task.notify();
      warn(path);
      return;
    }
    const panel = findNode(layout(), "panel-body");
    if (findNode(panel, "files")?.content?.mod === "threads-files") {
      setShared("threads.file", { path, line, endLine, on, from: addr, at: Date.now() });
      run("layout.select", { stack: "panel-body", child: "files" });
      run("layout.show", { id: "panel" });
      return;
    }
    if (on) {
      await view.openRemoteFile(file, task);
      return;
    }
    const r = await exec(...standaloneOpen(path, platform)).catch(() => null);
    // Explorer can return non-zero after delegating to another instance.
    if (!r || (r.code && platform !== "windows")) warn(path);
  });
}
