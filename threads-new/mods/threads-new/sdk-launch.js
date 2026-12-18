// Keep both Timeline launch modes separate from ordinary terminal arguments.
// A remote launch must bind to the active space and an explicit local route.
const sessionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const key = /^[a-f0-9]{64}$/;
const valid = (regex, value) => typeof value === "string" && regex.test(value);
const safe = p => typeof p === "string" && /^[a-z]:[\\/]/i.test(p) &&
  !/[&|<>`"'$%;!^()\p{Cc}\p{Cf}]/u.test(p);

export const sdkHome = home => home.replace(/\\/g, "/").replace(/\/$/, "") + "/data/timeline-terminal-chat/runtime";

export function runtime(home, text) {
  const m = JSON.parse(text);
  if (m.version !== 1 || typeof m.fixture !== "boolean" || !valid(uuid, m.release) ||
      !safe(m.node) || !/[\\/]node\.exe$/i.test(m.node) || !safe(home)) throw Error("Invalid launcher");
  const script = sdkHome(home) + "/" + m.release + "/research/timeline-sdk/launcher.mjs";
  return { node: m.node, script, release: m.release, fixture: m.fixture, cli: m.cli === true };
}

const alias = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const pathKey = p => p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

export async function loadRuntime(home, machine, read) {
  let root = home, route;
  if (machine) {
    if (!valid(alias, machine)) return;
    const raw = await read(home + "/data/timeline-terminal-chat/sdk-remotes.json");
    if (!raw) return;
    const config = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!config || !Object.hasOwn(config, machine)) return;
    route = config[machine];
    if (![route?.home, route?.node, route?.receiver].every(p => safe(p) && !/(^|[\\/])\.{1,2}([\\/]|$)/.test(p)) ||
        !/[\\/]ssh-deliver\.mjs$/.test(route.receiver)) throw Error("Invalid remote launch settings");
    root = route.home;
  }
  const marker = await read(sdkHome(root) + "/current.json", machine ? { on: machine } : {});
  if (!marker) return;
  const env = runtime(root, marker);
  if (route) {
    if (!env.cli || pathKey(route.node) !== pathKey(env.node)) throw Error("Different remote runtime");
    env.machine = machine;
    env.node = route.node;
  }
  return env;
}

export function target(mode, space, folder, machine) {
  if (machine) {
    if (!valid(alias, machine) || space?.machine !== machine || !space.id?.startsWith(machine + "/")) return null;
    const local = target(mode, { id: space.id.slice(machine.length + 1) }, folder);
    return local && { space: space.id, folder, machine };
  }
  if (mode !== "thread" || !space?.id || space.machine || space.id.includes("/") ||
      !/^[a-z]:[\\/]/i.test(folder) || /[\p{Cc}\p{Cf}]/u.test(folder)) return null;
  return { space: space.id, folder };
}

export function sessionLabel(row) {
  const at = new Date(row.at);
  const pad = n => String(n).padStart(2, "0");
  return at.getFullYear() + "-" + pad(at.getMonth() + 1) + "-" + pad(at.getDate()) + "  " +
    pad(at.getHours()) + ":" + pad(at.getMinutes()) + "   ·   " + row.id.slice(0, 8);
}

export function selectSession(sdk, row) {
  if (row && (!row.ready || !sdk.sessions.includes(row))) return;
  sdk.resume = row;
  sdk.history = false;
  // Changing the conversation must never carry authority with it.
  sdk.save = sdk.develop = sdk.trusted = sdk.mcp = sdk.peers = false;
}

// Used by the offline SDK comparison driver only. Live tabs share one CLI.
export function changeOption(sdk, name) {
  if (!sdk.runtime.fixture) return;
  if (name === "cli" && sdk.runtime.cli) {
    sdk.cli = !sdk.cli;
    selectSession(sdk, sdk.resume);
    return;
  }
  if (sdk.cli) return;
  if (name === "save" && !sdk.resume) sdk.save = !sdk.save;
  if (name === "peers") sdk.peers = !sdk.peers;
  if (name === "develop") sdk.develop = !sdk.develop;
  if (name === "trusted" && sdk.develop) sdk.trusted = !sdk.trusted;
  if (name === "mcp" && sdk.trusted && sdk.develop) sdk.mcp = !sdk.mcp;
  if (!sdk.develop) sdk.trusted = false;
  if (!sdk.trusted) sdk.mcp = false;
}

export async function inspect(sdk, exec) {
  const env = sdk.runtime;
  if (env.machine !== sdk.machine) throw Error("Different machine");
  const result = await exec(env.node, [env.script, "--probe", ...(env.machine ? ["--remote"] : [])],
    { cwd: sdk.folder, timeout: 10000, ...(env.machine ? { on: env.machine } : {}) });
  if (result.code !== 0) throw Error("SDK preflight failed");
  const info = JSON.parse(result.stdout);
  if (!valid(key, info.key) || info.release !== env.release || info.fixture !== env.fixture ||
      !Array.isArray(info.sessions)) throw Error("Different installation");
  const sessions = info.sessions.filter(r => r && valid(sessionId, r.id) && Number.isSafeInteger(r.at) &&
    r.at > 0 && r.at < 8640000000000000 && typeof r.title === "string" && r.title.length <= 192 &&
    typeof r.ready === "boolean");
  return { key: info.key, sessions, ready: true };
}

export function sdkTab(sdk, active, stay) {
  if (!sdk || !active || sdk.space !== active.space || sdk.folder !== active.folder ||
      !sdk.ready || sdk.history || !valid(key, sdk.key)) return null;
  if ((!sdk.cli && !sdk.runtime.fixture) || sdk.machine !== active.machine || sdk.runtime.machine !== active.machine ||
      (sdk.cli && (!sdk.runtime.cli || sdk.save || sdk.develop || sdk.peers || sdk.trusted || sdk.mcp))) return null;
  const argv = [sdk.runtime.node, sdk.runtime.script, "--run", sdk.key];
  if (sdk.machine) argv.push("--remote");
  if (sdk.cli) argv.push("--cli");
  if (sdk.resume) {
    if (!sdk.resume.ready || !sdk.sessions.includes(sdk.resume) || !valid(sessionId, sdk.resume.id)) return null;
    argv.push("--resume", sdk.resume.id);
  } else if (sdk.save) argv.push("--save");
  if (sdk.develop) {
    argv.push("--develop");
    if (sdk.trusted) {
      argv.push("--project-settings");
      if (sdk.mcp) argv.push("--mcp");
    }
  }
  if (sdk.peers) argv.push("--allow-peers");
  return { space: active.space, folder: active.folder, name: sdk.cli ? "Claude Timeline" : "Claude SDK", argv, focus: !stay };
}

// tab.new returns no ID. Wait for a unique, newly selected tab in this space,
// then use the same foreground PID verification as the header. Never switch
// after a focus change or a second launch.
export function followTab(tab, spaces, agents, showChat) {
  const before = spaces().find(s => s.id === tab.space)?.tabs ?? [];
  const known = new Set(before.map(t => t.id));
  const previous = spaces().find(s => s.active)?.id;
  let selected;
  return async sleep => {
    const machine = tab.space.includes("/") ? tab.space.split("/")[0] : null;
    for (let i = 0; i < 80; i++) {
      await sleep(100);
      const all = spaces();
      const space = all.find(s => s.id === tab.space);
      if (!space || (space.machine || null) !== machine) return;
      const added = space.tabs.filter(t => !known.has(t.id));
      if (!added.length && !selected && all.find(s => s.active)?.id === previous) continue;
      const item = added[0];
      if (!space.active || added.length !== 1 || !item.active || item.name !== tab.name ||
          (selected && selected !== item.id)) return;
      selected = item.id;
      const choices = agents(selected);
      if (choices.length > 1) return;
      const agent = choices[0];
      if (agent) {
        if (agent.app === (machine ? "timeline-sdk-remote" : "timeline-sdk")) showChat(agent.address, selected);
        return;
      }
    }
  };
}
