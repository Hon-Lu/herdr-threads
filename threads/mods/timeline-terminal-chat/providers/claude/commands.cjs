// Run on the agent host. Only menu fields leave this process, never the
// account, settings, manifest, paths, command bodies or other frontmatter.
// Keep in step with commands.py for machines without Node.js.
const fs = require("fs"), path = require("path");
const { join, dirname, basename, isAbsolute, resolve, relative } = path;
const [cwd, bundled] = process.argv.slice(-2);
const home = process.env.HOME || require("os").homedir();
const root = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
if (![home, root, cwd].every(isAbsolute)) throw Error("Missing absolute directory");
const output = [], seen = new Set();
const object = x => x && typeof x === "object" && !Array.isArray(x) ? x : {};
const safe = s => typeof s === "string" && /^[\p{L}\p{N}_+.-]{1,128}$/u.test(s) && !s.startsWith(".");
const inside = (dir, file) => {
  const rel = relative(dir, file);
  return !isAbsolute(rel) && !rel.split(path.sep).some(s => s.startsWith("."));
};
let budget = 2048;
function names(dir) {
  if (--budget < 0) return [];
  try { return fs.readdirSync(dir).filter(safe).slice(0, 1024); } catch { return []; }
}
function read(file, header = false) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || (!header && stat.size > 4 << 20)) return "";
    if (!header) return fs.readFileSync(file, "utf8");
    const fd = fs.openSync(file, "r"), b = Buffer.alloc(8192);
    try { return b.toString("utf8", 0, fs.readSync(fd, b)); } finally { fs.closeSync(fd); }
  } catch { return ""; }
}
function metadata(file) {
  try { return object(JSON.parse(read(file).replace(/^\uFEFF/, ""))); } catch { return {}; }
}

// Include parent .claude folders within this checkout, never siblings or other projects.
const projects = [cwd];
for (let dir = cwd; projects.length < 12; ) {
  if (fs.existsSync(join(dir, ".git"))) break;
  dir = dirname(dir);
  if (dir === dirname(dir) || dir === home) { projects.length = 1; break; }
  projects.push(dir);
}
const user = metadata(join(root, "settings.json"));
const settings = [user, ...[...projects].reverse().flatMap(dir =>
  ["settings.json", "settings.local.json"].map(name => metadata(join(dir, ".claude", name))))];
const merged = key => Object.assign(Object.create(null), ...settings.map(s => object(s[key])));
const overrides = merged("skillOverrides"), enabled = merged("enabledPlugins");
const global = metadata(join(resolve(root) === resolve(home, ".claude") ? home : root, ".claude.json"));
const { organizationUuid: org, accountUuid: account } = object(global.oauthAccount);
const synced = join(root, "skills", "synced");
const scope = safe(org) && safe(account) ? join(synced, org + "_" + account) : null;
if (!settings.some(s => s.disableBundledSkills === true)) {
  for (const name of bundled.split(",")) {
    if (name === "claude-in-chrome" && !(scope && global.cachedChromeExtensionInstalled === true && global.claudeInChromeDefaultEnabled === true)) continue;
    if (overrides[name] !== "off") output.push(["bundled", "Built-in", name, ""]);
  }
}

function add(file, kind, source, name) {
  if (--budget < 0 || output.length >= 512) return;
  const text = read(file, true);
  if (!text) return;
  const md = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const fields = {};
  let active;
  for (const line of (md?.[1] ?? "").split(/\r?\n/)) {
    const kv = /^(description|argument-hint|name|user-invocable):\s*(.*)$/.exec(line);
    if (kv) {
      active = /^[>|][+-]?$/.test(kv[2]) ? kv[1] : null;
      fields[kv[1]] = active ? "" : kv[2].trim().replace(/^["']|["']$/g, "");
    } else if (active && /^\s/.test(line)) fields[active] += " " + line.trim();
    else active = null;
  }
  if (/^false(?:\s|$)/i.test(fields["user-invocable"] ?? "")) return;
  const id = kind === "skill" && fields.name || name;
  if (["Personal", "Project", "claude.ai"].includes(source) && overrides[id] === "off") return;
  output.push([kind, source, name, id.slice(0, 256), (fields.description ?? "").trim().slice(0, 512), (fields["argument-hint"] ?? "").slice(0, 160)]);
}
function skill(dir, source, kind = "skill") {
  try {
    const real = fs.realpathSync(dir);
    if (seen.has(real) || real.split(path.sep).includes(".trash")) return;
    // A personal junction is allowed, but cannot bypass account selection.
    if (kind === "sync" ? relative(scope, dirname(real)) !== "" : inside(synced, real)) return;
    seen.add(real);
    add(join(real, "SKILL.md"), kind, source, basename(dir));
  } catch {}
}
function skills(dir, source) {
  for (const name of names(dir)) if (name.toLowerCase() !== "synced") skill(join(dir, name), source);
}
function commands(dir, source, prefix = "", depth = 0) {
  if (depth > 6) return;
  for (const name of names(dir)) {
    const file = join(dir, name);
    if (/\.md$/i.test(name)) add(file, "command", source, prefix + name.slice(0, -3));
    else try { if (fs.lstatSync(file).isDirectory()) commands(file, source, prefix + name + ":", depth + 1); } catch {}
  }
}
for (const dir of [root, ...projects.map(dir => join(dir, ".claude"))]) {
  const source = dir === root ? "Personal" : "Project";
  skills(join(dir, "skills"), source);
  commands(join(dir, "commands"), source);
}

if (user.syncClaudeAiSkills !== false && scope) {
  const list = metadata(join(scope, "manifest.json")).skills;
  for (const entry of Array.isArray(list) ? list.slice(0, 512) : [])
    if (safe(entry?.name)) skill(join(scope, entry.name), "claude.ai", "sync");
}

// An installed copy alone is insufficient. Resolve only the active version,
// scope and declared subdirectories. Never search old plugin caches.
const installed = object(metadata(join(root, "plugins", "installed_plugins.json")).plugins);
for (const [id, on] of Object.entries(enabled).slice(0, 128)) {
  const source = id.split("@")[0];
  if (on !== true || !safe(source) || !Array.isArray(installed[id])) continue;
  const install = installed[id].find(e => ["user", "managed"].includes(e?.scope) ||
    (["project", "local"].includes(e?.scope) && projects.includes(e.projectPath)));
  const dir = install?.installPath;
  if (typeof dir !== "string" || !isAbsolute(dir) || !inside(join(root, "plugins"), dir)) continue;
  const manifest = metadata(join(dir, ".claude-plugin", "plugin.json"));
  skill(dir, source);
  for (const key of ["skills", "commands"]) {
    const paths = new Set([key, ...[manifest[key]].flat().slice(0, 128)]);
    for (const rel of paths) {
      if (typeof rel !== "string" || isAbsolute(rel) || !inside(dir, resolve(dir, rel))) continue;
      const file = resolve(dir, rel);
      if (key === "commands") {
        if (/\.md$/i.test(file)) add(file, "command", source, basename(file).slice(0, -3));
        else commands(file, source);
      } else if (fs.existsSync(join(file, "SKILL.md"))) skill(file, source);
      else skills(file, source);
    }
  }
}
process.stdout.write(JSON.stringify(output));
