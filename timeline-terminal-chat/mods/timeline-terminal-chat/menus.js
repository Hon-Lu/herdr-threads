// Chat mode: the / and @ menus' rows, for any agent's command list (a catalog: { commands })
// and the folder's files. No imports, so `node tests/console-provider.test.mjs` can load it.

/**
 * An exact name wins over aliases and partial matches. Otherwise commands precede skills; a name that starts
 * with the query before one that only contains it, then by name. `limit` rows at most.
 */
export function menuItems(catalog, query, limit = 50, { inline = false } = {}) {
  const q = String(query ?? "").toLowerCase();
  // Mid-sentence only skills do anything (Claude Code runs a command only at the start; an MCP
  // prompt too): the rest isn't offered there.
  const usable = (c) => !inline || (c.skill && c.source !== "MCP");
  const score = (c) => {
    const names = [c.name, ...(c.aliases ?? [])].map((x) => x.toLowerCase());
    const bare = names.map((x) => x.split(":").pop());
    if (!q) return 3;
    if (names.some((x) => x === q) || bare.some((x) => x === q)) return 0;
    if (names.some((x) => x.startsWith(q)) || bare.some((x) => x.startsWith(q))) return 1;
    if (names.some((x) => x.includes(q))) return 2;
    if (c.description.toLowerCase().includes(q)) return 4;
    return -1;
  };
  return (catalog?.commands ?? []).filter(usable)
    .map((c) => ({ c, s: score(c) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => Number(b.c.name.toLowerCase() === q) - Number(a.c.name.toLowerCase() === q) ||
      Number(b.s === 0) - Number(a.s === 0) || Number(a.s > 3) - Number(b.s > 3) ||
      Number(a.c.skill) - Number(b.c.skill) || a.s - b.s || a.c.name.localeCompare(b.c.name))
    .slice(0, limit)
    .map((x) => (x.s > 3 ? { ...x.c, loose: true } : x.c));
}

/** What the composer's text means for the menus: the / menu while it is one line starting with
 *  "/" (and no space yet), or (`inline`, skills only) while the word at the end starts with "/"
 *  after a space or line break, as @ does; the @ menu while the word at the end starts with "@".
 *  A / inside a word (https://, C:/, a/b) is no menu. */
export function menuOf(text) {
  const s = String(text ?? "");
  const slash = /^\/([^\s/]*)$/.exec(s);
  if (slash) return { kind: "slash", query: slash[1] };
  const mid = /\s\/([^\s/]*)$/.exec(s);
  if (mid) return { kind: "slash", query: mid[1], start: s.length - mid[1].length - 1, inline: true };
  const at = /(^|\s)@([^\s@]*)$/.exec(s);
  if (at) return { kind: "at", query: at[2], start: s.length - at[2].length - 1 };
  return null;
}

/** Files for the @ menu: paths (relative to the folder, "/" separators) that match the query,
 *  file names first, then by length. */
export function fileItems(paths, query, limit = 40) {
  const q = String(query ?? "").toLowerCase();
  const out = [];
  for (const p of paths ?? []) {
    const lower = p.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    const s = !q ? 2 : base.startsWith(q) ? 0 : base.includes(q) ? 1 : lower.includes(q) ? 2 : -1;
    if (s >= 0) out.push({ p, s });
  }
  return out.sort((a, b) => a.s - b.s || a.p.length - b.p.length || a.p.localeCompare(b.p)).slice(0, limit).map((x) => x.p);
}

/** What the empty box says in each state of the chat, for agent `name` (main.js placeholderNow). */
export function placeholders(name) {
  return {
    idle: `Ask ${name} or press ↑ for history`,
    compactWorking: "Queue a message",
    compactSteer: "Steer now",
    compactAsk: "Your answer",
    compactPermission: "Decline with feedback",
    compactPlan: "Request changes",
    working: `Send now or queue for ${name}’s next turn`,
    steer: `Steer ${name} · it reads this at its next step`,
    ask: "Type your own answer, or send nothing to use the selected option",
    permission: `Send a message to decline and tell ${name} what to do instead`,
    plan: "Send a message to keep planning and say what to change",
  };
}

/** Claude Code's permission modes, in its Shift+Tab order, each with what it does. */
export const MODE_LIST = [
  { value: "default", label: "Ask first", description: "Asks before each action" },
  { value: "acceptEdits", label: "Accept edits", description: "Edits files without asking; commands still ask" },
  { value: "plan", label: "Plan", description: "Plans only, changes nothing" },
  { value: "auto", label: "Auto", description: "Decides for itself what needs asking" },
  { value: "bypassPermissions", label: "Full access", description: "Never asks" },
];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Keep the effort dots and hit targets aligned at any popup width. */
export const stepX = (i, n, width) => Math.round(width * (n <= 1 ? 0.5 : 0.12 + 0.76 * i / (n - 1)));
export function stepAt(x, n, width) {
  if (!Number.isFinite(x) || !(width > 0) || n < 1) return -1;
  let best = 0;
  for (let i = 1; i < n; i++) {
    if (Math.abs(x - stepX(i, n, width)) < Math.abs(x - stepX(best, n, width))) best = i;
  }
  return best;
}

const MODEL_ID = /^claude-(?:opus|sonnet|haiku|fable)-\d+(?:-\d+){0,2}(?:\[1m\])?$/;
const ALIAS = /^(?:default|opus|sonnet|haiku|fable)$/;

/** Use command results, never a request or an error as evidence of a switch.
 *  The last assistant response can be older than a successful /model command. */
export function modelReceipts(rows, records, prepended = 0) {
  let model = null, effort = null, modelKey = null, effortKey = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    // History prepended after the initial read is never a new switch.
    if (row.recordIndex < prepended) break;
    if (row.kind !== "command" || row.error || row.skill) continue;
    if (row.name !== "/model" && row.name !== "/effort") continue;
    const text = (row.output?.text ?? row.output?.md ?? "").trim();
    if (row.name === "/model") {
      const match = /^Set model to [\x60'"]?((?:Opus|Sonnet|Haiku|Fable)(?: \d+(?:\.\d+)?)?)\b/.exec(text);
      if (!match) continue;
      modelKey = row.key;
      const last = records.findLastIndex(r => r.type === "assistant" && !r.isSidechain &&
        r.message?.model && r.message.model !== "<synthetic>");
      if (last < row.recordIndex) model = match[1];
      break; // An effort from the previous model may not apply here.
    }
    if (!effort && row.name === "/effort") {
      effort = /^Set effort (?:level )?to [\x60'"]?(low|medium|high|xhigh|max)\b/.exec(text)?.[1] ?? null;
      if (effort) effortKey = row.key;
    }
  }
  return { model, effort, modelKey, effortKey };
}

/** Aliases are always available locally. Add recent exact IDs from this session
 *  only, excluding sub-agents, synthetic records and arbitrary transcript text. */
export function modelChoices(catalog, records, labelOf, model, effort) {
  const items = [];
  for (const x of catalog?.models ?? []) {
    if (typeof x.value !== "string" || !(ALIAS.test(x.value) || MODEL_ID.test(x.value)) || items.some(i => i.value === x.value)) continue;
    items.push({ ...x, current: false });
  }
  const family = model?.split(" ")[0]?.toLowerCase();
  for (let i = records.length - 1, added = 0; i >= 0 && added < 4; i--) {
    const r = records[i], value = r.message?.model;
    if (r.type !== "assistant" || r.isSidechain || typeof value !== "string" || !MODEL_ID.test(value)) continue;
    const label = labelOf(value);
    if (items.some(x => x.value === value || x.label === label || (label === model && x.value === family))) continue;
    items.push({ value, label, observed: true });
    added++;
  }
  const active = items.find(x => x.value !== "default" && (x.label === model || labelOf(x.value) === model ||
    (model && x.description?.startsWith(model + " ")))) ?? items.find(x => x.value === family);
  if (active) active.current = true;
  const standard = active?.efforts?.length ? active.efforts : (family === "fable" || effort) ? EFFORTS.slice(0, 3) : [];
  const efforts = EFFORTS.filter(level => standard.includes(level) || level === effort);
  return { items, at: items.findIndex(x => x.current), model, efforts, effort, eff: efforts.indexOf(effort) };
}
