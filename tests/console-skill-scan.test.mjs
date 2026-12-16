import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundleNames, fallbackCatalog, frontmatter, scannedCommands, withFound } from "../threads/mods/timeline-terminal-chat/providers/claude/catalog.js";
import { menuItems } from "../threads/mods/timeline-terminal-chat/menus.js";

const app = fileURLToPath(new URL("../threads/", import.meta.url));
const provider = join(app, "mods", "timeline-terminal-chat", "providers", "claude");
const source = readFileSync(provider + ".js", "utf8").replace(/^import .* from .*$/gm, "").split("export const claude")[0];
const scan = host => new Function("nodeBin", ...Object.keys(host), source + "\nreturn scanCommands;")(async () => "node", ...Object.values(host));
const python = ["python3", "python"].find(tool => spawnSync(tool, ["-I", "-c", "pass"]).status === 0);
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "console-skills-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, ".claude"), project = join(home, "project & 'quoted' $hello"), cwd = join(project, "child");
  const dir = file => { mkdirSync(file, { recursive: true }); return file; };
  dir(cwd);
  dir(join(project, ".git"));
  function save(file, value) {
    dir(dirname(file));
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  }
  const skill = (folder, name, extra = "") => save(join(folder, "SKILL.md"),
    "﻿---\r\nname: " + name + "\r\ndescription: >-\r\n  Read the\r\n  docs\r\nargument-hint: '<branch>'\r\n" +
    extra + "private: PRIVATE_YAML\r\n---\r\nPRIVATE_BODY");
  const account = { organizationUuid: "org", accountUuid: "account" };
  const config = { oauthAccount: account, cachedChromeExtensionInstalled: true, claudeInChromeDefaultEnabled: true, ignored: "PRIVATE_ACCOUNT" };
  save(join(home, ".claude.json"), config);
  const settings = { enabledPlugins: { "demo@store": true, "not-here@store": true, "off@store": true }, env: { private: "PRIVATE_SETTING" } };
  save(join(root, "settings.json"), settings);
  const user = join(root, "skills"), source = join(home, "shared", "alias");
  skill(source, "friendly");
  symlinkSync(source, dir(user) + "/short", process.platform === "win32" ? "junction" : "dir");
  skill(join(user, ".trash", "gone"), "gone");
  skill(join(user, "no"), "no", "user-invocable: false\r\n");
  skill(join(user, "manual"), "manual", "disable-model-invocation: true\r\n");
  skill(join(user, "unsafe"), "x && command");
  skill(join(user, "duplicate"), "duplicate");
  skill(join(project, ".claude", "skills", "duplicate"), "duplicate");
  skill(join(project, ".claude", "skills", "top"), "top");
  save(join(project, ".claude", "commands", "ui", "deep", "go.md"), "---\nname: ignored\n---\nPRIVATE_BODY");
  save(join(cwd, ".claude", "commands", "local.md"), "PRIVATE_BODY");
  function synced(scope, names) {
    const folder = join(user, "synced", scope);
    save(join(folder, "manifest.json"), { skills: names.map(name => ({ name })) });
    for (const name of names) skill(join(folder, name), name);
  }
  synced("org_account", ["chrome-browser", "duplicate", "model"]);
  synced("another_account", ["PRIVATE_OTHER"]);
  symlinkSync(join(user, "synced", "another_account", "PRIVATE_OTHER"), join(user, "alias-to-another-account"),
    process.platform === "win32" ? "junction" : "dir");
  skill(join(user, "synced", "org_account", "inactive"), "inactive");
  const active = join(root, "plugins", "cache", "store", "demo", "v2");
  save(join(active, ".claude-plugin", "plugin.json"), { name: "demo", skills: ["./skills/sub/lint", "../../escape"], commands: "./extra.md" });
  skill(join(active, "skills", "sub", "lint"), "demo:lint");
  skill(join(active, "skills", "sub", "obsolete"), "obsolete");
  skill(join(active, "skills", "build"), "build");
  skill(join(active, "../../escape"), "escape");
  save(join(active, "commands", "docs", "print.md"), "PRIVATE_BODY");
  save(join(active, "extra.md"), "PRIVATE_BODY");
  const stale = join(active, "../v1");
  skill(join(stale, "skills", "stale"), "stale");
  save(join(root, "plugins", "installed_plugins.json"), { plugins: {
    "demo@store": [{ installPath: active, scope: "user" }],
    "not-here@store": [{ installPath: stale, scope: "project", projectPath: join(home, "other") }],
    "off@store": [{ installPath: stale, scope: "user" }],
  } });
  save(join(project, ".claude", "settings.local.json"), { enabledPlugins: { "off@store": false } });
  return { home, root, cwd, save, config, settings };
}

function host({ home, cwd }, tool, machine) {
  const run = (cmd, argv) => {
    const r = spawnSync(cmd, argv, {
      encoding: "utf8", timeout: 10000,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes("PRIVATE") && !r.stdout.includes("org_account"));
    return { stdout: r.stdout, code: r.status };
  };
  return scan({
    appHome: () => app, scannedCommands, frontmatter, bundleNames,
    readTextFile: file => {
      assert.ok(machine && [join(provider, "commands.cjs"), join(provider, "commands.py")].includes(join(file)));
      return readFileSync(file, "utf8");
    },
    exec: async (cmd, args) => {
      assert.equal(machine, null);
      if (cmd !== tool) return null;
      return run(cmd, args);
    },
    remoteExec: async (target, node, py, args) => {
      assert.equal(target, machine);
      assert.equal(args[0], cwd);
      return run(tool, [...(tool === "node" ? ["-e", node, "--"] : ["-I", "-c", py]), ...args]);
    },
  })(cwd, machine);
}

for (const tool of ["node", python].filter(Boolean)) {
  test(tool + " returns the same safe menu on this computer and an explicitly named remote", async t => {
    const paths = fixture(t);
    const local = await host(paths, tool, null);
    const remote = await host(paths, tool, "demo-host");
    assert.deepEqual(remote, local);
    const catalog = withFound(fallbackCatalog(), remote);
    const matches = name => catalog.commands.filter(c => c.name === name);
    for (const name of ["claude-in-chrome", "chrome-browser", "friendly", "manual", "duplicate", "top", "ui:deep:go", "local",
      "anthropic-skills:duplicate", "anthropic-skills:model", "demo:lint", "demo:build", "demo:docs:print", "demo:extra"])
      assert.equal(matches(name).length, 1, name);
    assert.equal(matches("duplicate")[0].source, "Personal");
    assert.equal(matches("model")[0].source, "Built-in");
    assert.equal(matches("friendly")[0].hint, "<branch>");
    assert.equal(matches("friendly")[0].description, "Read the docs");
    assert.equal(menuItems(catalog, "short")[0].name, "friendly");
    assert.deepEqual(menuItems(catalog, "anthropic-skills:chrome-browser").map(c => c.name), ["chrome-browser"]);
    assert.deepEqual(menuItems(catalog, "chrome", 99, { inline: true }).map(c => c.name).sort(), ["chrome-browser", "claude-in-chrome"]);
    assert.equal(menuItems(catalog, "ui:deep", 99, { inline: true }).length, 0);
    assert.ok(!local.some(c => /inactive|gone|stale|obsolete|escape|&&|^no$/.test(c.name)));
  });

  test(tool + " ignores stale synced folders, disabled features and old plugin versions", async t => {
    const paths = fixture(t);
    const { home, root, save, config, settings } = paths;
    save(join(home, ".claude.json"), { ...config, oauthAccount: {} });
    const loggedOut = await host(paths, tool, "other-host");
    assert.ok(!loggedOut.some(c => c.source === "claude.ai" || c.name === "claude-in-chrome"));
    save(join(home, ".claude.json"), config);
    save(join(root, "settings.json"), { ...settings, syncClaudeAiSkills: false, disableBundledSkills: true,
      skillOverrides: { friendly: "off" }, enabledPlugins: {} });
    const disabled = await host(paths, tool, null);
    assert.ok(disabled.length > 0);
    assert.ok(disabled.every(c => ["Personal", "Project"].includes(c.source) && c.name !== "friendly"));
  });
}

test("An offline host never gets the local command list", async () => {
  let local = false;
  const read = scan({ appHome: () => app, readTextFile: async () => "script", bundleNames,
    remoteExec: async () => { throw Error("offline"); }, exec: async () => { local = true; } });
  await assert.rejects(read("/remote", "host"), /offline/);
  assert.equal(local, false);
});

test("An exact skill beats a longer command and a plugin with the same short name", () => {
  const cat = withFound(fallbackCatalog(), [
    { name: "chrome-browser-settings", skill: false, source: "Project" },
    { name: "abc:chrome-browser", skill: true, source: "abc" },
    { name: "chrome-browser", skill: true, source: "Personal" },
  ]);
  assert.equal(menuItems(cat, "chrome-browser")[0].name, "chrome-browser");
  assert.equal(menuItems(cat, "abc:chrome-browser")[0].name, "abc:chrome-browser");
  assert.equal(menuItems(cat, "chrome")[0].name, "chrome");
});
