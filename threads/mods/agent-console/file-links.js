// Keep web links inline. A local file gets a separate control under the
// message, with an explicit choice if the same turn touched several matches.
import { plainMd } from "./rich.js";

const slash = (s) => String(s ?? "").replace(/\\/g, "/");
const drive = /^[a-z]:\//i;
const unsafe = (s) => !s || /^\/\//.test(s) || /[:<>"|?*\x00-\x1f\x7f]/.test(s.replace(drive, "")) ||
  /(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$)/i.test(s);

export function resolveFile(path, cwd, home) {
  let p = slash(path);
  if (unsafe(p)) return null;
  const base = slash(cwd);
  // Git Bash prints Windows drive paths as /c/...; preserve actual POSIX paths on Unix.
  if (drive.test(base) && /^\/[a-z]\//i.test(p)) p = p[1].toUpperCase() + ":" + p.slice(2);
  if (p.startsWith("~/")) { if (!home) return null; p = slash(home) + p.slice(1); }
  else if (!drive.test(p) && !p.startsWith("/")) { if (!base) return null; p = base + "/" + p; }
  if (unsafe(p) || (!drive.test(p) && (!p.startsWith("/") || drive.test(base)))) return null;
  const root = drive.test(p) ? p.slice(0, 3) : "/";
  const parts = [];
  for (const part of p.slice(root.length).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.length ? root + parts.join("/") : null;
}

// Never hand an executable or arbitrary URI to the system. Other files are revealed instead.
export function standaloneOpen(path, platform) {
  const doc = /\.(?:md|markdown|html?|txt|pdf|png|jpe?g|gif|webp|bmp|json|log)$/i.test(path);
  if (platform === "windows") {
    const p = path.replace(/\//g, "\\");
    return ["explorer.exe", doc ? [p] : ["/select,", p]];
  }
  if (platform === "macos") return ["open", doc ? [path] : ["-R", path]];
  return ["xdg-open", [doc ? path : path.slice(0, path.lastIndexOf("/")) || "/"]];
}

function target(raw, md) {
  let p = raw;
  if (md) p = p.replace(/\s+["'][^"']*["']$/, "").replace(/^<(.*)>$/, "$1").replace(/\\([()])/g, "$1");
  if (md) p = p.replace(/#(?!L\d).*$/, "");
  const uri = /^file:/i.test(p);
  if (uri && !/^file:\/\/(?:localhost)?\/(?!\/)/i.test(p)) return null;
  if (uri) p = p.replace(/^file:\/\/(?:localhost)?/i, "");
  if (md || uri) {
    try { p = decodeURIComponent(p); } catch { return null; }
  }
  p = slash(p).replace(/^\/([A-Za-z]:\/)/, "$1");
  // Bare web addresses in prose or a Markdown destination aren't project-relative files.
  if (/^(?:www\.|[\w.-]+\.(?:com|net|org|edu|gov|dev|io|ai|co|tw)(?:\/|$))/i.test(p)) return null;
  const ref = /(?::|#L)([1-9]\d{0,6})(?:(:|-L?)([1-9]\d{0,6}))?$/.exec(p);
  if (ref) p = p.slice(0, ref.index);
  if (!md && /^\.+[a-z0-9]+$/i.test(p)) return null;
  if (!md && /^v?\d+(?:\.\d+)+(?:\b|[-.])/i.test(p) && !p.includes("/")) return null;
  if (!md && /^(?:node|vue|next|nuxt|react|angular|express|three|d3)\.js$/i.test(p)) return null;
  if (unsafe(p) || p.length > 2048 || !/\.[a-z][a-z0-9]{0,14}$/i.test(p)) return null;
  if (!md && !p.includes("/") && !/\.(?:md|markdown|html?|txt|pdf|png|jpe?g|svg|webp|js|jsx|ts|tsx|mjs|cjs|css|json|ya?ml|toml|xml|py|rs|sh|ps1|log|go|java|c|cpp|cs|rb|php|sql)$/i.test(p)) return null;
  const line = ref ? Number(ref[1]) : null;
  return { path: p, line, endLine: ref && ref[2] !== ":" && +ref[3] >= line ? +ref[3] : null };
}

// Consume existing links, URLs and inline code as a whole before looking for bare paths.
// Quoted paths, code spans and Markdown destinations allow spaces and parentheses.
const TOKENS = new RegExp([
  /(!?\[([^[\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\))/.source, // anchor, label, destination
  /!?\[[^[\]\n]*\]\[[^[\]\n]*\]|(?:https?:\/\/|www\.|file:\/\/)[^\s<>`，。；、]+|<[^>\n]+>/.source,
  String.raw`(\x60+)([^\x60\n]*)\4|(["'])([^"'\n]+)\6`, // code span or quoted name
  // A drive prefix lets us recognize an unquoted path with spaces up to the file extension.
  /(?<![\p{L}\p{N}_./\\:-])(?:@?[a-z]:[\\/][^:"'`<>|?*\n,;，；。！？、]{1,512}?\.[a-z][a-z0-9]{0,14}(?![\w/\\-]|\.[\p{L}\p{N}_-])|[\p{L}\p{N}_./\\+@%~=-]+)(?:(?::|#L)\d+(?:(?::|-L?)\d+)?)?/.source,
].join("|"), "giu");

const DEF = /^ {0,3}\[([^\]]+)\]:\s+(.+)$/;
const REF = /^\[([^\]]+)\]\[([^\]]*)\]$/;
const refName = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");
export const pathKey = (path) => drive.test(path) ? path.toLowerCase() : path;
const mentionKey = (path) => pathKey(path.replace(/^\.\//, ""));

function scan(text, user, missing = null) {
  const files = [], seen = new Set(), defs = new Map();
  const lines = text.split(/\r\n?|\n/);
  const remember = (f) => {
    const key = JSON.stringify([mentionKey(f.path), f.line, f.endLine]);
    if (!seen.has(key)) { seen.add(key); files.push(f); }
  };
  // Exclude fenced examples both from discovery and from reference definitions.
  let fence = null;
  const skip = new Set();
  lines.forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence || mark) {
      if (!fence) fence = mark;
      else if (mark?.[0] === fence[0] && mark.length >= fence.length) fence = null;
      skip.add(i);
      return;
    }
    const def = DEF.exec(line);
    if (def) {
      const local = target(def[2].trim(), true);
      if (local) { defs.set(refName(def[1]), local); lines[i] = ""; }
      skip.add(i);
    }
  });
  const prose = lines.map((line, i) => {
    if (skip.has(i) || (!line.includes(".") && !defs.size)) return line;
    let at = 0, out = "";
    // QuickJS recompiles a complex Unicode pattern when matchAll clones it for each line.
    TOKENS.lastIndex = 0;
    let m;
    while ((m = TOKENS.exec(line))) {
      const [full, anchor, label, href, code, body, quote, quoted] = m;
      if (full.startsWith("!") || /^(?:https?:\/\/|www\.|<)/i.test(full)) continue;
      const ref = !anchor && full.startsWith("[") && REF.exec(full);
      const raw = href ?? body ?? quoted ?? full.replace(/\.+$/, "").replace(/^@/, "");
      if (!ref && !raw.includes(".")) continue;
      if (code && /\s/.test(raw) && !/^(?:[a-z]:[\\/]|[~.]?[\\/])/i.test(raw)) continue;
      if (!anchor && !ref && !code && !quote && !/[\\/]/.test(raw) &&
          (raw.includes("=") || /^\s*(?:\(|=)/.test(line.slice(m.index + full.length)))) continue;
      const f = ref ? defs.get(refName(ref[2] || ref[1])) : target(raw, !!anchor);
      if (!f) continue;
      remember(f);
      // Keep bare paths and code as written. Local links are handled by the list.
      if (anchor || ref) {
        const name = (ref ? ref[1] : label) || f.path;
        const location = f.path + (f.line ? `:${f.line}` : "") + (f.endLine ? `-${f.endLine}` : "");
        out += line.slice(at, m.index) + name;
        if (missing?.has(mentionKey(f.path)) && name !== location) out += ` (${plainMd(location)})`;
        at = m.index + full.length;
      }
    }
    return out + line.slice(at);
  });
  const markdown = user ? plainMd(text) : prose.join("\n");
  return { markdown: !user && defs.size ? markdown.trimEnd() : markdown, files };
}

export const fileLinks = (text) => scan(text, false);
export const userFileLinks = (text) => scan(text, true);

const absolute = (path) => drive.test(path) || path.startsWith("/") || path.startsWith("~/");

// Only absolute tool paths are evidence. Compare whole trailing components, including
// any directories the author gave. Never break a tie by trying the current folder.
function candidates(files, context, local) {
  if (!files.length) return [];
  if (!local) return files.map((ref) => ({ ref, paths: [] }));
  const windows = local.platform === "windows";
  const here = slash(context?.root);
  const normalize = (p) => {
    const path = resolveFile(p, here || local.home, local.home);
    return path && windows === drive.test(path) ? path : null;
  };
  const paths = new Map();
  for (const raw of context?.paths ?? []) {
    const p = slash(raw);
    const path = absolute(p) && normalize(p);
    if (path && !paths.has(pathKey(path))) paths.set(pathKey(path), path);
  }
  // A provider leaves root unset for bots, delegated turns or untrusted locations.
  const root = absolute(here) && pathKey(here.replace(/\/+$/, "") + "/");
  const inProject = root && [...paths.keys()].every((p) => p.startsWith(root));
  const resolve = (p) => {
    if (absolute(p)) return [normalize(p)].filter(Boolean);
    const parts = p.split("/").filter((x) => x && x !== ".");
    if (!parts.includes("..")) {
      const tail = parts.join("/");
      const suffix = "/" + (windows ? tail.toLowerCase() : tail);
      const matches = [];
      for (const [key, path] of paths) if (key.endsWith(suffix)) matches.push(path);
      if (matches.length) return matches;
    }
    // In a cross-project turn even an existing file in the starting folder can be unrelated.
    return inProject ? [normalize(p)].filter(Boolean) : [];
  };
  return files.map((ref) => ({ ref, paths: resolve(ref.path) }));
}

function fileFolder(path, mention, root) {
  const folders = path.split("/").slice(0, -1);
  const prefix = slash(root).replace(/\/+$/, "");
  if (prefix && pathKey(path).startsWith(pathKey(prefix + "/"))) {
    return folders.slice(prefix.split("/").length - 1).join(" / ");
  }
  const depth = absolute(mention) ? 3 : Math.max(2, mention.replace(/^\.\//, "").split("/").length);
  return folders.slice(-depth).filter(Boolean).join(" / ") || "/";
}

// A folder name alone may repeat across projects. Add ancestors until each
// label identifies a different folder, even across identical drive layouts.
function locations(paths, ref, root) {
  if (paths.length < 2) return paths.map(path => ({ ...ref, path, folder: fileFolder(path, ref.path, root) }));
  const dirs = paths.map(path => path.split("/").slice(0, -1));
  let depth = ref.path.split("/").filter(part => part && part !== ".").length;
  const longest = dirs.reduce((n, dir) => Math.max(n, dir.length), depth);
  while (depth < longest) {
    const labels = dirs.map((dir, i) => {
      const tail = dir.slice(-depth).join("/");
      return drive.test(paths[i]) ? tail.toLowerCase() : tail;
    });
    if (new Set(labels).size === dirs.length) break;
    depth++;
  }
  return paths.map((path, i) => {
    const parts = dirs[i].slice(-depth);
    const folder = parts[0] === "" ? "/" + parts.slice(1).join(" / ") : parts.join(" / ");
    return { ...ref, path, folder };
  });
}

function finish(hit) {
  const seen = new Set(), missing = new Set();
  hit.files = [];
  for (const { ref, paths } of hit.targets) {
    const valid = paths.filter(path => hit.checked.get(pathKey(path)));
    if (!valid.length) { missing.add(mentionKey(ref.path)); continue; }
    const key = JSON.stringify([valid.map(pathKey), ref.line, ref.endLine]);
    if (seen.has(key)) continue;
    seen.add(key);
    // A surviving file should still identify its project if its twin was removed.
    const choices = locations(paths, ref, hit.context?.root).filter(f => hit.checked.get(pathKey(f.path)));
    // Never put a default absolute path on the picker itself.
    hit.files.push(choices.length === 1 ? choices[0] : { ...ref, path: null, mention: ref.path, choices });
  }
  // Keep an unresolved Markdown destination readable without exposing a native link.
  if (!hit.user && missing.size && hit.text.includes("[")) {
    const md = scan(hit.text, false, missing).markdown;
    hit.alt = md !== hit.markdown;
    hit.markdown = md;
  }
  hit.pending = false;
}

function sameContext(a, b) {
  return a === b || (a && b && a.root === b.root && a.paths.length === b.paths.length &&
    a.paths.every((p, i) => p === b.paths[i]));
}

/** Discover paths newest first within the current page. Each log
 *  refresh rebuilds the rows. A late tool result can change a target without changing text. */
export function withFileRows(items, index, budget, local, fileGroups = new Map()) {
  const result = [];
  for (let i = items.length - 1; i >= 0; i--) {
    let item = items[i];
    const user = item.kind === "user";
    const text = user ? item.r.text : item.md;
    if ((user || item.kind === "md") && text?.includes(".")) {
      const context = item.r?.fileContext;
      let hit = index.get(item.key);
      if (hit?.text !== text || (hit.targets.length && !sameContext(hit.context, context))) {
        if (budget <= 0) { result.push(item); continue; }
        budget--;
        const { markdown, files } = scan(text, user);
        const targets = candidates(files, context, local);
        hit = { text, user, context, markdown, targets, checked: new Map(), files: [], pending: true };
        if (!targets.some(t => t.paths.length)) finish(hit);
        index.set(item.key, hit);
      }
      hit.context = context;
      if (!user && hit.markdown !== text) item = { ...item, md: hit.markdown, alt: hit.alt };
      if (hit.pending) item = { ...item, links: hit };
      // Keep large file inventories from turning a single reply into hundreds of controls.
      const count = hit.files.length, size = 4;
      const start = Math.max(0, Math.min(fileGroups.get(item.key) ?? 0, Math.floor((count - 1) / size) * size));
      const end = Math.min(count, start + size);
      if (count > size) result.push({ kind: "file-page", key: "pages|" + item.key, group: item.key, start, end, size, count });
      for (let j = end - 1; j >= start; j--) {
        const file = hit.files[j]; // A queued click must still name the same file after a log refresh.
        const key = `file|${item.key.slice(item.key.indexOf("|") + 1)}:${j}|${file.path ?? file.mention}:${file.line}:${file.endLine}`;
        result.push({ kind: "file", key, file, origin: item.key });
      }
    }
    result.push(item);
  }
  return result.reverse();
}

// Check at most eight distinct paths per batch. A reply appears with all its file rows
// together. Old batches can finish in their own cache after switching conversations.
export async function checkFileBatch(hits, isFile) {
  const checks = new Map();
  for (const hit of hits) {
    for (const { paths } of hit.targets) {
      for (const path of paths) {
        const key = pathKey(path);
        if (hit.checked.has(key) || checks.has(key)) continue;
        checks.set(key, isFile(path).catch(() => false));
        if (checks.size >= 8) break;
      }
      if (checks.size >= 8) break;
    }
    if (checks.size >= 8) break;
  }
  const results = new Map(await Promise.all([...checks].map(async ([p, ok]) => [p, await ok])));
  for (const hit of hits) {
    for (const { paths } of hit.targets) for (const path of paths) {
      const key = pathKey(path);
      if (results.has(key)) hit.checked.set(key, results.get(key));
    }
    if (hit.targets.every(({ paths }) => paths.every(path => hit.checked.has(pathKey(path))))) finish(hit);
  }
}
