// Console ordering is independent of the agent's transcript format.
// The native view renders a bounded page of real controls so each step can
// receive a click and each selectable TextView can identify its own source.
export const PAGE = 48;

// Compare adjacent source records, not visible items: hiding a tool must never
// turn two separate model switches into one. Keep all originals for expansion.
function sameModel(a, b) {
  if (a?.kind !== "command" || a.name !== "/model" || b.name !== "/model" || a.args !== b.args ||
      a.skill || b.skill || a.error !== b.error) return false;
  const x = a.output, y = b.output;
  return x === y || (x != null && y != null && typeof x === "object" && typeof y === "object" &&
    x.text === y.text && x.md === y.md && x.error === y.error);
}

export function ledger(rows, { folded, quiet, blockedId, knownTurn } = {}) {
  const out = [];
  let count = 0, n = 0, hidden = false, successes = null;
  if (knownTurn) {
    let preceding = 0;
    for (const r of rows) {
      if (r.kind !== "user") continue;
      if (r.key === knownTurn.key) { count = Math.max(0, knownTurn.n - preceding - 1); break; }
      preceding++;
    }
  }
  // A report changes who is speaking without ending the numbered turn.
  // Only visible rows participate in the rail.
  const add = (item, role = "assistant") => {
    const prev = out.at(-1);
    const first = role === "assistant" && prev?.role !== "assistant";
    const connectUp = n > 0 && prev?.n === n;
    if (connectUp) prev.connectDown = true;
    // Keep the prompt identity when pagination clips the visible rail.
    const turnKey = role === "user" ? item.r.key : connectUp ? prev.turnKey : null;
    out.push({ ...item, role, n, turnKey, first, connectUp, connectDown: false });
    successes = null;
  };

  for (const [index, r] of rows.entries()) {
    if (r.kind === "user") {
      n = ++count;
      hidden = !!folded?.has(r.key);
      add({ key: "user|" + r.key, kind: "user", r, hidden }, "user");
      continue;
    }
    const independent = ["divider", "command", "bash", "pending"].includes(r.kind);
    if (independent) {
      hidden = false;
      n = 0;
    }
    if (hidden) continue;
    if (independent || r.kind === "hc") {
      if (r.kind === "command" && sameModel(rows[index - 1], r)) {
        out.at(-1).records.push(r);
      } else {
        const event = { key: r.kind + "|" + r.key, kind: r.kind, r };
        if (r.kind === "command") event.records = [r];
        add(event, "event");
      }
      continue;
    }
    if (r.kind === "turn") {
      let visible = false;
      for (const step of r.items) {
        if (step.kind === "text") {
          if (!step.text?.trim()) continue;
          add({ key: "step|" + step.key, kind: "md", r, md: step.text, step: true });
          visible = true;
        } else if (!quiet) {
          for (const tool of step.tools ?? (step.tool ? [step.tool] : [])) {
            if (blockedId && tool.id === blockedId) { successes = null; continue; }
            visible = true;
            if (tool.status === "ok" && successes) {
              successes.push(tool);
            } else {
              const tools = [tool];
              add({ key: "ops|" + tool.id, kind: "ops", r, tools, pageSize: 10 });
              if (tool.status === "ok") successes = tools;
            }
          }
        }
      }
      if (!quiet && !visible && r.running && !blockedId) add({ key: "working|" + r.key, kind: "working", r });
    } else if (r.kind === "reply") {
      const parts = r.parts?.length ? r.parts : [{ md: r.text }];
      parts.forEach((p, i) => {
        if (p.code == null && !p.md?.trim()) return;
        const kind = p.code != null ? "code" : "md";
        add({ key: kind + "|" + r.key + ":" + i, kind, r, p, i, md: p.md });
      });
    } else add({ key: r.kind + "|" + r.key, kind: r.kind, r });
    if (r.interrupted) add({ key: "stop|" + r.key, kind: "note", r: { text: "Interrupted" } });
  }
  return out;
}

// Anchor older pages by identity. New results should not shift the slice.
export function pageOf(items, anchor, limit = PAGE, continuous = false) {
  const before = anchor?.before, around = anchor?.around;
  const target = around ?? before ?? anchor;
  let i = target == null ? -1 : items.findIndex(x => x.key === target);
  // Prepending older log records can merge the first tool group or command.
  // The previous head is still part of that row, under a different key.
  if (i < 0 && target?.startsWith("command|"))
    i = items.findIndex(x => x.records?.some(r => "command|" + r.key === target));
  if (i < 0 && target?.startsWith("ops|"))
    i = items.findIndex(x => x.tools?.some(tool => "ops|" + tool.id === target));
  if (i < 0 && anchor?.fallback) i = items.findIndex(x => x.key === anchor.fallback);
  // Reading windows overlap by half a page. Near either end use spare space
  // for the opposite direction instead of stranding the match at an edge.
  const from = around == null ? i : Math.max(0, Math.min(i - Math.floor(limit / 2), items.length - limit));
  const end = i < 0 ? items.length : Math.min(items.length, before && i > 0 ? i : from + limit);
  const start = i < 0 || before || continuous ? Math.max(0, end - limit) : from;
  // A clipped page must still say who is speaking. Never mutate the full ledger:
  // the same row can be in the middle of a turn when the user returns.
  const rows = items.slice(start, end);
  const head = rows[0];
  if (!continuous && (head?.role === "assistant" || head?.connectUp))
    rows[0] = { ...head, first: head.role === "assistant", connectUp: false };
  if (!continuous && rows.at(-1)?.connectDown) rows[rows.length - 1] = { ...rows.at(-1), connectDown: false };
  return {
    start, rows,
    previous: start ? { before: items[start].key } : null,
    next: items[end]?.key ?? null,
  };
}

export function quoted(source, text) {
  // Prefix every line, even a line starting with a command or agent envelope.
  const label = String(source).replace(/[\r\n]/g, " ");
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  return `> ${label}\n${lines.map(line => "> " + line).join("\n")}\n\n`;
}

export function outputOf(tool) {
  if (tool.kind === "edit" && tool.status !== "error" && tool.status !== "denied" && tool.diff?.lines?.length) return tool.diff;
  return tool.output ?? { lines: [], total: 0 };
}

export function failureLine(tool) {
  const lines = tool.output?.lines ?? [];
  return lines.find(l => l.trim() && !/^Exit code \d+\s*$/i.test(l.trim()))?.trim().slice(0, 300)
    || lines[0] || "Tool failed";
}
