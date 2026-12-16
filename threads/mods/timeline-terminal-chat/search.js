// Search the displayed conversation, including collapsed turns and tool details.
// No raw JSON metadata, queued messages, hidden reasoning or terminal scrollback.
import { outputOf } from "./ledger.js";
import { imageParts } from "./content.js";

// A double underscore can delimit strong text at a word boundary. Keep
// intraword runs (API__TOKEN), unpaired markers and code spans literal.
function underscorePairs(source, token) {
  const open = [], pairs = new Set();
  let code = 0, previous = 0;
  for (const m of source.matchAll(token)) {
    if (m[0][0] === "`" && (!code || code === m[0].length)) code = code ? 0 : m[0].length;
    if (code || m[0] !== "__") continue;
    // Two UTF-16 units on each side include supplementary punctuation.
    const i = m.index, left = source.slice(Math.max(0, i - 2), i), right = source.slice(i + 2, i + 4);
    if (open.length && /\n[ \t\r]*\n/.test(source.slice(previous, i))) open.length = 0;
    previous = i + 2;
    if (open.length && /\S$/.test(left) && (!right || /^[\s\p{P}\p{S}]/u.test(right))) {
      pairs.add(open.pop());
      pairs.add(i);
    } else if (/^\S/.test(right) && (!left || /[\s\p{P}\p{S}]$/u.test(left))) open.push(i);
  }
  return pairs;
}

// Indices are UTF-16 units throughout, the same units TextView accepts.
// The visible text of a literal block differs from its escaped Markdown.
// Keep source boundaries while skipping escapes, markup and link destinations.
function projection(source, mode) {
  if (!mode) return { text: source };
  const starts = [], ends = [];
  const html = mode === "inline", prose = mode !== "literal";
  let text = "", code = 0;
  const token = /<mark color="#18181b01">|<\/mark>|\\[\\`*_{}\[\]<>()#+.!|~$=:&^>-]|&(?:lt|gt|amp);|`+|\*\*|__|\]\([^)\n]*\)|\[(?=[^\]\n]*\]\()|\u00a0|  \n/g;
  const pairs = prose && source.includes("__") ? underscorePairs(source, token) : null;
  const append = (s, first, last) => {
    text += s; starts.push(first); ends.push(last);
  };
  let at = 0;
  for (const m of source.matchAll(token)) {
    let val = m[0];
    const start = m.index, end = start + val.length;
    for (; at < start; at++) append(source[at], at, at + 1);
    if (val === "\u00a0") val = " ";
    else if (val === "  \n") val = "\n";
    else if (html && val.startsWith("<")) val = "";
    else if (html && val.startsWith("&")) val = val === "&amp;" ? "&" : val === "&lt;" ? "<" : ">";
    else if (prose && val[0] === "`" && (!code || code === val.length)) {
      code = code ? 0 : val.length; val = "";
    } else if (!code && val[0] === "\\") val = val[1];
    else if (prose && !code && (val === "**" || pairs?.has(start) || val[0] === "[" || val[0] === "]")) val = "";
    if (val.length === 1) append(val, start, end);
    else if (val) for (let i = start; i < end; i++) append(source[i], i, i + 1);
    at = end;
  }
  if (at === 0) return { text: source };
  for (; at < source.length; at++) append(source[at], at, at + 1);
  return { text, starts, ends };
}

// Literal, non-overlapping occurrences. Escaping the complete query also
// avoids the offset drift of lowercasing strings such as "İ" before a hit.
function matcher(query) {
  // Engines impose a size limit on compiled expressions. Pasted text can be longer.
  if (query.length > 16000) {
    // Unicode lowercasing can expand dotted I into two UTF-16 units.
    const fold = s => s.split("İ").map(part => part.toLowerCase()).join("İ");
    const term = fold(query);
    return { *[Symbol.matchAll](text) {
      const folded = fold(text);
      for (let at = 0; (at = folded.indexOf(term, at)) !== -1; at += term.length)
        yield { index: at, 0: text.slice(at, at + term.length) };
    } };
  }
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

export function matchRanges(source, query, mode) {
  if (!query || !source || query.length > source.length) return [];
  // Literal tools can have hundreds of aligned lines. Decode only the
  // escaped runs and walk the offset deltas once, without building two
  // arrays and concatenating the entire log one character at a time.
  if (mode === "literal") {
    const moves = [];
    let removed = 0;
    const text = source.replace(/\\[\\`*_{}\[\]<>()#+.!|~$=:&^>-]|\u00a0|  \n/g, (s, i) => {
      if (s === "\u00a0") return " ";
      const after = i + 1 - removed;
      removed += s.length - 1;
      moves.push({ after, removed });
      return s.at(-1);
    });
    let next = 0, delta = 0;
    const pos = i => {
      while (next < moves.length && moves[next].after <= i) delta = moves[next++].removed;
      return i + delta;
    };
    return Array.from(text.matchAll(matcher(query)), m => ({ start: pos(m.index), end: pos(m.index + m[0].length) }));
  }
  const { text, starts, ends } = projection(source, mode);
  const ranges = [];
  for (const m of text.matchAll(matcher(query))) {
    const a = m.index, b = a + m[0].length;
    ranges.push({ start: starts ? starts[a] : a, end: ends ? ends[b - 1] : b });
  }
  return ranges;
}

export const activeMark = "#2669ab", otherMark = "#28515c";
export function highlightMatches(el, source, mode, search, key, field, tool, skip = 0) {
  if (!search?.query || typeof el.highlight_range !== "function") return el;
  const hit = search.hits[search.at];
  const current = hit && hit.key === key && hit.field === field && hit.tool === tool ? hit.index - skip : -1;
  const regions = matchRanges(source, search.query, mode);
  for (let i = 0; i < regions.length; i++) {
    const { start, end } = regions[i];
    el.highlight_range(start, end, i === current ? activeMark : otherMark);
  }
  return el;
}

export function toolFields(tool, provider) {
  const x = tool.input ?? {};
  const name = String(tool.name ?? tool.verb ?? "Tool").replace(/^mcp__/, "").split("__").pop();
  const description = String(tool.target || x.description || x.query || x.command || "").split("\n")[0];
  const title = String(x.command ?? x.code ?? x.file_path ?? tool.target ?? tool.name ?? "");
  let output = outputOf(tool).lines?.join("\n") ?? "";
  if (tool.kind === "ask" && provider) {
    const answers = provider.askAnswers(tool) ?? {};
    output = provider.askQuestions(tool).map(q => q.question + " → " + (answers[q.question] ?? "—")).join("\n");
  } else if (tool.kind === "plan") output = x.plan ?? output;
  else if (tool.kind === "agent") output = [x.prompt, output].filter(Boolean).join("\n\n");
  else if (!output && !x.command && !x.file_path && !x.code) output = JSON.stringify(x, null, 2);
  return { name, description, title, output };
}

function fields(it, tool, provider) {
  const { r, kind } = it;
  if (tool) {
    const { name, description, title, output } = toolFields(tool, provider);
    return { name, description: title === description ? "" : description, title, output };
  }
  if (kind === "md") return { body: projection(it.md ?? "", "markdown").text };
  if (kind === "code") return { code: it.p.code };
  if (kind === "command" || kind === "bash") {
    const title = r.command ?? [r.name, r.args].filter(Boolean).join(" ");
    const parts = { title };
    for (const [i, rec] of (it.records ?? [r]).entries())
      parts["out" + i] = rec.output?.md ?? rec.output?.text ?? rec.output?.lines?.join("\n");
    return parts;
  }
  if (kind === "user" && r.images?.length)
    return Object.fromEntries(imageParts(r.text, r.images.length).map((p, i) => ["body" + i, p.text]));
  if (kind === "user") return { body0: r.text };
  if (kind === "hc") return { out0: r.text };
  if (kind === "note" || kind === "divider") return { body: r.text };
  return {};
}

export function findEntries(items, query, provider) {
  const hits = [], term = query.trim();
  if (!term) return hits;
  let pattern;
  for (const it of items) {
    const add = (tool, slot) => {
      let occurrence = 0;
      for (const [field, text] of Object.entries(fields(it, tool, provider))) {
        if (typeof text !== "string" || term.length > text.length) continue;
        pattern ??= matcher(term);
        // A single letter in a long conversation may have hundreds of thousands
        // of hits. Share field metadata, and retain only offsets per occurrence.
        let group, index = 0;
        for (const m of text.matchAll(pattern)) {
          group ??= { key: it.key, n: it.n, turnKey: it.turnKey, kind: it.kind,
            codeKey: it.kind === "code" ? "mmd:" + it.r.key + ":" + it.i : null,
            tool: tool?.id, start: tool ? slot - slot % it.pageSize : null, field,
            get match() { return text.slice(this.offset, this.offset + Math.min(term.length, 96)); } };
          const hit = Object.create(group);
          hit.offset = m.index;
          hit.ratio = m.index / text.length;
          hit.index = index++;
          hit.occurrence = occurrence++;
          hits.push(hit);
        }
      }
    };
    if (it.kind === "ops") it.tools.forEach(add);
    else add();
  }
  return hits;
}

// Isolate expansion, paging and folding from the original reading position.
export function revealEntry(previous, hit) {
  const open = new Set(previous.open), folded = new Set(previous.folded), fileGroups = new Map(previous.fileGroups);
  folded.delete(hit.turnKey);
  if (hit.tool != null) {
    // Jump directly to a window around the hit, even if the live tool
    // was fully expanded. Esc restores the exact live expansion.
    if (hit.field === "output") open.delete("output|" + hit.tool);
    open.add(hit.tool);
    open.add(hit.key);
    fileGroups.set(hit.key, hit.start);
  } else if (hit.codeKey) open.add(hit.codeKey);
  else if (["command", "bash", "hc"].includes(hit.kind)) open.add(hit.key);
  return { folded, open, fileGroups, quiet: hit.tool == null && previous.quiet,
    pageAnchor: { around: hit.key }, pinned: false };
}
