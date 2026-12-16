# Python fallback. Same menu-only output and bounds as commands.cjs.
import json, os, re, sys
from pathlib import Path

cwd, bundled = sys.argv[-2:]
home = Path(os.environ.get("HOME") or Path.home())
root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude")
cwd = Path(cwd)
if not all(p.is_absolute() for p in (home, root, cwd)):
    raise ValueError("Missing absolute directory")
output, seen = [], set()
budget = 2048


def obj(x):
    return x if isinstance(x, dict) else {}


def safe(s):
    return isinstance(s, str) and not s.startswith(".") and re.fullmatch(r"[\w+.-]{1,128}", s)


def inside(base, file):
    try:
        return not any(p.startswith(".") for p in file.relative_to(base).parts)
    except ValueError:
        return False


def names(folder):
    global budget
    budget -= 1
    if budget < 0:
        return []
    try:
        return [p for p in folder.iterdir() if safe(p.name)][:1024]
    except OSError:
        return []


def metadata(file):
    try:
        if file.is_file() and not file.is_symlink() and file.stat().st_size <= 4 << 20:
            return obj(json.loads(file.read_text(encoding="utf-8-sig")))
    except (ValueError, OSError, RecursionError):
        pass
    return {}


projects = [cwd]
while len(projects) < 12:
    folder = projects[-1]
    if (folder / ".git").exists():
        break
    if folder.parent in (folder.parent.parent, home):
        projects = [cwd]
        break
    projects.append(folder.parent)

user = metadata(root / "settings.json")
settings = [user] + [metadata(folder / ".claude" / name) for folder in reversed(projects)
                     for name in ("settings.json", "settings.local.json")]
overrides, enabled = {}, {}
for s in settings:
    overrides.update(obj(s.get("skillOverrides")))
    enabled.update(obj(s.get("enabledPlugins")))
config = metadata((home if root == home / ".claude" else root) / ".claude.json")
account = obj(config.get("oauthAccount"))
org, uid = account.get("organizationUuid"), account.get("accountUuid")
synced = root / "skills" / "synced"
scope = synced / (org + "_" + uid) if safe(org) and safe(uid) else None
if not any(s.get("disableBundledSkills") is True for s in settings):
    for name in bundled.split(","):
        if name == "claude-in-chrome" and not (scope and config.get("cachedChromeExtensionInstalled") is True
                                               and config.get("claudeInChromeDefaultEnabled") is True):
            continue
        if overrides.get(name) != "off":
            output.append(["bundled", "Built-in", name, ""])


def add(file, kind, source, name):
    global budget
    budget -= 1
    if budget < 0 or len(output) >= 512:
        return
    try:
        if not file.is_file() or file.is_symlink():
            return
        with file.open("rb") as f:
            text = f.read(8192).decode("utf-8-sig", errors="replace")
    except OSError:
        return
    if not text:
        return
    md = re.match(r"^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", text)
    fields, active = {}, None
    for line in md[1].splitlines() if md else []:
        kv = re.match(r"^(description|argument-hint|name|user-invocable):\s*(.*)$", line)
        if kv:
            active = kv[1] if re.fullmatch(r"[>|][+-]?", kv[2]) else None
            fields[kv[1]] = "" if active else kv[2].strip().strip("\"'")
        elif active and line[:1].isspace():
            fields[active] += " " + line.strip()
        else:
            active = None
    if re.match(r"false(?:\s|$)", fields.get("user-invocable", ""), re.I):
        return
    label = (kind == "skill" and fields.get("name")) or name
    if source in ("Personal", "Project", "claude.ai") and overrides.get(label) == "off":
        return
    output.append([kind, source, name, label[:256], fields.get("description", "").strip()[:512],
                   fields.get("argument-hint", "")[:160]])


def skill(folder, source, kind="skill"):
    try:
        real = folder.resolve(strict=True)
        if real in seen or ".trash" in real.parts:
            return
        if (real.parent != scope if kind == "sync" else inside(synced, real)):
            return
        seen.add(real)
        add(real / "SKILL.md", kind, source, folder.name)
    except (OSError, RuntimeError):
        pass


def skills(folder, source):
    for path in names(folder):
        if path.name.lower() != "synced":
            skill(path, source)


def commands(folder, source, prefix="", depth=0):
    if depth > 6:
        return
    for path in names(folder):
        if path.suffix.lower() == ".md":
            add(path, "command", source, prefix + path.stem)
        elif path.is_dir() and not path.is_symlink():
            commands(path, source, prefix + path.name + ":", depth + 1)


for folder in [root] + [p / ".claude" for p in projects]:
    source = "Personal" if folder == root else "Project"
    skills(folder / "skills", source)
    commands(folder / "commands", source)

if user.get("syncClaudeAiSkills") is not False and scope:
    entries = metadata(scope / "manifest.json").get("skills")
    for entry in entries[:512] if isinstance(entries, list) else []:
        if safe(obj(entry).get("name")):
            skill(scope / entry["name"], "claude.ai", "sync")

installed = obj(metadata(root / "plugins" / "installed_plugins.json").get("plugins"))
for key, on in list(enabled.items())[:128]:
    source = key.split("@")[0]
    if on is not True or not safe(source) or not isinstance(installed.get(key), list):
        continue
    install = next((e for e in installed[key] if obj(e).get("scope") in ("user", "managed") or
                   (obj(e).get("scope") in ("project", "local") and e.get("projectPath") in map(str, projects))), {})
    path = install.get("installPath")
    if not isinstance(path, str) or not Path(path).is_absolute() or not inside(root / "plugins", Path(path)):
        continue
    folder = Path(path)
    manifest = metadata(folder / ".claude-plugin" / "plugin.json")
    skill(folder, source)
    for key in ("skills", "commands"):
        extra = manifest.get(key)
        for rel in [key] + (extra[:128] if isinstance(extra, list) else [extra]):
            if not isinstance(rel, str) or Path(rel).is_absolute():
                continue
            file = Path(os.path.abspath(folder / rel))
            if not inside(folder, file):
                continue
            if key == "commands":
                if file.suffix.lower() == ".md":
                    add(file, "command", source, file.stem)
                else:
                    commands(file, source)
            elif (file / "SKILL.md").exists():
                skill(file, source)
            else:
                skills(file, source)

print(json.dumps(output))
