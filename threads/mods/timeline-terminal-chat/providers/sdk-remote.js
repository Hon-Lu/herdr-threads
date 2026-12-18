// SDK remote transport. Routes are local configuration, never taken
// from an agent, its output, a remote snapshot or a terminal title.
import { postSDK, readSDK, isNativePanel } from "./sdk.js";
import { picturePaths, positioned } from "./sdk-images.js";

function requireTarget(ok) {
  if (!ok) throw Error("Invalid or unavailable remote Timeline SDK target");
}

export function remoteTarget(machine, address) {
  if (typeof machine !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(machine) ||
      typeof address !== "string" || !address.startsWith(machine + "/")) return null;
  const bare = address.slice(machine.length + 1);
  return /^t[a-z0-9]+$/.test(bare) ? bare : null;
}

function absolute(value) {
  requireTarget(typeof value === "string" && value.length <= 2048);
  const p = value.replace(/\\/g, "/").replace(/\/$/, "");
  requireTarget(/^(?:[A-Za-z]:)?\/[^/]/.test(p) && !/[\x00-\x1f"*?<>|]/.test(p) &&
    !/(^|\/)\.{1,2}(\/|$)/.test(p) && !p.includes("//"));
  return p;
}

export function remoteRoute(raw, machine) {
  requireTarget(typeof raw === "string");
  const config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  requireTarget(config && Object.hasOwn(config, machine));
  const entry = config[machine];
  const home = absolute(entry?.home), receiver = absolute(entry?.receiver), node = absolute(entry?.node);
  requireTarget(receiver.endsWith("/ssh-deliver.mjs") && /\/node(?:\.exe)?$/i.test(node));
  return { home, receiver, node };
}

function clientHome(dir) {
  const local = absolute(dir);
  const suffix = "/data/timeline-terminal-chat";
  requireTarget(local.endsWith(suffix));
  return local.slice(0, -suffix.length);
}

// A saved conversation can outlive many workers. Its native ID is never
// sufficient authority to forward a draft to a replacement process.
function sameWorker(a, b) {
  return a.address === b.address && a.pid === b.pid && a.session === b.session &&
    a.remoteKey === b.remoteKey && a.nativeId === b.nativeId && a.offline === b.offline &&
    a.remoteV2 === b.remoteV2 && a.harness === b.harness && a.files === b.files &&
    a.shell === b.shell && a.develop === b.develop && a.pictures === b.pictures && a.pictureMode === b.pictureMode && a.cwd === b.cwd &&
    a.projectSettings === b.projectSettings && a.mcpEnabled === b.mcpEnabled;
}

function textOnly(row) {
  return row.tools === undefined && row.images === undefined && row.approval == null;
}

export async function readRemoteSDK(io, dir, machine, address, pid, previous) {
  const bare = remoteTarget(machine, address);
  requireTarget(bare && clientHome(dir));
  const route = remoteRoute(await io.read(dir + "/sdk-remotes.json"), machine);
  const key = JSON.stringify(route);
  const prior = previous?.remoteMachine === machine && previous.remoteRoute === key ? previous : null;
  const data = await readSDK(p => io.read(p, { on: machine }), route.home + "/data/timeline-terminal-chat", bare, pid, prior);
  requireTarget(data.remoteText === true && typeof data.remoteKey === "string" && /^[A-Za-z0-9_-]{392}$/.test(data.remoteKey));
  requireTarget(data.harness === undefined || data.harness === "cli");
  if (data.remoteV2 !== true) {
    // The legacy transport cannot silently acquire capabilities from history.
    requireTarget(data.files === false && data.pictures === false && data.shell === false && data.approval == null);
    requireTarget(data.turns.every(r => textOnly(r) && (!r.restored || (data.nativeId &&
      (r.status === "done" || r.status === "interrupted")))) && (data.queue ?? []).every(textOnly));
  } else if (data.harness === "cli") {
    requireTarget(data.approval == null && (!data.pictures || data.pictureMode === "reference"));
  }
  if (previous?.session === data.session) requireTarget(prior && sameWorker(data, prior));
  return data === prior ? prior : { ...data, remoteMachine: machine, remoteRoute: key };
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

const requestFields = {
  send: ["text", "formats"], queue: ["uuid", "text", "formats"], stop: ["uuid"],
  remove: ["uuid"], resume: ["uuid"], steer: ["uuid", "text"],
  panel: ["panel"], configure: ["change"], decide: ["uuid", "approval", "toolId", "allow", "answers"],
};

// Validate shape before relay and again after opening on the owning host.
// Only the owning worker's policy and live request determine authority.
export function remoteCommand(req, profile = {}) {
  const v2 = profile.remoteV2 === true, advanced = v2 && profile.harness === undefined;
  requireTarget(profile.harness === undefined || (v2 && profile.harness === "cli"));
  requireTarget(req && typeof req.type === "string" && Object.hasOwn(requestFields, req.type) &&
    Object.keys(req).every(k => req[k] === undefined || ["id", "pid", "address", "session", "at", "sequence", "type"].includes(k) ||
      requestFields[req.type].includes(k)));
  requireTarget(typeof req.id === "string" && /^[a-z0-9-]{12,100}$/.test(req.id) &&
    typeof req.address === "string" && /^t[a-z0-9]+$/.test(req.address) &&
    Number.isSafeInteger(req.pid) && req.pid > 0 && Number.isSafeInteger(req.sequence) && req.sequence > 0 &&
    typeof req.session === "string" && uuid.test(req.session) &&
    Number.isSafeInteger(req.at) && Math.abs(Date.now() - req.at) <= 15000);
  if (req.type === "panel") requireTarget(v2 && profile.harness === "cli" && isNativePanel(req.panel));
  if (req.type === "steer") requireTarget(v2);
  if (req.type === "send" || req.type === "queue" || req.type === "steer")
    requireTarget(typeof req.text === "string" && req.text.trim() && req.text.length <= 8192 &&
      !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(req.text));
  if (requestFields[req.type].includes("uuid")) requireTarget(typeof req.uuid === "string" && uuid.test(req.uuid));
  if (req.formats !== undefined) {
    const refs = v2 && profile.harness === "cli" && profile.pictureMode === "reference";
    requireTarget((advanced || refs) && profile.pictures === true && positioned(req.text, picturePaths("", req).length));
  }
  if (req.type === "configure") {
    requireTarget(advanced && req.change && typeof req.change === "object" && Object.keys(req.change).length === 1);
    const [[key, value]] = Object.entries(req.change);
    requireTarget(["model", "mode", "effort", "stopTask"].includes(key) &&
      typeof value === "string" && /^[\w.:-]{1,160}$/.test(value));
  }
  if (req.type === "decide") {
    requireTarget(advanced && typeof req.approval === "string" && uuid.test(req.approval) &&
      typeof req.toolId === "string" && /^[\w.:-]{1,160}$/.test(req.toolId) && typeof req.allow === "boolean");
    if (req.answers !== undefined) requireTarget(req.allow && req.answers && typeof req.answers === "object" &&
      !Array.isArray(req.answers) && Object.entries(req.answers).every(([q,a]) => q && typeof a === "string") &&
      JSON.stringify(req.answers).length <= 8192);
  }
}

export async function postRemoteSDK(io, dir, machine, address, data, req, current, markWriting) {
  remoteCommand(req, data);
  const bare = remoteTarget(machine, address);
  requireTarget(bare && bare === req.address && data.address === bare && data.remoteMachine === machine &&
    data.session === req.session && data.pid === req.pid && current());
  const fresh = await readRemoteSDK(io, dir, machine, address, req.pid, data);
  requireTarget(fresh.remoteRoute === data.remoteRoute && sameWorker(fresh, data) && current());
  const route = JSON.parse(data.remoteRoute);
  const local = clientHome(dir);
  const read = p => io.read(p, { on: machine });
  const write = async () => {
    // A single-use local handoff keeps the prompt out of command lines. The
    // relay invokes hc only for the operator-pinned machine, with encrypted stdin.
    const path = dir + "/sdk-out-" + req.id + ".json";
    const { remoteV2, harness, pictures, pictureMode } = data;
    await io.write(path, JSON.stringify({ machine, address, route, key: data.remoteKey,
      profile: { remoteV2, harness, pictures, pictureMode }, req }), null);
    try {
      requireTarget(current());
      // A restart may have occurred while the App was writing the local file.
      // An unchanged heartbeat reuses the validated projection.
      const latest = await readRemoteSDK(io, dir, machine, address, req.pid, fresh);
      requireTarget(latest.remoteRoute === data.remoteRoute && sameWorker(latest, data) &&
        latest.sequence + 1 === req.sequence && current());
      markWriting();
      const result = await io.exec("node", [local + "/mods/timeline-terminal-chat/providers/sdk-relay.mjs", req.id], { timeout: 12000 });
      if (result?.code === 2 && result.stdout?.trim() === "not-started") {
        const error = Error("Remote handoff rejected before Core ran");
        error.beforeCore = true;
        throw error;
      }
      requireTarget(result?.code === 0 && result.stdout.trim() === "staged");
    } finally {
      await io.unlink(path).catch(() => null);
    }
  };
  await postSDK({ read, write }, route.home + "/data/timeline-terminal-chat", fresh, req, current);
}
