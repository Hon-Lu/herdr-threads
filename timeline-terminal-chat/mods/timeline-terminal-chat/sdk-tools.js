// An SDK decision belongs to this exact request. Never interpret a key, a
// draft, terminal text or a label in the requested file as a decision.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { icon } from "./ui.js";
import { C, MONO, TS, lh } from "./timeline.js";
import { LOOK } from "./look.js";

const fields = {
  Read: ["file_path", "offset", "limit"],
  Write: ["file_path", "content"],
  Edit: ["file_path", "old_string", "new_string", "replace_all"],
  Bash: ["command", "description", "timeout", "run_in_background"],
};

// Unknown options must not become an invisible part of an approval. The
// worker independently validates the original arguments before it executes.
function reviewable({ name, input, path }) {
  if (!Object.hasOwn(fields, name) || !path || typeof path !== "string" || !input ||
      !Object.keys(input).every(key => fields[name].includes(key))) return false;
  if (name === "Bash") {
    const { command, timeout, description, run_in_background } = input;
    return ["pwd", "ls", "ls -1"].includes(command) && (run_in_background === undefined || run_in_background === false) &&
      (timeout === undefined || (Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 30000)) &&
      (description === undefined || (typeof description === "string" && description.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(description)));
  }
  if (!input.file_path || typeof input.file_path !== "string") return false;
  if (name === "Read") return (input.offset === undefined || Number.isSafeInteger(input.offset)) &&
    (input.limit === undefined || Number.isSafeInteger(input.limit));
  if (name === "Write") return typeof input.content === "string";
  return !!input.old_string && typeof input.old_string === "string" && typeof input.new_string === "string" &&
    (input.replace_all === undefined || typeof input.replace_all === "boolean");
}

// Paths and proposed contents are untrusted. Keep literal text, including
// blank lines and indentation, outside Markdown, syntax highlighting and links.
function literal(text, color) {
  return div().min_w(0).whitespace_normal().font_family(MONO())
    .text_size(TS.meta()).line_height(lh(20)).text_color(color).child(text);
}

function strip(mark, text, fg, bg, ink, pad) {
  return h_flex().w_full().flex_none().items_start().px(pad).gap(8).bg(bg)
    .child(div().w(12).flex_none().font_family(MONO()).font_weight(600).text_color(ink)
      .text_size(TS.meta()).line_height(lh(20)).when(!!mark, m => m.child(mark)))
    .child(literal(text || " ", fg).flex_1());
}

// The SDK supplies fragments, not file line numbers. Compare whole lines with
// their terminators. Shared prefix/suffix lines remain visible as context.
const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
function changes(input, pad, t) {
  const creating = input.content !== undefined;
  const before = input.old_string ?? "", after = creating ? input.content : input.new_string;
  const a = lines(before), b = lines(after);
  let front = 0, tail = 0;
  const common = Math.min(a.length, b.length);
  while (front < common && a[front] === b[front]) front++;
  while (tail < common - front && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  const body = v_flex().w_full().flex_none().rounded(6).overflow_hidden().bg(C.code);
  const group = (rows, sign, fg, bg, ink) => {
    if (!rows.length) return;
    const block = v_flex().w_full().flex_none().py(3).bg(bg);
    // Bound native element count even for a file of thousands of blank lines.
    const chunks = rows.length > 96 ? [rows.join("")] : rows;
    for (const line of chunks) block.child(strip(sign, line.replace(/\r?\n$/, ""), fg, "#00000000", ink, pad));
    body.child(block);
  };
  const context = rows => group(rows, "", C.diffFg, C.code, t.muted);
  context(a.slice(0, front));
  group(a.slice(front, a.length - tail), "−", "#f4cdcd", "#301f24", "#fa898c");
  group(b.slice(front, b.length - tail), "+", "#cdf4e3", "#142b24", "#54d9a3");
  if (tail) context(a.slice(a.length - tail));
  let note = "";
  if (!after) note = creating ? "Empty file" : "Delete matching text";
  else if (!creating && before.endsWith("\n") !== after.endsWith("\n"))
    note = after.endsWith("\n") ? "Final newline added" : "Final newline removed";
  const ending = s => s.includes("\r\n") ? (/(^|[^\r])\n/.test(s) ? "Mixed" : "CRLF") : s.includes("\n") ? "LF" : "";
  const oldEol = ending(before), newEol = ending(after);
  if (oldEol && newEol && oldEol !== newEol) note = [oldEol + " → " + newEol, note].filter(Boolean).join(" · ");
  if (note) body.child(div().px(pad).py(3).text_size(TS.tiny()).text_color(t.muted).child(note));
  return body;
}

function summary(view, name, input) {
  if (name === "Bash") return input.timeout ? input.timeout + " ms" : "";
  if (name === "Edit") return input.replace_all ? "Replace all matches" : "Replace once";
  if (name === "Write") {
    const n = lines(input.content).length;
    if (!n) return "";
    return n + (n === 1 ? " line" : " lines") + (input.content.endsWith("\n") ? "   ·   Ends with newline" : "");
  }
  return "Share with " + view.p.name + " · Offset " + (input.offset ?? "default") +
    (input.limit != null ? " · Limit " + input.limit : " · Default limit");
}

function fileReview({ name, path, input }, title, scope, t, w) {
  const details = () => div().text_size(TS.meta()).line_height(lh(19)).text_color("#b3b5c0").child(scope);
  const heading = h_flex().w_full().flex_none().items_center().flex_wrap().gap(7)
    .child(icon(name === "Edit" ? "pencil" : "file-text", 15, "#e6ba75"))
    .child(div().flex_none().font_weight(600).text_size(TS.ui()).line_height(lh(19)).text_color("#e6e7ea").child(title))
    .child(literal(path.split(/[\\/]/).at(-1), "#e6e7ea").text_size(TS.ui()).font_weight(600))
    .when(!!scope && w >= 520, h => h.child(div().flex_1()).child(details()));
  return v_flex().w_full().flex_none().min_w(0).border_l_2().border_color("#b9945d").pl(13)
    .child(heading)
    .child(literal(path, "#9e9fa8").mt(3))
    .when(!!scope && w < 520, h => h.child(details().mt(3)))
    .child(changes(input, 10, t).mt(8));
}

export function sdkApproval(view, t, w) {
  const request = view.sdkData?.approval;
  if (!request) return null;
  const { name, input, path, expires } = request;
  const known = reviewable(request);
  const active = () => request === view.sdkData?.approval && !view.sdkData.locked &&
    !view.sending && view.sourceReady() && Date.now() < request.expires;
  const file = known && (name === "Edit" || name === "Write");
  const compact = w < (file ? 345 : 330), pad = compact ? 8 : 12;
  const colors = file
    ? { allow: "#0d1d34", deny: "#dddfe6", stop: "#aeb0bb", square: "#a0a1ab", accent: "#77aaff", border: "#45464d" }
    : { allow: "#101823", deny: t.foreground, stop: t.muted, square: t.muted, accent: t.accent, border: t.input };
  const padding = { stop: file ? 0 : 2, deny: file ? 10 : 11, allow: 11 };
  const button = (id, label, click) => {
    const primary = id === "allow", stop = id === "stop";
    const enabled = active() && (!primary || known);
    const ink = colors[id];
    return h_flex().id("sdk-" + id + "-" + request.id).flex_none().min_h(28).gap(5)
      .px(compact && !stop ? 7 : padding[id])
      .items_center().rounded(file ? 7 : LOOK.radius.sm)
      .when(file, b => b.line_height(lh(19)))
      .when(primary, b => b.bg(colors.accent))
      .when(id === "deny", b => b.border_1().border_color(colors.border))
      .text_size(TS.meta()).font_weight(primary ? 600 : 500).text_color(ink)
      .when(!enabled, b => b.opacity(0.5))
      .when(enabled, b => b.cursor_pointer().hover(s => primary ? s.opacity(0.88) : s.bg(t.hover))
        .on_click((_e, cx) => { if (active()) click(cx); }))
      .when(!compact && primary, b => b.child(icon("check", 13, ink)))
      .when(!compact && stop, b => b.child(icon("square", 11, colors.square)))
      .child(label);
  };
  const verb = { Read: "Read", Edit: "Edit", Write: "Create", Bash: "Run Bash" }[name];
  const title = known ? verb : "Unrecognized request";
  const scope = Date.now() >= expires ? "Request expired" : known ? summary(view, name, input) : "";
  const frame = v_flex().w(w).flex_none().pr(6).pt(3).pb(10);
  const footer = h_flex().w_full().flex_none().items_center().flex_wrap()
    .when(file, f => f.gap(7).pt(9))
    .when(!file, f => f.gap(6).px(pad).py(8).border_t_1().border_color(t.border))
    .child(button("stop", compact ? "Stop" : "Stop turn", cx => view.stopTurn(cx)))
    .child(div().flex_1())
    .child(button("deny", "Deny", cx => view.sdkDecide(request, false, cx)))
    .child(button("allow", "Allow once", cx => view.sdkDecide(request, true, cx)));
  if (file) return frame.child(fileReview(request, title, scope, t, w).child(footer));

  const header = v_flex().w_full().flex_none().px(pad).py(9).gap(3)
    .child(h_flex().w_full().items_center().flex_wrap().gap(7)
      .child(icon("shield-alert", 15, t.working))
      .child(div().flex_none().font_weight(600).text_size(TS.ui()).text_color(t.working).child(title))
      .when(known && name !== "Bash", h => h.child(literal(path.split(/[\\/]/).at(-1), t.foreground)
        .font_weight(600).text_size(TS.ui())))
      .when(!!scope && w >= 520, h => h.child(div().flex_1()).child(div().text_size(TS.meta()).text_color(t.muted).child(scope))))
    .when(known, h => h.child(literal(path, t.muted).w_full()))
    .when(!!scope && w < 520, h => h.child(div().text_size(TS.meta()).text_color(t.muted).child(scope)));
  const card = v_flex().w_full().flex_none().rounded(LOOK.radius.sm).overflow_hidden()
    .border_1().border_color(t.input).bg(t.messageBubble).child(header);
  // The model's description is not part of the shell command. Show the exact
  // command and working directory, regardless of what the description says.
  if (known && name === "Bash") card.child(v_flex().w_full().py(8).bg(C.code)
    .child(strip("$", input.command, t.foreground, C.code, t.accent, pad)));
  return frame.child(card.child(footer));
}
