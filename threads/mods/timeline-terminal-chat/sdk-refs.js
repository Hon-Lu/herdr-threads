// A path in assistant prose is never sufficient evidence. Scope references to
// completed file operations in the same user turn, including restored pages.
import { resolveFile } from "./file-links.js";

const slash = path => String(path ?? "").replace(/\\/g, "/");
const drive = /^[a-z]:\//i;
const canonicalDrive = p => p.replace(drive, s => s.toUpperCase());
const forbidden = /[\p{Cc}\p{Cf}<>:"|?*~%]/u;
const privateName = /(?:^|[._-])(?:env|credentials?|secrets?|tokens?|auth|netrc|service[._-]?account|passwords?|private[._-]?key|api[._-]?key|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|\.(?:key|pem|pfx|p12|p8|jks|kdbx)$/i;

function workspace(data) {
  if (!data?.develop || data.remoteMachine || data.machine || data.remoteText || typeof data.cwd !== "string") return null;
  const dir = canonicalDrive(slash(data.cwd)).replace(/\/$/, "");
  if (!dir || resolveFile(dir, "", "") !== dir || /[\p{Cc}\p{Cf}]/u.test(dir)) return null;
  return dir;
}

function localPath(root, raw) {
  if (!root || typeof raw !== "string" || raw.length > 1024) return null;
  const p = canonicalDrive(slash(raw));
  if (p.split("/").includes("..")) return null;
  const file = resolveFile(p, root, "");
  if (!file?.startsWith(root + "/")) return null;
  const parts = file.slice(root.length + 1).split("/");
  if (parts.length > 32 || parts.some(part => {
    const s = part.normalize("NFKC");
    return s.startsWith(".") || s.endsWith(".") || s !== s.trim() || s.includes("/") ||
      s.includes("\\") || forbidden.test(s) || privateName.test(s);
  })) return null;
  return file;
}

export function sdkFileContext(data, rows) {
  const root = workspace(data);
  if (!root) return null;
  const scope = { root, platform: drive.test(root) ? "windows" : "linux", home: "",
    confirmedOnly: true, paths: new Set(), session: data.session };
  let turn = null;
  for (const row of rows) {
    if (row.kind === "user") turn = { root, paths: [] };
    if (row.kind === "hc" || row.kind === "note") turn = null;
    if (!turn) continue;
    if (row.kind === "reply") row.fileContext = turn;
    if (row.kind !== "turn") continue;
    for (const { tool } of row.items ?? []) {
      if (tool?.status !== "ok" || !["Read", "Write", "Edit"].includes(tool.name)) continue;
      const path = localPath(root, tool.input?.file_path);
      if (path && !turn.paths.includes(path)) { turn.paths.push(path); scope.paths.add(path); }
    }
  }
  return scope;
}

function valid(view, scope) {
  return !!scope && !view.machine && !view.readError && !view.sourceIssue &&
    scope.session === view.sdkData?.session && scope.root === workspace(view.sdkData);
}

async function inspect(scope, paths, exec, home) {
  const script = slash(home) + "/mods/timeline-terminal-chat/providers/sdk-probe.mjs";
  const result = await exec("node", [script, scope.root, ...paths], { timeout: 6000 });
  if (result.code !== 0) return [];
  const checks = JSON.parse(result.stdout);
  return Array.isArray(checks) && checks.length === paths.length ? checks : [];
}

// A user-picked document is a relative mention, never an attachment body.
// Validate the entire selection before changing any part of the draft.
export async function sdkAttachments(view, paths, exec, home) {
  const scope = view.localFiles;
  if (!valid(view, scope) || !paths.length || paths.length > 8) return null;
  const files = [], result = [];
  for (const raw of paths) {
    if (/\.(png|jpe?g)$/i.test(raw)) { result.push(raw); continue; }
    const path = localPath(scope.root, raw);
    if (!path || !/^(?:[a-z]:[\\/]|\/)/i.test(raw) || /\.(gif|webp|bmp)$/i.test(raw) ||
        /\[Image \d+\]/.test(path)) return null;
    files.push(path);
    result.push(path.slice(scope.root.length + 1));
  }
  const checked = await inspect(scope, files, exec, home).catch(() => []);
  if (!valid(view, scope) || files.some((_, i) => checked[i] !== true)) return null;
  return result;
}

// checkFileBatch issues up to eight synchronous calls. Share one metadata
// probe within that batch. A click always gets its own fresh probe.
export function sdkFileProbe(view, exec, home) {
  const scope = view.localFiles, paths = [];
  let request;
  return async path => {
    if (!valid(view, scope) || !scope.paths?.has(path) || localPath(scope.root, path) !== path || paths.length >= 8) return false;
    const index = paths.push(path) - 1;
    request ??= Promise.resolve().then(() => inspect(scope, paths, exec, home)).catch(() => []);
    return (await request)[index] === true && valid(view, scope) && view.localFiles?.paths?.has(path);
  };
}
