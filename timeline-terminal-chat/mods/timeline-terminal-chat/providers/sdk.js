// Timeline SDK adapter. The SDK worker is the sole owner of the conversation.
// Never parse its screen, borrow a CLI transcript or paste a user instruction into a PTY.
import { splitMarkdown } from "../text.js";
import { positioned } from "./sdk-images.js";
import { sdkToolStep } from "./sdk-tools.js";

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

export function sdkProcess(k) {
  const expected = sdkAddress(k);
  if (!expected || k.state !== "live") return false;
  const apps = [k.report?.app, k.status?.app, k.app].filter(Boolean);
  return apps.length > 0 && apps.every(app => app === expected) &&
    /(^|[\\/])node(\.exe)?$/i.test(k.foreground?.name) && Number.isSafeInteger(k.foreground.pid) && k.foreground.pid > 0;
}

function ensure(condition) {
  if (!condition) throw Error("Invalid or expired SDK session");
}
const number = n => Number.isSafeInteger(n) && n >= 0;
export function validate(d, address, pid) {
  ensure(d?.v === 1 && local(address) && d.address === address && number(pid) && pid > 0 && d.pid === pid &&
    uuid.test(d.session) && (d.nativeId === undefined || uuid.test(d.nativeId)) && number(d.revision) && number(d.sequence) && typeof d.offline === "boolean" &&
    ["idle", "working", "blocked", "error", "done"].includes(d.state) && Array.isArray(d.turns) && d.turns.length <= 120);
  const ids = new Set();
  const busy = d.state === "working" || d.state === "blocked";
  for (const r of d.turns) {
    ensure(uuid.test(r?.uuid) && !ids.has(r.uuid) && ["user", "peer"].includes(r.role) &&
      typeof r.text === "string" && typeof r.answer === "string" && number(r.at) &&
      ["running", "done", "error", "interrupted", "unknown"].includes(r.status) &&
      (r.status !== "running" || (r === d.turns.at(-1) && busy)));
    if (r.tools) {
      ensure((d.files || d.shell || (r.restored && d.nativeId)) && Array.isArray(r.tools) && r.tools.length <= 8);
      const seen = new Set();
      for (const op of r.tools) {
        ensure(typeof op.id === "string" && !seen.has(op.id) && ((op.name === "Bash" ? d.shell : d.files && ["Read", "Write", "Edit"].includes(op.name)) ||
          (r.restored && d.nativeId && ["Read","Write","Edit","Bash"].includes(op.name))) &&
          ["pending", "running", "ok", "error", "denied", "interrupted", "unknown"].includes(op.status) &&
          number(op.offset) && op.input && typeof op.output === "string");
        seen.add(op.id);
      }
    }
    ids.add(r.uuid);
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
    ensure(!d.locked && !last.restored && !d.remoteText && last.role === "user" && a.turn === last.uuid && uuid.test(a.id) && number(a.expires) &&
      typeof a.path === "string" && op?.status === "pending" && op.name === a.name &&
      JSON.stringify(a.input) === JSON.stringify(op.input));
  }
  return d;
}

export function projection(d) {
  const rows = [], history = [];
  if (d.omitted) rows.push({ kind: "note", key: "earlier", text: d.omitted + " earlier turns outside this preview" });
  for (const { uuid: key, role, at, text, answer, status, ended, tools, images = [] } of d.turns) {
    if (role === "user") {
      rows.push({ kind: "user", key, text, images, at });
      history.push(images.length ? { text, images } : text);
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
    for (const tool of tools ?? []) {
      prose(Math.max(start, tool.offset), tool.id, tool.at);
      const step = sdkToolStep(tool, key);
      if (step) rows.push({ kind: "turn", key: key + "-tool-" + tool.id, items: [step], started: tool.at, running: tool.status === "running" });
    }
    prose(answer.length, "", ended ?? at);
    if (status === "running" && !answer && !tools?.length) rows.push({ kind: "turn", key: key + "-live", items: [], running: true, started: at });
    const note = { interrupted: "Interrupted", error: "Request failed", unknown: "Outcome unknown · no automatic retry" }[status];
    if (note) rows.push({ kind: "note", key: key + "-status", text: note });
  }
  return { rows, history };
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

function queueTarget(d, type, id) {
  if (!Array.isArray(d.queue)) return false;
  // A locked worker may release unsent drafts, but can never run them.
  if (type === "remove") return d.queue.some(item => item.uuid === id);
  if (d.locked) return false;
  if (type === "resume") return d.queuePaused && d.queue[0]?.uuid === id && ["done", "idle"].includes(d.state);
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
  ensure(d.session === req.session && d.sequence + 1 === req.sequence && (!d.locked || req.type === "remove") && current());
  const busy = d.state === "working" || d.state === "blocked";
  if (req.type === "send") ensure(!busy && !d.queue?.length);
  else if (["queue", "resume", "remove"].includes(req.type)) ensure(queueTarget(d, req.type, req.uuid));
  else {
    ensure(busy && d.turns.at(-1)?.uuid === req.uuid);
    if (req.type !== "stop") ensure(req.type === "decide" && d.approval?.id === req.approval &&
      d.approval.toolId === req.toolId && d.approval.expires > Date.now() && typeof req.allow === "boolean");
  }
  const file = stem(dir, req.address, req.pid) + "-" + d.session + "-" + req.sequence + ".request";
  await io.write(file, JSON.stringify(req), null);
}
