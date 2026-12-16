// TextView can set a foreground on the entire Markdown run. A nearly transparent
// mark gives prose the native contrasting ink while leaving code in that
// foreground. Keep one selectable document and keep the original source
// separate for copy/quote. Only the two constant tags below may reach HTML.
const OPEN = '<mark color="#18181b01">';
const CLOSE = "</mark>";
function marked(s) {
  const body = s.trim();
  if (!body) return s;
  const i = s.indexOf(body);
  return s.slice(0, i) + OPEN + body + CLOSE + s.slice(i + body.length);
}

// Preserve the prompt as one selectable literal document. Escape the whole
// message once, including indentation and hard breaks. Only our own constant
// tags are ever allowed to switch raw HTML on.
export function skillInk(text, marks, plainMd) {
  const boundary = "\uE000";
  if (!marks.length || text.length > 65536 || text.includes("<") || text.includes(boundary)) return null;
  const parts = [];
  let offset = 0;
  for (const { start, end } of marks) {
    parts.push(text.slice(offset, start), text.slice(start, end));
    offset = end;
  }
  parts.push(text.slice(offset));
  return plainMd(parts.join(boundary)).split(boundary)
    .map((part, i) => i % 2 ? part : part.split("\n").map(marked).join("\n")).join("");
}

function prose(s) {
  // Leave table pipes and the link/formatting syntax in the Markdown parser.
  return s.split(/((?<!\\)\|)/g).map(t => {
    if (t === "|") return t;
    // A mark that starts at the first character of a native link wins
    // over its blue ink. Leave leading file links outside the mark.
    const links = /^(?:\s*\[[^[\]\n]+\]\(acref:[a-z0-9]+:\d+\))+/.exec(t)?.[0] ?? "";
    return links + marked(t.slice(links.length));
  }).join("");
}

// Code is literal, including embedded punctuation, links and markup. Convert
// HTML delimiters only after isolating the code. Never inject HTML from a log.
function literal(body) {
  if (body.startsWith(" ") && body.endsWith(" ") && body.trim()) body = body.slice(1, -1);
  return body.replace(/[\\`*_{}[\]()#+.!|~$=:^]/g, "\\$&")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Returns null for ordinary Markdown and ambiguous constructs. Those still
// go to the default raw_html(false) renderer (including incomplete streams).
export function inlineInk(source) {
  if (!source.includes("`") || source.length > 65536) return null;
  const result = [];
  let count = 0;
  for (const line of source.split("\n")) {
    if (/^(\s*$|[\s:|=-]+$| *([-*_] *){3,}$)/.test(line)) {
      result.push(line);
      continue;
    }
    if (/^(?: {4}|\t| {0,3}(?:`{3,}|~{3,}|\[[^\]]+\]:))/.test(line)) return null;
    const head = /^(?: {0,3}>[ \t]?)* {0,3}(?:(?:#{1,6}|[-+*]|\d+[.)])[ \t]+)?/.exec(line)[0];
    let pos = head.length, out = head;
    const ticks = /\\.|`+/g;
    ticks.lastIndex = pos;
    let start;
    while ((start = ticks.exec(line))) {
      if (start[0][0] === "\\") continue;
      const before = line.slice(pos, start.index);
      // An inline link destination or a code label inside a link needs the
      // original parser. A quote or heading in the code itself stays literal.
      if (before.includes("<") || before.lastIndexOf("](") > before.lastIndexOf(")") ||
          before.lastIndexOf("[") > before.lastIndexOf("]")) return null;
      const begin = ticks.lastIndex;
      const closing = /`+/g;
      closing.lastIndex = begin;
      let end;
      do { end = closing.exec(line); } while (end && end[0].length !== start[0].length);
      if (!end || ++count > 256) return null;
      out += prose(before) + literal(line.slice(begin, end.index));
      pos = ticks.lastIndex = closing.lastIndex;
    }
    const tail = line.slice(pos);
    if (tail.includes("<")) return null;
    const rest = tail.trimEnd();
    result.push(out + prose(rest) + tail.slice(rest.length));
  }
  if (!count) return null;
  const md = result.join("\n");
  return md.replaceAll(OPEN, "").replaceAll(CLOSE, "").includes("<") ? null : md;
}
