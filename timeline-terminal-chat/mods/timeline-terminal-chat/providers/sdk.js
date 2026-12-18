// Timeline SDK adapter. The SDK worker is the sole owner of the conversation.
// Never parse its screen, borrow a CLI transcript or paste a user instruction into a PTY.
import { splitMarkdown } from "../text.js";
import { positioned, picturePaths } from "./sdk-images.js";
import { sdkToolStep, developmentTool } from "./sdk-tools.js";

const nativeUuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const local = address => /^t[a-z0-9]+$/.test(address);
export function sdkAddress(k) {
  const address = k?.address;
  if (typeof address !== "string") return null;
  if (local(address) && k.machine == null) return "timeline-sdk";
  const m = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})\/t[a-z0-9]+$/.exec(address);
  return m && (k.machine == null || k.machine === m[1]) ? "timeline-sdk-remote" : null;
}
export const sdk = {
  id: "timeline-sdk", name: "Claude", sdk: true,
  owns: k => !!k?.app && sdkAddress(k) === k.app,
  modelLabel: () => "Haiku",
};

// A CLI-launched worker owns the mailbox while the foreground process and
// OSC report belong to Claude. Require all three label bindings, then verify
// the worker's session again against its independently read heartbeat.
export function cliBinding(k) {
  const l = k?.labels;
  if (!l || l["timeline.harness"] !== "cli" || !sdkAddress(k) || l["timeline.worker"] !== sdkAddress(k)) return null;
  const pid = Number(l["timeline.pid"]), session = l["timeline.session"];
  if (!/^[1-9]\d{0,9}$/.test(l["timeline.pid"]) || String(pid) !== l["timeline.pid"] || !uuid.test(session)) return null;
  return { pid, session };
}

export function sdkProcess(k) {
  const expected = sdkAddress(k);
  if (!expected || k.state !== "live") return false;
  if (k.labels?.["timeline.harness"] != null) return !!cliBinding(k);
  const apps = [k.report?.app, k.status?.app, k.app].filter(Boolean);
  return apps.length > 0 && apps.every(app => app === expected) &&
    /(^|[\\/])node(\.exe)?$/i.test(k.foreground?.name) && Number.isSafeInteger(k.foreground.pid) && k.foreground.pid > 0;
}

function ensure(condition) {
  if (!condition) throw Error("Invalid or expired SDK session");
}
const number = n => Number.isSafeInteger(n) && n >= 0;
export function validatePages(d) {
  ensure(Array.isArray(d.pages) && d.pages.length <= 256);
  let end = d.omitted;
  const pageIds = new Set();
  for (const page of [...d.pages].reverse()) {
    ensure(uuid.test(page?.id) && number(page.offset) && number(page.count) && page.count > 0 && page.count <= 32 &&
      number(page.bytes) && page.bytes > 0 && page.bytes <= 950000 && page.offset + page.count === end && !pageIds.has(page.id));
    pageIds.add(page.id);
    end = page.offset;
  }
}

export function validate(d, address, pid) {
  ensure(d?.v === 1 && local(address) && d.address === address && number(pid) && pid > 0 && d.pid === pid &&
    uuid.test(d.session) && (d.nativeId === undefined || nativeUuid.test(d.nativeId)) && number(d.revision) && number(d.sequence) && typeof d.offline === "boolean" &&
    ["idle", "working", "blocked", "error", "done"].includes(d.state) && Array.isArray(d.turns) && d.turns.length <= 120);
  const cli = d.harness === "cli";
  const remote = d.remoteText === true && d.remoteV2 === true;
  if (d.remoteV2) ensure(remote);
  if (d.remoteText && !remote) ensure(!d.controls && !d.develop && !d.steering && !cli);
  if (cli) ensure((d.starting === undefined || (d.starting === true && d.locked && d.state === "idle")) &&
    (d.nativePanel == null || isNativePanel(d.nativePanel)) &&
    (d.nativeWaitId == null || number(d.nativeWaitId)));
  if (cli) ensure(!d.approval && (!d.pictures || d.pictureMode === "reference") && (!d.nativeWait || typeof d.nativeWait === "string") &&
    (!d.notice || typeof d.notice === "string"));
  if (d.controls) {
    const c = d.controls;
    ensure((remote || (!d.remoteMachine && !d.machine)) && typeof c.model === "string" && typeof c.effort === "string" &&
      typeof c.mode === "string" && [c.models, c.commands, c.modes, c.mcp, c.tasks].every(Array.isArray));
  }
  if (d.pages !== undefined) {
    ensure((!d.remoteText && !d.remoteMachine) || (remote && cli && d.nativeId));
    validatePages(d);
  }
  const ids = new Set();
  const busy = d.state === "working" || d.state === "blocked";
  for (const r of d.turns) {
    ensure((r?.restored && d.nativeId ? nativeUuid : uuid).test(r?.uuid) && !ids.has(r.uuid) && (["user", "peer"].includes(r.role) ||
      (r.role === "note" && ((r.restored === true && d.nativeId) || cli) && (remote || (!d.remoteText && !d.remoteMachine))) ||
      (r.role === "task" && (remote || !d.remoteText) && (d.develop || r.restored) && Array.isArray(r.origins) &&
        r.origins.length > 0 && r.origins.every(id => uuid.test(id)))) &&
      typeof r.text === "string" && typeof r.answer === "string" && number(r.at) &&
      (["running", "done", "error", "interrupted", "unknown"].includes(r.status) ||
        (cli && r.status === "rejected" && r.role === "user" && !r.answer && !r.tools?.length && r.text.length <= 8192)) &&
      (r.status !== "running" || (r === d.turns.at(-1) && busy)));
    if (r.stagedAt !== undefined) ensure(cli && number(r.stagedAt));
    if (r.followups !== undefined) {
      ensure(cli && Array.isArray(r.followups) && r.followups.length <= 8 && r.followups.every(f =>
        number(f?.at) && number(f.offset) && typeof f.text === "string" && f.text.length <= 8192));
    }
    if (r.tools) {
      const developed = (remote || (!d.remoteText && !d.machine && !d.remoteMachine)) && (d.develop || (r.restored && d.nativeId));
      ensure((d.files || d.shell || developed) && Array.isArray(r.tools) && r.tools.length <= (developed ? 32 : 8));
      const seen = new Set();
      for (const op of r.tools) {
        ensure(typeof op.id === "string" && !seen.has(op.id) && ((op.name === "Bash" ? d.shell : d.files && ["Read", "Write", "Edit"].includes(op.name)) ||
          (developed && (developmentTool(op.name) || (cli && typeof op.name === "string" && /^[\w.:-]{1,160}$/.test(op.name))))) &&
          ["pending", "running", "ok", "error", "denied", "interrupted", "unknown"].includes(op.status) &&
          number(op.offset) && op.input && typeof op.output === "string");
        seen.add(op.id);
      }
    }
    ids.add(r.uuid);
  }
  if (d.steering) {
    ensure(d.controls?.steer && busy && uuid.test(d.steering.uuid) && !ids.has(d.steering.uuid) &&
      d.steering.role === "user" && typeof d.steering.text === "string" && d.steering.text.length <= 8192);
    ids.add(d.steering.uuid);
  }
  if (d.queue != null) {
    ensure(Array.isArray(d.queue) && d.queue.length <= 6 && typeof d.queuePaused === "boolean");
    for (const item of d.queue) {
      ensure([undefined,"user","peer"].includes(item.role) && uuid.test(item.uuid) && !ids.has(item.uuid) && typeof item.text === "string" &&
        item.text.length <= 8192 && number(item.at));
      ids.add(item.uuid);
    }
  }
  for (const r of [...d.turns, ...(d.queue ?? [])]) {
    if (r.images !== undefined) ensure(d.pictures === true && (!r.role || r.role === "user") &&
      Array.isArray(r.images) && r.images.length && positioned(r.text, r.images.length) &&
      r.images.every((p, i) => typeof p === "string" && p.length < 1536 &&
        new RegExp("/sdk/" + (r.status && d.nativeId || d.session) + "-[a-z0-9-]{12,100}-" + i + "\\.(png|jpeg)$").test(p)));
  }
  const last = d.turns.at(-1), a = d.approval;
  ensure(busy === (last?.status === "running") && (d.state === "blocked") === Boolean(a));
  if (a) {
    const op = last.tools?.find(x => x.id === a.toolId);
    ensure(!d.locked && !last.restored && (remote || !d.remoteText) && last.role === "user" && a.turn === last.uuid && uuid.test(a.id) && number(a.expires) &&
      typeof a.path === "string" && op?.status === "pending" && op.name === a.name &&
      JSON.stringify(a.input) === JSON.stringify(op.input));
  }
  return d;
}

// Older pages hold presentation data only. A missing old file must not block
// dispatch, change a receipt or make the current conversation disappear.
export async function earlierSDK(read, dir, d, cached = new Map()) {
  const owner = d.nativeId ?? d.session;
  const loaded = new Map(), ids = new Set(d.turns.map(r => r.uuid));
  let bytes = 0, omitted = d.omitted;
  for (const page of [...(d.pages ?? [])].reverse()) {
    if ((bytes += page.bytes) > 16000000) break;
    try {
      let entry = cached.get(page.id);
      if (!entry || entry.owner !== owner || entry.offset !== page.offset || entry.ids.length !== page.count) {
        if (!read) break; // Paint the live SSH window before fetching any missing archive.
        const raw = await readView(read, dir + "/sdk/" + owner + "-page-" + page.id + ".json");
        ensure(typeof raw === "string" && raw.length <= page.bytes);
        const src = JSON.parse(raw);
        ensure(src.id === page.id && src.owner === owner && src.offset === page.offset && src.turns?.length === page.count);
        const turns = src.turns.map(r => ({ ...r, restored: true }));
        validate({ ...d, turns, state: "idle", approval: null, queue: [], queuePaused: false, steering: null }, d.address, d.pid);
        for (const r of turns) for (const path of r.images ?? []) ensure(path.slice(0, path.lastIndexOf("/")) === dir + "/sdk");
        entry = { owner, offset: page.offset, ids: turns.map(r => r.uuid), ...projection({ turns, remoteText: d.remoteText }) };
      }
      for (const id of entry.ids) { ensure(!ids.has(id)); ids.add(id); }
      loaded.set(page.id, entry);
      omitted = page.offset;
    } catch { return { loaded, omitted, retry: true }; }
  }
  return { loaded, omitted };
}

export function projection(d, earlier) {
  const rows = [], history = [];
  const omitted = earlier?.omitted ?? d.omitted;
  if (omitted) rows.push({ kind: "note", key: "earlier", text: omitted +
    (d.remoteV2 ? " earlier turns hidden on this connection" : " earlier turns outside this preview") });
  if (earlier) for (const entry of [...earlier.loaded.values()].reverse()) {
    rows.push(...entry.rows);
    history.push(...entry.history);
  }
  for (const { uuid: key, role, at, text, answer, status, ended, tools, skill, images = [], followups = [] } of d.turns) {
    if (status === "rejected") {
      rows.push({ kind: "note", key, text: "Not sent · " + text, at });
      continue;
    }
    if (role === "user") {
      const marked = status === "done" && skill && text.split(/\s/, 1)[0] === "/" + skill;
      rows.push({ kind: "user", key, text, images, at,
        ...(marked ? { skillMarks: [{ start: 0, end: skill.length + 1 }] } : {}) });
      // A remote image path can never become a client-side upload source.
      history.push(images.length && !d.remoteText ? { text, images } : text);
    } else if (role === "note") {
      rows.push({ kind: "note", key, text, at });
    } else if (role === "task") {
      rows.push({ kind: "note", key, text: "Background task · " + text, at });
    } else {
      rows.push({ kind: "hc", from: { name: "Herdr · terminal" }, key, text, at });
    }
    // Preserve prose before and after each tool, including multiple tools in one SDK step.
    let start = 0;
    const prose = (end, id, time) => {
      const chunk = answer.slice(start, end);
      if (chunk.trim()) rows.push({ kind: "reply", key: key + "-answer" + id, text: chunk, parts: splitMarkdown(chunk), at: time });
      start = end;
    };
    // A native steer is acknowledged inside the current turn. Interleave it
    // with tools at its recorded text offset without inventing another reply.
    let next = 0;
    const follow = tool => {
      while (next < followups.length) {
        const f = followups[next];
        if (tool && (f.offset > tool.offset || (f.offset === tool.offset && f.at > tool.at))) break;
        const suffix = "-steer-" + next++;
        prose(Math.max(start, f.offset), suffix, f.at);
        rows.push({ kind: "user", key: key + suffix, text: f.text, images: [], at: f.at });
        history.push(f.text);
      }
    };
    for (const tool of tools ?? []) {
      follow(tool);
      prose(Math.max(start, tool.offset), tool.id, tool.at);
      const step = sdkToolStep(tool, key);
      if (step) rows.push({ kind: "turn", key: key + "-tool-" + tool.id, items: [step], started: tool.at, running: tool.status === "running" });
    }
    follow();
    prose(answer.length, "", ended ?? at);
    if (status === "running" && !answer && !tools?.length) rows.push({ kind: "turn", key: key + "-live", items: [], running: true, started: at });
    const note = { interrupted: "Interrupted", error: "Request failed", unknown: "Outcome unknown · no automatic retry" }[status];
    if (note) rows.push({ kind: "note", key: key + "-status", text: note });
  }
  if (d.steering) rows.push({ kind: "user", key: d.steering.uuid, text: d.steering.text, at: d.steering.at });
  return { rows, history };
}

// Only remote history sidecars under the operator-pinned SDK root are
// eligible for display. A remote path is a lookup key, never a local filename.
function remoteMediaRoot(d) {
  if (!d?.remoteV2 || !d.remoteMachine || !d.pictures || !d.remoteText || !d.remoteRoute) return null;
  return JSON.parse(d.remoteRoute).home + "/data/timeline-terminal-chat";
}

export function remoteSDKPicture(d, path, pages) {
  const root = remoteMediaRoot(d);
  if (!root) return false;
  const owner = d.nativeId ?? d.session;
  const prefix = root + "/sdk/" + owner + "-";
  if (!path.startsWith(prefix) || !/^[a-z0-9-]{12,100}-[0-3]\.(png|jpeg)$/.test(path.slice(prefix.length))) return false;
  if (d.turns.some(r => r.images?.includes(path))) return true;
  // Only pages already validated by earlierSDK and still referenced by this worker.
  return !!pages && !!d.pages?.some(page => {
    const entry = pages.get(page.id);
    return entry?.owner === owner && entry.offset === page.offset && entry.ids.length === page.count &&
      entry.rows.some(r => r.kind === "user" && r.images?.includes(path));
  });
}

// Reuse only bytes read for this exact upload. Keep a bounded, transient
// cache while a queued item moves from the worker ID to its native session.
export function rememberUpload(cache, d, req, bytes) {
  const root = remoteMediaRoot(d);
  if (!root || req.session !== d.session || !bytes?.length || bytes.length !== req.formats?.length) return;
  const paths = picturePaths(root, { ...req, session: d.nativeId ?? d.session });
  for (const [i, path] of paths.entries()) cache.set(path, bytes[i]);
  let total = 0;
  for (const [path, value] of [...cache].reverse()) {
    total += value.byteLength;
    if (total > 8 * 1024 * 1024) cache.delete(path);
  }
}

function stem(dir, address, pid) {
  ensure(local(address) && number(pid) && pid > 0);
  return dir + "/sdk/" + address + "-" + pid;
}
// A Windows reader can briefly lose its open race with an atomic replacement.
// Retry the read only. Parsing, target checks and command creation never retry.
async function readView(read, path) {
  for (let i = 0; ; i++) {
    try { return await read(path); }
    catch (error) { if (i === 2) throw error; }
  }
}
export async function readSDK(read, dir, address, pid, previous) {
  const file = stem(dir, address, pid);
  const head = JSON.parse(await readView(read, file + ".head"));
  ensure(uuid.test(head?.session) && number(head.at) && Math.abs(Date.now() - head.at) < 16000 && number(head.revision));
  if (previous?.session === head.session && previous.pid === pid && previous.address === address &&
      previous.revision === head.revision) return previous;
  const data = validate(JSON.parse(await readView(read, file + ".json")), address, pid);
  for (const r of [...data.turns, ...(data.queue ?? [])]) {
    for (const file of r.images ?? []) ensure(file.slice(0, file.lastIndexOf("/")) === dir + "/sdk");
  }
  ensure(data.session === head.session && data.revision >= head.revision &&
    (previous?.session !== data.session || data.revision >= previous.revision));
  return data;
}

function envelope(d) {
  const at = Date.now();
  // Correlation only. This ID does not authorize anything.
  const id = at.toString(36) + "-" + Math.random().toString(36).slice(2) + "-" + d.sequence;
  const { session, pid, address } = d;
  return { session, pid, address, sequence: d.sequence + 1, at, id };
}

// Names only. A desktop request opens Claude's own selector without arguments.
export const isNativePanel = value => ["model", "effort", "permissions", "tasks", "skills", "mcp", "usage", "status", "config", "help"].includes(value);

export function localCommand(d, type, value) {
  if (((d.remoteMachine || d.remoteText || d.machine) && !(d.remoteV2 === true && d.remoteText === true)) ||
      d.locked || d.configuring || d.nativeWait || !d.controls) return null;
  if (type === "panel" && d.harness === "cli" && isNativePanel(value) && !d.nativePanel &&
      !d.queue?.length && !d.steering && ["done", "idle"].includes(d.state))
    return { ...envelope(d), type, panel: value };
  if (type === "configure" && d.harness !== "cli" && value && typeof value === "object" && Object.keys(value).length === 1 &&
      (value.stopTask || (["done", "idle"].includes(d.state) && !d.queue?.length)))
    return { ...envelope(d), type, change: value };
  const last = d.turns.at(-1);
  if (type === "steer" && d.controls.steer && !d.steering && !d.queuePaused && d.state === "working" &&
      last?.role === "user" && !last.stop && !last.stagedAt && (last.followups?.length ?? 0) < 8 && typeof value === "string" && value.trim() && value.length <= 8192)
    return { ...envelope(d), type, uuid: last.uuid, text: value };
  return null;
}

function queueTarget(d, type, id) {
  if (!Array.isArray(d.queue)) return false;
  // A locked worker may release unsent drafts, but can never run them.
  if (type === "remove") return d.queue.some(item => item.uuid === id);
  if (d.locked) return false;
  if (type === "resume") return !d.nativeWait && d.queuePaused && d.queue[0]?.uuid === id && ["done", "idle"].includes(d.state);
  const last = d.turns.at(-1);
  return type === "queue" && !d.queuePaused && d.queue.length < 6 &&
    d.state === "working" && id === last?.uuid && !last.stop;
}

export function queueCommand(d, type, id, text) {
  return queueTarget(d, type, id) ? { ...envelope(d), type, uuid: id, text } : null;
}

export function command(d, stop, text, approval, allow) {
  const current = d.turns.at(-1);
  const busy = d.state === "working" || d.state === "blocked";
  if (d.harness === "cli" && (approval || d.nativeWait || d.nativePanel)) return null;
  if (d.locked || (stop || !!approval) !== busy || (busy && (!current || current.stop))) return null;
  if (approval && (stop || d.approval?.id !== approval.id || d.approval.turn !== current.uuid ||
      d.approval.toolId !== approval.toolId || d.approval.expires <= Date.now() || typeof allow !== "boolean")) return null;
  if (!stop && !approval && d.queue?.length) return null;
  return { ...envelope(d),
    ...(approval ? { type: "decide", uuid: current.uuid, approval: approval.id, toolId: approval.toolId, allow }
      : stop ? { type: "stop", uuid: current.uuid } : { type: "send", text }) };
}

export async function postSDK(io, dir, data, req, current) {
  const d = await readSDK(io.read, dir, req.address, req.pid, data);
  ensure(d.session === req.session && d.harness === data.harness && d.sequence + 1 === req.sequence && (!d.locked || req.type === "remove") && current());
  const busy = d.state === "working" || d.state === "blocked";
  if (d.harness === "cli") ensure(req.type !== "decide" && (!(d.nativeWait || d.nativePanel) || ["queue", "remove"].includes(req.type)));
  if (req.type === "send") ensure(!busy && !d.queue?.length && !d.configuring);
  else if (req.type === "panel") ensure(localCommand(d, req.type, req.panel));
  else if (req.type === "configure") ensure(localCommand(d, req.type, req.change));
  else if (req.type === "steer") ensure(localCommand(d, req.type, req.text)?.uuid === req.uuid);
  else if (["queue", "resume", "remove"].includes(req.type)) ensure(queueTarget(d, req.type, req.uuid));
  else {
    ensure(busy && d.turns.at(-1)?.uuid === req.uuid);
    if (req.type !== "stop") ensure(req.type === "decide" && d.approval?.id === req.approval &&
      d.approval.toolId === req.toolId && d.approval.expires > Date.now() && typeof req.allow === "boolean");
  }
  const file = stem(dir, req.address, req.pid) + "-" + d.session + "-" + req.sequence + ".request";
  await io.write(file, JSON.stringify(req), null);
}
