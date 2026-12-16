// One scroll surface, one selectable text document per command or result.
import { matchRanges } from "./search.js";
import { skillInk } from "./inline.js";
import { plainMd } from "./rich.js";

const PREVIEW = 80;
export function outputPage(raw, output, full, hit, query) {
  const lines = raw ? raw.split("\n") : [], count = lines.length;
  const omitted = Math.max(0, (output.total || 0) - (output.lines?.length || 0));
  const line = hit ? raw.slice(0, hit.offset).split("\n").length - 1 : 0;
  const start = !full && line >= PREVIEW ? Math.min(line - 20, count - PREVIEW) : 0;
  const end = full ? count : Math.min(count, start + PREVIEW);
  const excerpt = lines.slice(start, end).join("\n");
  const skip = start && query ? matchRanges(lines.slice(0, start).join("\n"), query).length : 0;
  const remaining = count - (end - start);
  const notes = [];
  if (count > PREVIEW) notes.push(`${start + 1}–${end} / ${count}${omitted ? " kept" : ""}`);
  if (omitted) notes.push(`${omitted} ${omitted === 1 ? "line" : "lines"} not kept`);
  if (output.shortened) notes.push(`${output.shortened} ${output.shortened === 1 ? "line" : "lines"} shortened`);
  const button = count <= PREVIEW ? "" : full ? "Show less" : `Show ${remaining} more ${remaining === 1 ? "line" : "lines"}`;
  // Quoting is a draft operation. Never insert a whole expanded log by accident.
  const first = Math.max(start, line - 3);
  const sample = lines.slice(first, Math.min(end, first + 12)).join("\n");
  const quote = sample.length <= 1600 ? sample : sample.slice(0, 1600).replace(/[\uD800-\uDBFF]$/, "") + "…";
  const range = count ? `${first + 1}–${first + quote.split("\n").length}` : "";
  return { count, visible: end - start, excerpt, quote, range, button, note: notes.join(" · "), skip, start,
    ratio: (line - start + 1) / (end - start + 1), limited: !!(omitted || output.shortened) };
}

// Small, conservative accents. Leave ordinary logs, hyperlinks, errors and
// large output in the normal literal TextView. Never run user-supplied HTML.
const tokens = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?:[a-zA-Z]:[\\/]|\.{0,2}\/)[^\s"';,]+|\b(?:const|let|function|async|await|class|def|return|import|export|from|if|else|for|true|false|null)\b/g;
export function toolInk(text, command = false) {
  if (!text || text.length > 12000 || /[<>\uE000]|https?:\/\/|www\./i.test(text)) return null;
  if (!command && !/(?:^|\n)\s*(?:[+\- ]{0,3}(?:const |let |class |def |import |export |return |function |async |if\s*\()|[{\[]\s*"|"\w+"\s*:)/.test(text)) return null;
  const spans = [];
  if (command) {
    const item = /^\$\s+([^\s"']+)/.exec(text);
    if (item) spans.push({ start: item[0].length - item[1].length, end: item[0].length });
  }
  for (const m of text.matchAll(tokens)) {
    if (m.index < (spans.at(-1)?.end ?? 0)) continue;
    if (spans.length >= 160) return null;
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return skillInk(text, spans, plainMd);
}
