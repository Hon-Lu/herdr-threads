// An SDK decision belongs to this exact request. Never interpret a key, a
// draft, terminal text or a label in the requested file as a decision.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { icon } from "./ui.js";
import { C, MONO, TS, lh } from "./timeline.js";
import { LOOK } from "./look.js";
import { developmentTool } from "./providers/sdk-tools.js";

const fields = {
  Read: ["file_path", "offset", "limit"],
  Write: ["file_path", "content"],
  Edit: ["file_path", "old_string", "new_string", "replace_all"],
  Bash: ["command", "description", "timeout", "run_in_background"],
};

// Unknown options must not become an invisible part of an approval. The
// worker independently validates the original arguments before it executes.
function reviewable({ name, input, path, server, previous }, develop) {
  if (!path || typeof path !== "string" || !input || typeof input !== "object" || Array.isArray(input)) return false;
  if (previous !== undefined && (!develop || name !== "Write" || typeof previous !== "string")) return false;
  if (!Object.hasOwn(fields, name)) {
    if (!develop || !developmentTool(name)) return false;
    if (name.startsWith("mcp__")) return !!server?.source && !!server?.name;
    if (name === "AskUserQuestion") return Array.isArray(input.questions) && input.questions.length > 0 &&
      input.questions.every(q => typeof q?.question === "string" && typeof q.header === "string" &&
        Array.isArray(q.options) && q.options.every(o => typeof o?.label === "string"));
    return true;
  }
  if (!Object.keys(input).every(key => fields[name].includes(key) || (develop && name === "Bash" &&
      key === "dangerouslyDisableSandbox" && input[key] === false))) return false;
  if (name === "Bash") {
    const { command, timeout, description, run_in_background } = input;
    const valid = develop ? typeof command === "string" && command.trim() && command.length <= 8192 &&
      !/[\p{C}\p{Zl}\p{Zp}]/u.test(command.replace(/\r?\n|\t/g, "")) : ["pwd", "ls", "ls -1"].includes(command);
    return valid && (run_in_background === undefined || run_in_background === false || (develop && run_in_background === true)) &&
      (timeout === undefined || (Number.isSafeInteger(timeout) && timeout > 0 && timeout <= (develop ? 600000 : 30000))) &&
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
  if (name === "Bash") return [input.run_in_background && "Background", input.timeout && input.timeout + " ms"].filter(Boolean).join(" · ");
  if (!Object.hasOwn(fields, name)) return "";
  if (name === "Edit") return input.replace_all ? "Replace all matches" : "Replace once";
  if (name === "Write") {
    const n = lines(input.content).length;
    if (!n) return "";
    return n + (n === 1 ? " line" : " lines") + (input.content.endsWith("\n") ? "   ·   Ends with newline" : "");
  }
  return "Share with " + view.p.name + " · Offset " + (input.offset ?? "default") +
    (input.limit != null ? " · Limit " + input.limit : " · Default limit");
}

function fileReview({ name, path, input, previous, agent }, title, scope, t, w) {
  const change = previous === undefined ? input : { old_string: previous, new_string: input.content };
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
    .when(!!agent, b => b.child(literal("Sub-agent · " + agent, t.working)))
    .child(changes(change, 10, t).mt(8));
}

const labels = {
  Read: "Read", Edit: "Edit", Write: "Create", Bash: "Run Bash",
  Glob: "Find files", Grep: "Search contents", Agent: "Start sub-agent", Skill: "Run skill",
  AskUserQuestion: "Answer questions", EnterPlanMode: "Enter plan mode", ExitPlanMode: "Review plan",
};

// Question selections belong to a particular request. Refreshing the view on a
// heartbeat keeps them, while a new turn or worker always starts unselected.
function questionForm(view, request, active, t, pad) {
  const questions = request.input.questions;
  const id = [view.sdkData.session, request.turn, request.id].join("/");
  if (view.sdkSelections?.id !== id) view.sdkSelections = { id, picks: questions.map(() => new Set()) };
  const { picks } = view.sdkSelections;
  const body = v_flex().w_full().flex_none().px(pad).pb(8).gap(6);
  for (const [i, q] of questions.entries()) {
    body.child(div().text_size(TS.tiny()).text_color(t.muted).child(q.header + (q.multiSelect ? " · Select one or more" : "")));
    body.child(div().text_size(TS.body()).font_weight(600).text_color(t.foreground).child(q.question));
    for (const [j, option] of q.options.entries()) {
      const on = picks[i].has(j);
      const mark = div().size(16).flex_none().mt(3).rounded(q.multiSelect ? 4 : 8).border_1()
        .border_color(on ? t.accent : t.dim).flex().items_center().justify_center()
        .when(on, b => b.bg(t.accent).child(icon("check", 12, "#101823")));
      body.child(h_flex().id("sdk-choice-" + i + "-" + j + "-" + request.id).w_full().items_start().gap(9)
        .px(7).py(4).rounded(5).when(on, b => b.bg("#263548"))
        .when(active(), b => b.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
          if (!active() || view.sdkSelections?.id !== id) return;
          if (!q.multiSelect) picks[i].clear();
          if (picks[i].has(j)) picks[i].delete(j);
          else picks[i].add(j);
          cx.notify();
        }))
        .child(mark).child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(TS.body()).font_weight(500).text_color(t.foreground).child(option.label))
          .when(!!option.description, b => b.child(div().text_size(TS.meta()).text_color(t.muted).child(option.description)))
          .when(!!option.preview, b => b.child(literal(option.preview, t.foreground).bg(C.code).p(6)))));
    }
  }
  const answers = () => Object.fromEntries(questions.map((q, i) =>
    [q.question, q.options.filter((_, j) => picks[i].has(j)).map(o => o.label).join(", ")]));
  return { body, ready: () => picks.every(s => s.size), answers };
}

function detailsPanel(request, t, pad) {
  const { name, input, server } = request;
  const body = v_flex().w_full().flex_none().px(pad).py(8).bg(C.code).gap(5);
  if (server) body.child(literal("MCP · " + server.name + " · " + server.source, t.working));
  if (name === "EnterPlanMode")
    body.child(literal("Read and search only until you approve leaving plan mode.", t.foreground));
  if (name === "ExitPlanMode")
    body.child(literal("Leave plan mode. Later tools follow their own permissions.", t.foreground));
  for (const [key, value] of Object.entries(input)) {
    // Include every argument, even nested MCP parameters. No Markdown or links.
    body.child(div().text_size(TS.tiny()).text_color(t.muted).child(key));
    body.child(literal(typeof value === "string" ? value : JSON.stringify(value, null, 2), t.foreground));
  }
  return body;
}

export function sdkApproval(view, t, w) {
  const request = view.sdkData?.approval;
  if (!request || view.sdkData.harness === "cli") return null;
  const { name, input, path, expires } = request;
  const remote = view.machine && view.machine === view.sdkData.remoteMachine &&
    view.sdkData.remoteText === true && view.sdkData.remoteV2 === true;
  const routed = remote || (!view.sdkData.remoteText && !view.machine && !view.sdkData.remoteMachine);
  const develop = view.sdkData.develop === true;
  const known = routed && reviewable(request, develop) && (!request.server || view.sdkData.mcpEnabled === true);
  const active = () => routed && request === view.sdkData?.approval && !view.sdkData.locked &&
    !view.sending && view.sourceReady() && Date.now() < request.expires;
  const file = known && (name === "Edit" || name === "Write");
  const compact = w < (file ? 345 : 330), pad = compact ? 8 : 12;
  const form = known && name === "AskUserQuestion" ? questionForm(view, request, active, t, pad) : null;
  const colors = file
    ? { allow: "#0d1d34", deny: "#dddfe6", stop: "#aeb0bb", square: "#a0a1ab", accent: "#77aaff", border: "#45464d" }
    : { allow: "#101823", deny: t.foreground, stop: t.muted, square: t.muted, accent: t.accent, border: t.input };
  const padding = { stop: file ? 0 : 2, deny: file ? 10 : 11, allow: 11 };
  const button = (id, label, click) => {
    const primary = id === "allow", stop = id === "stop";
    const enabled = active() && (!primary || (known && (!form || form.ready())));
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
  const verb = request.previous !== undefined ? "Replace file" : labels[name] || name;
  const title = (remote ? view.machine + " · " : "") + (known ? verb : "Unrecognized request");
  const scope = Date.now() >= expires ? "Request expired" : known ? summary(view, name, input) : "";
  const frame = v_flex().w(w).flex_none().pr(6).pt(3).pb(10);
  const footer = h_flex().w_full().flex_none().items_center().flex_wrap()
    .when(file, f => f.gap(7).pt(9))
    .when(!file, f => f.gap(6).px(pad).py(8).border_t_1().border_color(t.border))
    .child(button("stop", compact ? "Stop" : "Stop turn", cx => view.stopTurn(cx)))
    .child(div().flex_1())
    .child(button("deny", "Deny", cx => view.sdkDecide(request, false, cx)))
    .child(button("allow", form ? "Submit" : "Allow once", cx => {
      if (!form) view.sdkDecide(request, true, cx);
      else if (form.ready()) view.sdkDecide(request, true, cx, { answers: form.answers() });
    }));
  if (file) return frame.child(fileReview(request, title, scope, t, w).child(footer));

  const header = v_flex().w_full().flex_none().px(pad).py(9).gap(3)
    .child(h_flex().w_full().items_center().flex_wrap().gap(7)
      .child(icon("shield-alert", 15, t.working))
      .child(div().min_w(0).font_weight(600).text_size(TS.ui()).text_color(t.working).child(title))
      .when(known && name === "Read", h => h.child(literal(path.split(/[\\/]/).at(-1), t.foreground)
        .font_weight(600).text_size(TS.ui())))
      .when(!!scope && w >= 520, h => h.child(div().flex_1()).child(div().text_size(TS.meta()).text_color(t.muted).child(scope))))
    .when(known && !form, h => h.child(literal(path, t.muted).w_full()))
    .when(known && !!request.agent, h => h.child(literal("Sub-agent · " + request.agent, t.working)))
    .when(!!scope && w < 520, h => h.child(div().text_size(TS.meta()).text_color(t.muted).child(scope)));
  const card = v_flex().w_full().flex_none().rounded(LOOK.radius.sm).overflow_hidden()
    .border_1().border_color(t.input).bg(t.messageBubble).child(header);
  // The model's description is not part of the shell command. Show the exact
  // command and working directory, regardless of what the description says.
  if (known && name === "Bash") card.child(v_flex().w_full().py(8).bg(C.code)
    .child(strip("$", input.command, t.foreground, C.code, t.accent, pad)));
  if (form) card.child(form.body);
  else if (known && !Object.hasOwn(fields, name)) card.child(detailsPanel(request, t, pad));
  return frame.child(card.child(footer));
}
