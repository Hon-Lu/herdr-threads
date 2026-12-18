// SDK controls use the current worker's own capabilities. No CLI catalog,
// terminal command or saved setting is an authority for this session.
import { EFFORTS, MODE_LIST, menuItems, menuOf } from "./menus.js";

const rows = a => Array.isArray(a) ? a : [];
const label = s => typeof s === "string" ? s.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 280) : "";
const named = s => typeof s === "string" && /^[\w.:-]{1,160}$/.test(s);

function controls(view) {
  const d = view.sdkData;
  if (!view.p?.sdk || !d?.session || d.machine) return null;
  if (view.machine || d.remoteMachine || d.remoteText) {
    if (!view.machine || view.machine !== d.remoteMachine || d.remoteText !== true || d.remoteV2 !== true) return null;
  }
  return d.controls && typeof d.controls === "object" ? d.controls : null;
}

function ready(view) {
  return !!controls(view) && !view.readError && view.sourceReady() && !view.sending &&
    !view.sdkData.locked && !view.sdkData.approval && !view.sdkData.configuring && !view.sdkData.nativeWait;
}

export function sdkCanChange(view) {
  return ready(view) && view.sdkData.harness !== "cli" && !view.sdkData.queue?.length && ["idle", "done"].includes(view.status);
}

export function sdkCanSteer(view) {
  const active = view.sdkData?.turns?.at(-1);
  return controls(view)?.steer === true && view.status === "working" && !view.sdkData.queuePaused &&
    !view.sdkData.steering && active?.role === "user" && !active.stop && !active.stagedAt && (active.followups?.length ?? 0) < 8 &&
    ready(view) && !view.excerpt && !view.images?.length && !!view.text().trim() && !/^[!/]/.test(view.text().trimStart());
}

function models(c) {
  const items = rows(c.models).filter(x => named(x?.value)).map(x => ({
    value: x.value, label: label(x.displayName) || x.value, description: label(x.description),
    current: x.value === c.model, incompatible: !!rows(x.supportedEffortLevels).length && !x.supportedEffortLevels.includes(c.effort),
  }));
  const at = items.findIndex(x => x.current);
  const active = rows(c.models).find(x => x?.value === c.model);
  const efforts = EFFORTS.filter(x => rows(active?.supportedEffortLevels ?? c.efforts).includes(x));
  return { items, at, efforts, effort: c.effort, eff: efforts.indexOf(c.effort),
    model: items[at]?.label || label(c.model) || "Model" };
}

function modes(c) {
  return MODE_LIST.filter(x => ["default", "plan", "acceptEdits"].includes(x.value) && rows(c.modes).includes(x.value))
    .map(x => ({ ...x, current: x.value === c.mode,
      description: x.value === "acceptEdits" ? "Allow eligible edits" : x.description }));
}

const panelLabels = {
  model: "Model and effort", effort: "Effort", permissions: "Permission rules", tasks: "Background tasks",
  skills: "Skills", mcp: "MCP servers", usage: "Usage limits", config: "Settings", status: "Status", help: "Help",
};

function commands(c, native) {
  const panels = native ? Object.keys(panelLabels).filter(name => rows(c.panels).includes(name)) : [];
  return panels.map(name => ({ name, description: panelLabels[name], hint: "", source: "Claude Code" }))
    .concat(rows(c.commands).filter(x => named(x?.name) && !panels.includes(x.name)).map(x => ({
    name: x.name, description: label(x.description), hint: label(x.argumentHint),
    skill: !!x.skill, source: x.skill ? "Skill" : x.name.startsWith("mcp__") ? "MCP" : "SDK",
  })));
}

// Only the current Claude Mod's whitelisted commands run from Timeline.
// A CLI shortcut may require a dialog or a real key. Preserve the draft.
export function cliPrompt(view, text) {
  const data = view.sdkData;
  if (data?.harness !== "cli") return null;
  if (data.nativeWait && data.state !== "working") return data.nativeWait;
  const first = text.trimStart().split(/\s/, 1)[0];
  if (first.startsWith("!")) return "Run shell shortcuts in Claude Code.";
  if (first.startsWith("/") && !rows(controls(view)?.commands).some(c => named(c?.name) && "/" + c.name === first))
    return "Use this command in Claude Code. Your draft stays here.";
  return null;
}

function limits(c) {
  const list = [];
  for (const [type, key] of [["five_hour", "5h"], ["seven_day", "7d"]]) {
    const item = rows(c.limits).find(x => x?.type === type && Number.isFinite(x.utilization) && x.utilization >= 0 &&
      (x.resetsAt == null || (Number.isFinite(x.resetsAt) && x.resetsAt * 1000 > Date.now())));
    if (item) list.push({ key, pct: Math.min(100, Math.round(item.utilization * 100)), resetsAt: item.resetsAt * 1000 });
  }
  return list;
}

function nativeLabel(model) {
  const m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?)?$/i.exec(model);
  if (!m) return model;
  const name = m[1][0].toUpperCase() + m[1].slice(1);
  return name + (m[2] ? " " + m[2] + (m[3] ? "." + m[3] : "") : "");
}

export function sdkStatus(view) {
  const c = controls(view);
  if (!c) return null;
  const { model, items, efforts } = models(c);
  const usage = c.usage ?? {};
  const pct = Number.isFinite(usage.context) && usage.context >= 0 && Number.isFinite(usage.window) && usage.window > 0
    ? Math.min(100, Math.round(usage.context * 100 / usage.window)) : null;
  const tasks = rows(c.tasks).filter(x => named(x?.id)).map(x => ({
    id: x.id, description: label(x.description) || x.id, status: label(x.status) || "unknown", summary: label(x.summary),
    running: ["running", "pending", "paused"].includes(x.status), run: x.run,
  }));
  const running = tasks.filter(x => x.running).length;
  const mcp = rows(c.mcp).filter(x => label(x?.name)).map(x => ({ name: label(x.name), status: label(x.status) || "unknown" }));
  return { model: view.sdkData.harness === "cli" ? nativeLabel(model) : model, effort: label(c.effort), mode: c.mode, hasModel: !!(items.length || efforts.length),
    hasMode: modes(c).length > 0, usage, pct, limits: limits(c), tasks, running, mcp };
}

// Bind each picker to the worker and the settings it was opened against.
// Rows can move when a new catalog arrives, so commit by value, never by index.
function current(view, menu) {
  const c = controls(view);
  return !!c && view.menu === menu && menu.session === view.sdkData.session &&
    menu.originalModel === c.model && menu.originalEffort === c.effort && menu.originalMode === c.mode;
}

export function openSDK(view, kind, cx) {
  const c = controls(view);
  if (!c || !view.sourceReady()) return;
  if (view.menu?.kind === kind) return view.closeMenu(cx);
  if (view.justShut(kind)) return;
  const menu = { kind, session: view.sdkData.session, originalModel: c.model, originalEffort: c.effort,
    originalMode: c.mode, items: [], at: 0 };
  if (kind === "model" || kind === "mode") {
    if (!sdkCanChange(view)) return;
    if (kind === "model") {
      Object.assign(menu, models(c), { page: "slider", pageOn: true, slider: true });
      if (!menu.items.length && !menu.efforts.length) return;
    } else {
      menu.title = "Permission mode";
      menu.items = modes(c);
      menu.at = Math.max(0, menu.items.findIndex(x => x.current));
      if (!menu.items.length) return;
    }
  } else if (kind === "nativeControls" && view.sdkData.harness === "cli") {
    menu.items = [{ name: "", description: "Live input" }, ...commands(c, true).filter(item => item.source === "Claude Code")];
  } else if (kind !== "sdkUsage" && kind !== "sdkTasks") return;
  view.menu = menu;
  view.menuJump = kind === "mode";
  view.drawerOn = null;
  view.showDrawer(kind);
  view.focusInput();
  cx.notify();
}

export function sdkChoose(view, menu, key, index, cx) {
  if (view.menu !== menu || menu?.kind !== "model" || !["model", "effort"].includes(key)) return;
  const c = controls(view);
  if (!current(view, menu) || !sdkCanChange(view)) return view.closeMenu(cx);
  const value = key === "model" ? menu.items[index]?.value : menu.efforts[index];
  const latest = models(c);
  const known = key === "model" ? latest.items.some(x => x.value === value && !x.incompatible) : latest.efforts.includes(value);
  view.closeMenu(cx);
  if (known && value && value !== c[key]) view.sdkConfigure({ [key]: value }, cx);
}

export function sdkStopTask(view, menu, target, cx) {
  if (view.sdkData?.harness === "cli" || menu?.kind !== "sdkTasks" || !current(view, menu) || !ready(view)) return;
  if (!sdkStatus(view).tasks.some(task => task.id === target.id && task.run === target.run && task.running)) return;
  view.sdkConfigure({ stopTask: target.id }, cx);
}

// Keep SDK suggestions in the native multiline editor. A mid-sentence slash,
// pasted path, quoted reply or picture never becomes a runnable command here.
export function sdkTyped(view, cx, path) {
  const c = controls(view);
  const query = !path && c && !view.images.length && !view.excerpt && menuOf(view.text());
  if (query?.kind !== "slash" || query.inline || !(c.commands?.length || (view.sdkData.harness === "cli" && c.panels?.length))) {
    if (view.menu) view.closeMenu(cx);
    return;
  }
  const list = commands(c, view.sdkData.harness === "cli");
  const items = menuItems({ commands: list }, query.query, list.length);
  view.menu = { ...query, items, session: view.sdkData.session, total: list.length, at: 0 };
  view.menuJump = true;
  view.showDrawer("slash");
}

export function sdkPick(view, index, cx, run = true) {
  const m = view.menu, c = controls(view);
  if (!m) return;
  const item = m.items[index];
  if (m.kind === "nativeControls") {
    if (!current(view, m) || !item || !view.sourceReady()) return;
    view.closeMenu(cx);
    view.openClaudePanel(cx, item.name);
    return;
  }
  if (m.kind === "model") return sdkChoose(view, m, "model", index, cx);
  if (m.kind === "mode") {
    const known = current(view, m) && sdkCanChange(view) && modes(c).some(x => x.value === item?.value && !x.current);
    view.closeMenu(cx);
    if (known) view.sdkConfigure({ mode: item.value }, cx);
    return;
  }
  if (m.kind === "slash" && completeCommand(view, m, item, cx, run)) view.submit(cx);
}

// A picker click may initiate a submit. An Enter key is already inside submit,
// so it must continue through the existing dispatch exactly once. setText may
// synchronously raise a change event and recreate the same slash picker.
function completeCommand(view, m, item, cx, run) {
  const c = controls(view);
  view.closeMenu(cx);
  if (!c || !item || m.session !== view.sdkData.session || view.excerpt || view.images.length ||
      view.text() !== "/" + m.query || !view.sourceReady()) return false;
  const latest = commands(c, view.sdkData.harness === "cli").find(x => x.name === item.name);
  if (!latest) return false;
  const send = run && !latest.hint && !item.hint;
  const value = "/" + item.name + (send ? "" : " ");
  view.setText(value, cx);
  if (view.menu?.kind === "slash") view.closeMenu(cx);
  view.focusInput();
  return send && ready(view) && view.sdkData.session === m.session && view.text() === value;
}

export function sdkEnter(view, cx) {
  const m = view.menu;
  if (!m) return false;
  if (m.kind === "slash") {
    if (!m.items.length) { view.closeMenu(cx); return false; }
    return !completeCommand(view, m, m.items[m.at], cx, true);
  }
  if (m.kind === "nativeControls") sdkPick(view, m.at, cx);
  else if (m.kind === "model" && m.slider) sdkChoose(view, m, "effort", m.eff, cx);
  else if (m.kind === "mode" || m.kind === "model") sdkPick(view, m.at, cx);
  else view.closeMenu(cx);
  return true;
}

export function sdkKey(view, key, cx) {
  // Preview the next permission mode; require Enter or a click to commit.
  const choosingMode = view.menu?.kind === "mode";
  if (view.menu && !choosingMode) return false;
  if (key !== "shift-tab" && !(choosingMode && key === "tab")) return false;
  if (!view.menu && view.sdkData?.harness === "cli") {
    cx.stop_propagation();
    view.openClaudePanel(cx);
    return true;
  }
  if (!view.menu) openSDK(view, "mode", cx);
  const m = view.menu;
  if (m?.kind !== "mode") return false;
  m.at = (m.at + 1) % m.items.length;
  view.menuJump = true;
  cx.stop_propagation();
  cx.notify();
  return true;
}
