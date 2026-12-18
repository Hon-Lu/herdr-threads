// Timeline follows one terminal, either in its own pane or in a layout's
// shared view stack. The provider reads the existing session while visible.
// With no target, the palette command opens a pane and closes the launcher.
import { View, div, image, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Input, InputState, ScrollHandle, TextView } from "gpui-base";
import { theme, layout, shared, setShared, props, terminals, agents, panes, machines, spaces, window, hc, exec, run, appHome, home, watchFolder, readTextFile, openOverlay, closeOverlay, pickFiles, checking, settings, fonts } from "herdr";
import { readdir, mkdir, unlink, readFile, writeFile } from "fs/promises";
import { icon, programIcon, agentTitle, folderLabel, mentionText, activeTab, findNode } from "./ui.js";
import { providerOf, FIRST } from "./providers/index.js";
import { sdkTyped, sdkPick, sdkChoose, sdkKey, sdkEnter } from "./sdk-controls.js";
import { panelEvent, panelSpec, panelOwner, isOwner, waitKey } from "./native-panel.js";
import { sdkProcess, cliBinding, isNativePanel, remoteSDKPicture } from "./providers/sdk.js";
import { stepSDK, dispatchSDK } from "./sdk-controller.js";
import { sdkApproval } from "./sdk-tools.js";
import { menuItems, menuOf, fileItems, placeholders, modelReceipts, modelChoices, stepAt, MODE_LIST } from "./menus.js";
import { contentToMessage, messageToContent, isFileToken } from "./content.js";
import { claimRows, takenBack, prependDraft, deliveryState, messageStamp } from "./sent.js";
import { consoleTheme, readingColumn, resolveAppearance, presentPage } from "./appearance.js";
import { draw, idOf, prepareMotion, setFont, font, fs, TS, historySkeleton, fileChoices } from "./timeline.js";
import { ledger, pageOf, quoted } from "./ledger.js";
import { ScrollRange } from "./scroll.js";
import { findEntries, revealEntry } from "./search.js";
import { nodeBin } from "./nodebin.js";
import { Diagrams } from "./mermaid.js";
import { wantedKeys, keyContext, bindings as keyBindings, KEYS } from "./keys.js";
import { LOOK } from "./look.js";
import { Activity } from "./activity.js";
import { remoteFiles, remotePicture } from "./remote-files.js";
import { fileProbe } from "./open-link.js";
import { sdkAttachments, sdkFileProbe } from "./sdk-refs.js";
import { checkFileBatch, withFileRows } from "./file-links.js";
import { DraftPictures, clipboardCommand, pastedPath } from "./draft-pictures.js";
import { localImage, imageSize, fitScale, stepFrom, clampPan, zoomAt, frameBox, pageTo } from "./pics.js";
import { initReading, preferences, readingKey } from "./reading.js";
import { composer, sdkTerminalPrompt, preparePanels, endButton, slashMenu, atMenu, askDrawer, approval, planCard, queued, otherDialog } from "./composer.js";

const QUEUE = "timeline-terminal-chat.queue";
const SEND_WINDOW = 10000;
const QUEUE_ERROR = "Not sent. Edit the queued message to retry, or remove it.";
const STEER_ERROR = "Not confirmed. Check the terminal before retrying.";
const holdKey = key => "pending:" + key;
// Herdr shared values are serialized. Keep stable row ids in the queue and session-scoped
// handles in memory, separate from the message text and images sent to Claude.
const queueRows = new WeakMap();
function dispatchCursor({ position, after, logEnd, lastRecord, at, steer }) {
  return { position, after, logEnd, lastRecord, at, steer };
}
let queueSerial = 0;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;
const zoom = () => settings().zoom ?? 1;
const dataDir = () => `${appHome().replace(/\\/g, "/")}/data/timeline-terminal-chat`;
const modDir = () => `${appHome().replace(/\\/g, "/")}/mods/timeline-terminal-chat`;
// Mermaid diagrams, made once each for every chat (mermaid.js).
let diagrams = null;
const diagramsOf = () => diagrams ??= new Diagrams({
  dir: `${dataDir()}/mermaid`, script: `${modDir()}/mermaid/render.cjs`,
  exec: async (cmd, args, opts) => exec(cmd === "node" ? await nodeBin() ?? cmd : cmd, args, opts),
  readText: (p) => readFile(p, "utf8"), writeText: (p, s) => writeFile(p, s),
  mkdir: (p) => mkdir(p, { recursive: true }), unlink: (p) => unlink(p),
});
const asMessage = (m) => (typeof m === "string" ? { text: m, images: [] } : { text: m?.text ?? "", images: m?.images ?? [] });

/** The agent this copy shows: its pane's terminal, or the follow map's for the shown tab; else null. */
const machineOf = address => typeof address === "string" && address.includes("/") ? address.split("/")[0] : null;
const validAddress = address => typeof address === "string" && /^(?:[\w][\w.-]*\/)?t[\w-]+$/.test(address);
function belongsToTab(addr, tab) {
  if (!tab || !validAddress(addr) || machineOf(tab) !== machineOf(addr)) return false;
  const machine = machineOf(addr);
  let space;
  if (machine) {
    if (!machines().some(m => m.name === machine && m.layout === "ready")) return false;
    space = spaces().find(s => s.active && s.machine === machine && machineOf(s.id) === machine &&
      s.tabs.some(t => t.active && t.id === tab));
    if (!space) return false;
  }
  const owner = panes().find(p => p.terminal === addr);
  return owner ? owner.tab === tab && (!machine || machineOf(owner.pane) === machine)
    : agents().some(a => a.tab === tab && a.address === addr && (!machine || a.space === space.id) && providerOf(a));
}

// The Threads stack follows SDK workers only, even if an old CLI address
// is still in shared state before the header has validated the active tab.
const embeddedSDK = p => p?.follow === "threads.chat" && p.child === "timeline";
function wanted(p) {
  if (!p?.terminal && !p?.follow) return null;
  const tab = activeTab();
  // Pane props are shared verbatim by all screens. Qualify a pane's own id
  // on this client, never copy another client's alias into the space document.
  const machine = machineOf(tab);
  if (p.terminal && !p.follow && !p.relative && !machine && !machineOf(p.terminal)) return p.terminal;
  const addr = p.terminal ? (p.relative && machine ? machine + "/" : "") + p.terminal : shared(p.follow)?.[tab];
  return belongsToTab(addr, tab) ? addr : null;
}
/** Only the selected stack child or the corresponding visible pane may poll. */
function paneCovered() {
  const v = findNode(layout(), "view");
  return v?.children?.some(child => child.content?.props?.follow === "threads.chat") &&
    (v.hidden || v.active !== "main");
}
function shownNow(p) {
  if (window()?.visible === false) return false;
  if (p?.follow) {
    const v = findNode(layout(), p.stack);
    return v?.active === p.child && !v.hidden;
  }
  if (!p?.terminal || paneCovered()) return false;
  const tab = activeTab();
  const owner = panes().find(x => x.terminal === wanted(p));
  if (owner && owner.tab !== tab) return false;
  return panes().some(x => x.mod === "timeline-terminal-chat" && x.tab === tab && (!p.pane || p.pane === x.pane));
}

// Kept for the module's life (a copy per window may run; each reads for itself).
const catalogs = new Map();     // cwd -> { at, catalog }
const fileLists = new Map();    // cwd -> { at, files }
const thumbSizes = new Map();   // decoded dimensions only, never the image bytes
const thumbs = new Map();       // picture path -> app-relative copy, or null while copying

// Each agent's unsent message, by terminal address, process and session.
const drafts = new Map();

export default class TimelineTerminalChat extends View {
  init(p, cx) {
    this.where = { ...(props() ?? {}), ...(p ?? {}) };
    if (this.where.panel && this.where.overlay) {
      this.liveBar = this.where.panel;
      // Bound to the original launch even if the owner is hidden or reloaded.
      cx.timer.every(300, () => {
        const p = this.liveBar;
        const k = terminals().find(t => t.address === p.address);
        const b = k && cliBinding(k);
        if (activeTab() !== p.tab || !b || b.session !== p.session || b.pid !== p.pid || k.state !== "live") {
          setShared(panelEvent, { id: this.where.overlay, session: p.session, action: "stale" });
          closeOverlay(this.where.overlay);
        }
      });
      return;
    }
    // An overlay with no agent named (the palette's): it opens the chat as a pane, then closes.
    this.launcher = !this.where.terminal && !this.where.follow;
    if (this.launcher) { if (!checking()) cx.timer.after(0, (cx) => this.launch(cx)); return; }
    this.p = FIRST;
    this.addr = null;
    this.reset(null);
    this.scheduleUsage(cx);
    initReading(this);
    this.list = ScrollHandle.new();
    this.searchList = ScrollHandle.new();
    this.searchInput = InputState.new({ placeholder: "Find in this conversation" });
    this.searchInput.on("change", (_e, cx) => this.updateSearch(cx));
    this.searchInput.on("submit", (e, cx) => this.moveSearch(e.shift ? -1 : 1, cx));
    this.menuScroll = ScrollHandle.new();   // the / and @ menus: kept on the chosen row
    this.makeInputs();
    // The / menu's line: one row, whose ↑ ↓ Tab Esc reach the composer's key handler.
    this.single = InputState.new({ placeholder: "" });
    this.single.on("submit", (e, cx) => { if (e.shift) this.leaveSlash(cx, "\n"); else this.submit(cx, { steer: Boolean(e.secondary) }); });
    this.single.on("change", (_e, cx) => this.typed(cx));
    this.slash = false; this.tokenN = 0;
    // The textarea takes ↑ ↓ Tab Esc as its own actions before any key handler hears them (GPUI
    // matches bindings first), so in the composer they are bound to ours, live only while render
    // flags the key as wanted (keys.js says why it can't be handed back).
    try { cx.bind_keys(keyBindings()); } catch (e) { this.keysError = String(e?.message ?? e); }
    this.W = 0; this.H = 0;
    this.consoleFocus = cx.focus_handle();
    this.pvFocus = cx.focus_handle();
  }

  /** Forget the shown session (another agent, or none). */
  reset(addr) {
    this.closeClaudePanel();
    this.closeSearch();
    // Only resume a badge for the same machine, terminal, PID and session.
    if (this.sessionKey && (this.activity?.visible || this.activity?.retired.size)) {
      const saved = this.savedActivity ??= new Map();
      this.activity.observe(null);
      saved.set(this.sessionKey, this.activity);
      if (saved.size > 16) saved.delete(saved.keys().next().value);
    }
    this.activity = null;
    this.addr = addr;
    this.machine = machineOf(addr);
    this.remoteVerifiedAt = 0;
    this.releasePictures();
    this.scope = {}; this.sessionKey = null; this.sourceIssue = "Checking the Claude Code session…";
    this.sdkData = null;
    this.sdkPast = null;
    this.sdkPrompt = this.sdkDismissed = null;
    this.sess = null; this.log = null; this.loading = false; this.filesLoading = false;
    this.askPending = false; this.askSubmitting = false; this.verifiedPid = null;
    this.selection = null; this.excerpt = null; this.folded = new Set(); this.hoverRail = null; this.pageRows = [];
    this.histDraft = null; this.histRows = null; this.histText = null; this.pendingRecall = null;
    this.promptCaret = null; this.nativeEdit = null; this.handledArrows = new Set();
    this.rows = []; this.tl = null; this.dirty = true; this.readAt = 0;
    this.modelWatch = null; this.modelReadUntil = 0; this.staleModel = null; this.staleEffort = null;
    this.model = null; this.receipts = null; this.usage = null; this.todos = null; this.pendingTool = null;
    this.screenAt = 0; this.dialog = null; this.dialogAt = 0; this.dialogKind = null; this.line = {}; this.spin = null; this.bg = null;
    this.sendJob = null; this.interrupting = false; this.stopRequest = null; this.lane = null;
    this.status = null; this.waitingForPrompt = false; this.pending_sends = []; this.note = null; this.sending = false; this.gone = false; this.readError = null;
    this.rebaseDelivery = false;
    this.open = new Set(); this.selectingCode = new Set(); this.mw = 0; this.diagrams = diagramsOf();
    this.pageAnchor = null; this.seek = "end"; this.tail = null;
    this.scrollSeek = this.range = null;
    this.scrollTurn = null; this.scrollDirection = 0; this.dragY = null;
    this.historyError = false; this.historySpace = 0; this.headSize = null; this.turnDigits = 2;
    this.ledgerCache = null; this.knownTurn = null; this.fileGroups = new Map();
    this.pinned = true; this.older = false; this.copied = null; this.images = []; this.seen = null;
    this.preview = null; this.withdrawn = new Set(); this.takingBack = false; this.claimed = new Set(); this.lastSent = null; this.sendSeq = 0;
    this.fileIndex = new Map();
    this.filePoint = this.filePicker = null;
    this.localFiles = addr && !addr.includes("/") ? { home: home(), platform: window()?.platform } : null;
    this.checkingLinks = false;
    this.watching = null;
    this.compact = null;
    this.usageOpen = false; this.usageOn = false; this.usageClosedAt = 0;
    this.limits = null; this.limitsRequest = null; this.limitsAt = 0;
    this.menu = null; this.drawerOn = null; this.drawerWant = null; this.asks = new Map(); this.histAt = -1; this.editing = null; this.fresh = 0;
    this.watchHandle?.cancel(); this.watchHandle = null;
  }

  // ------------------------------------------------------------------ running only while shown

  start(cx) {
    if (this.loop) return;
    this.paused = false;
    // Only the async context can yield between image chunks after the
    // render that requested them has returned.
    cx.spawn(async task => { this.yieldPicture = () => task.sleep(1); });
    this.loop = cx.timer.every(500, (cx) => {
      const panel = this.claudePanel;
      if (panel) {
        const event = shared(panelEvent);
        if (event?.id === panel.id && event.session === panel.session) {
          this.claudePanel = null;
          if (event.action === "stale") this.panelWait = null;
          setShared(panelEvent, null);
          if (event.action === "size" && isOwner(panel, panelOwner(this, activeTab())))
            this.openClaudePanel(cx, null, !panel.large);
          cx.notify();
        } else if (!shownNow(this.where) || !isOwner(panel, panelOwner(this, activeTab()))) this.closeClaudePanel();
      }
      this.tick(cx);
    });
    const loop = this.loop;
    cx.timer.after(0, (cx) => {
      if (loop !== this.loop || !shownNow(this.where)) return;
      this.tick(cx); this.focusInput();
    });
  }

  stop() {
    this.closeClaudePanel();
    this.releasePictures();
    this.closeSearch();
    this.keepDraft();
    if (this.menu?.kind === "reading" || this.menu?.kind === "activity") this.menu = this.drawerOn = this.drawerWant = null;
    this.activity?.observe(null);
    this.screenAt = 0;
    this.stopRequest = this.pendingRecall = null;
    this.paused = true; this.ticking = 0; this.scrollTurn = null; this.scrollDirection = 0;
    this.sourceIssue = "Checking the Claude Code session…";
    this.loop?.cancel(); this.loop = null;
    this.watchHandle?.cancel(); this.watchHandle = null; this.watching = null;
    // The queue stays with its session. Hiding a pane must never paste into the terminal.
  }

  /** Accept only the selected live process. hc get uses a qualified address
   *  but can omit the separate machine field present in the app snapshot. */
  terminalProvider(k) {
    if (!k || k.address !== this.addr || !validAddress(k.address) || k.state !== "live") return null;
    if (k.machine != null && k.machine !== this.machine) return null;
    const app = k.report?.app ?? k.status?.app ?? k.app;
    if (k.labels?.["timeline.harness"] != null || app === "timeline-sdk" || app === "timeline-sdk-remote")
      return sdkProcess(k) ? providerOf(k) : null;
    if (embeddedSDK(this.where) || (app && app !== "claude-code")) return null;
    if (k.foreground?.name && !/(^|[\\/])(?:claude|node)(?:\.exe)?$/i.test(k.foreground.name)) return null;
    return providerOf(k, k.report);
  }

  terminalPid(k, confirmed = null) {
    if (!this.terminalProvider(k)) return null;
    const pid = k.labels?.["timeline.harness"] != null ? cliBinding(k)?.pid : k.foreground?.pid ?? k.pid ?? confirmed;
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  }

  async terminalDetails(addr) {
    try {
      const r = await hc(["get", "--json", addr]);
      return r.code === 0 ? JSON.parse(r.stdout) : null;
    } catch { return null; }
  }

  sourceReady() {
    if (this.paused || this.sourceIssue || this.readError || !this.sess?.id || wanted(this.where) !== this.addr) return false;
    const k = terminals().find((x) => x.address === this.addr);
    if (Boolean(this.sess.sdk) !== Boolean(this.terminalProvider(k)?.sdk)) return false;
    if (this.sess.sdk && (k.labels?.["timeline.harness"] != null || this.sdkData?.harness === "cli") &&
        (this.sdkData?.harness !== "cli" || cliBinding(k)?.session !== this.sess.id)) return false;
    return this.terminalPid(k, this.verifiedPid) === this.sess.pid;
  }

  /** Every asynchronous result belongs to exactly one visible session, even A → B → A. */
  currentTarget() {
    const { scope, loop } = this;
    return () => this.scope === scope && this.loop === loop && this.sourceReady() && (!loop || shownNow(this.where));
  }

  bindSource(addr, s, issue, cx) {
    const key = s ? JSON.stringify([addr, s.pid, s.id, s.cwd]) : null;
    const changed = addr !== this.addr || this.sessionKey !== key;
    if (changed) {
      this.keepDraft();
      // The tail of the queue outlives the displayed session. Its head may
      // already be in the terminal, even while the paste is still resolving.
      this.rememberDelivery();
      this.reset(addr);
      this.sessionKey = key;
      if (key) {
        this.activity = this.savedActivity?.get(key) ?? new Activity();
        this.savedActivity?.delete(key);
      }
      if (!s?.sdk) this.resumeDelivery(key);
      // Classify the saved queue before the user can add a new message during the initial read.
      if (key && !s?.sdk) this.restoreHolds();
    }
    this.sess = s; this.sourceIssue = issue;
    if (s && this.machine) this.localFiles = { home: s.home, platform: s.platform, machine: this.machine };
    this.gone = !s && !terminals().some((k) => k.address === addr && k.state === "live");
    if (s?.path && this.log?.path !== s.path) {
      this.log = new this.p.Log(s.path, this.machine); this.dirty = true; this.screenAt = 0;
    }
    if (changed) {
      if (s && !s.sdk) this.scanDisk(cx);
      this.takeDraft(cx);
      if (s && this.queueFailed(this.queue()[0])) this.note = this.queueUncertain(this.queue()[0]) ? STEER_ERROR : QUEUE_ERROR;
      if (s) this.focusInput();
    }
    cx.notify();
  }

  watch(cx) {
    if (this.machine) return;
    const dir = this.sess?.dir, path = this.log?.path, loop = this.loop, scope = this.scope;
    if (!dir || this.watching === dir) return;
    this.watchHandle?.cancel();
    this.watching = dir;
    // Windows folder watches return extended-length paths (\\?\C:\…).
    // Registration paths use ordinary drive letters, even for the same file.
    const norm = s => String(s).replace(/\\/g, "/").replace(/^\/\/\?\/(?=[a-z]:\/)/i, "").toLowerCase();
    cx.spawn(async (cx) => {
      while (loop && this.loop === loop && this.scope === scope && this.watching === dir && this.log?.path === path) {
        this.watchHandle = watchFolder(dir);
        const paths = await this.watchHandle;
        if (this.loop !== loop || this.scope !== scope || this.watching !== dir || this.log?.path !== path) break;
        if (!paths.length) { await cx.sleep(1000); continue; }
        if (paths.some((x) => norm(x) === norm(path) || norm(x) === norm(dir))) { this.dirty = true; this.tick(cx); }
      }
    });
  }

  async tick(cx) {
    // One step at a time; one that never ends (its program hung) is given up after 30 s.
    if (this.activity?.count && !this.activity.stale && Date.now() - this.screenAt > 10000) {
      this.activity.observe(null);
      cx.notify();
    }
    if (this.ticking && Date.now() - this.ticking < 30000) return;
    if (!shownNow(this.where)) { this.stop(); return; }
    const mine = this.ticking = Date.now();
    try { await this.step(cx); } finally { if (this.ticking === mine) this.ticking = 0; }
  }

  async step(cx) {
    const now = Date.now();
    const addr = wanted(this.where), loop = this.loop, tick = this.ticking;
    if (addr !== this.addr) this.bindSource(addr, null, "Checking the Claude Code session…", cx);
    const scope = this.scope;
    let k = terminals().find((x) => x.address === addr);
    // Some terminal lists omit process details. A live Claude still needs an
    // authoritative PID from hc get before it can be matched to a log.
    const needDetails = this.terminalProvider(k) && !k.labels?.["timeline.harness"] && k.foreground?.pid == null && k.pid == null;
    if (needDetails) {
      k = await this.terminalDetails(addr);
      if (this.loop !== loop || this.ticking !== tick || this.scope !== scope || this.paused || wanted(this.where) !== addr) return;
    }
    const pid = this.terminalPid(k);
    if (!pid) {
      const issue = this.machine ? "Remote terminal unavailable. Check the connection." : "Select a running Claude Code terminal.";
      if (this.sourceIssue !== issue) this.bindSource(addr, null, issue, cx);
      return;
    }
    if (this.where.terminal && !this.where.pane) {
      // Standalone mod panes may not receive their pane id. Never rename a
      // different terminal's pane or overwrite a custom title.
      const candidates = panes().filter(x => x.tab === activeTab() && x.mod === "timeline-terminal-chat");
      const title = "Timeline · " + addr;
      const unnamed = candidates.filter(x => !x.name);
      const pane = candidates.find(x => x.name === title) ?? (unnamed.length === 1 && unnamed[0].focused ? unnamed[0] : null);
      if (pane) {
        this.where.pane = pane.pane;
        if (!pane.name) run("pane.rename", { pane: pane.pane, name: title });
      }
    }
    this.p = providerOf(k, k.report);
    if (this.p.sdk) {
      const binding = cliBinding(k);
      if (this.diagrams.waiting) cx.spawn(async task => { if (await this.diagrams.run()) task.notify(); });
      return stepSDK(this, cx, dataDir(), addr, pid, () => {
        if (this.loop !== loop || this.ticking !== tick || this.scope !== scope || this.paused || wanted(this.where) !== addr) return false;
        const live = terminals().find(x => x.address === addr);
        return sdkProcess(live) && this.terminalPid(live) === pid && cliBinding(live)?.session === binding?.session;
      }, binding);
    }
    // /clear and /resume may change sessions without changing the terminal or even the PID.
    const cwd = k.foreground?.cwd ?? k.cwd;
    const machine = this.machine;
    // Don't pair a fresh remote footer with names cached before /resume.
    const verifyTasks = this.activity?.count && now - this.screenAt >= 2000;
    const reuse = machine && !this.sess?.workerPid && !verifyTasks && !this.sourceIssue && this.sess?.pid === pid && this.sess.path &&
      this.remoteCwd === cwd && now - this.remoteVerifiedAt < 3000;
    let failure;
    const s = reuse ? this.sess : await this.p.findSession(pid, this.sess, cwd, machine, k).catch(e => {
      failure = e; return null;
    });
    if (this.loop !== loop || this.ticking !== tick || this.scope !== scope || this.paused || wanted(this.where) !== addr) return;
    const verifiedPid = needDetails ? pid : null;
    if (!s || s.pid !== pid || !s.id || (s.machine ?? null) !== machine || this.terminalPid(terminals().find((x) => x.address === addr), verifiedPid) !== pid) {
      const issue = machine ? "Could not verify Claude Code on " + machine +
        (failure?.code === "NO_RUNTIME" ? ". Install Node.js or Python 3 there." : ". Check the connection and Claude config directory on that machine.")
        : "Could not verify this terminal’s local Claude Code session.";
      if (this.sourceIssue !== issue) this.bindSource(addr, null, issue, cx);
      return;
    }
    if (this.sourceIssue || s.id !== this.sess?.id || s.pid !== this.sess?.pid || s.workerPid !== this.sess?.workerPid || s.cwd !== this.sess?.cwd || s.path !== this.sess?.path) {
      this.bindSource(addr, s, null, cx);
    }
    if (machine && !reuse) { this.remoteVerifiedAt = now; this.remoteCwd = cwd; }
    this.verifiedPid = verifiedPid;
    const current = this.currentTarget();
    if (!current()) return;
    const a = agents().find((x) => x.address === addr);
    // Herdr can say working after the turn ended while background work runs (a monitor): the
    // screen says which (live.js background), and then the chat is free, with a quiet mark.
    const raw = a?.status ?? k.report?.state ?? k.status?.state ?? (typeof k.status === "string" ? k.status : null);
    if (raw !== "working") this.bg = null;
    let status = raw === "working" && this.bg ? "idle" : raw;
    const moved = status !== this.status;
    this.status = status;
    let changed = moved;
    // A hidden view drops its watch. On return the session can be identical but the log newer.
    if (!machine && this.loop && this.log && !this.watching) { this.watch(cx); this.dirty = true; this.screenAt = 0; }
    // The log: when the folder watch says it changed, and now and then while Claude works.
    // /model and /effort can finish without a working state or a folder event.
    // Keep a bounded fast poll even if the first idle read retires the send.
    const checkingModel = Boolean(this.modelWatch) || now < this.modelReadUntil;
    this.restoreHolds();
    const checkingSend = this.pending_sends.some(p => !p.retired && now - p.dispatchedAt < SEND_WINDOW);
    // watchFolder is local only. Follow the remote byte cursor, with a quieter
    // idle cadence, and revalidate independently before every write.
    const busy = this.search || status === "working" || status === "blocked";
    const poll = checkingModel || checkingSend ? 750 : busy ? (machine ? 1500 : 3000) : machine ? 4500 : Infinity;
    if (this.log && (this.dirty || moved || now - this.readAt >= poll)) {
      if (await this.readLog(cx, moved)) changed = true;
      if (!current()) return;
    }
    // The screen: the question while it asks, the spinner while it works, the status lines.
    // Until delivery is resolved, keep checking even when the initial hc send is still pending.
    const watchingTasks = this.activity.count > 0 || this.menu?.kind === "activity";
    const every = this.waitingForPrompt || checkingModel || this.stopRequest ? 500 : this.activeSend() || this.activity.recheck ? 1000 : raw === "working" ? 2000 :
      status === "blocked" || this.dialog ? 1500 : watchingTasks ? 2000 : 20000;
    if (moved || now - this.screenAt >= every) {
      this.screenAt = now;
      const screen = await this.p.send.readScreen(this.sourceIO(cx), addr);
      if (!current() || this.ticking !== tick) return;
      if (raw === "working") {
        const bg = this.p.screen.background(screen);
        if ((bg?.label ?? null) !== (this.bg?.label ?? null)) { this.bg = bg; changed = true; }
        const now2 = bg ? "idle" : "working";
        if (now2 !== status) { status = now2; this.status = status; if (this.log) this.rebuild(cx); }
      }
      // A question on screen, reported blocked or not (a confirm like "Switch model?" isn't).
      const d = status === "working" ? null : this.p.screen.dialogOn(screen, status === "blocked");
      this.activity.observe(d ? null : this.p.screen.backgroundActivity(screen));
      if (!this.activity.visible && this.menu?.kind === "activity") this.closeMenu(cx);
      if ((d?.sig ?? null) !== (this.dialog?.sig ?? null)) {
        // A native confirmation must not leave an invisible picker eating its keys.
        if (d && ["model", "reading", "activity"].includes(this.menu?.kind)) {
          this.closeMenu(cx);
          this.focusInput();
        }
        this.dialog = d; this.dialogAt = Date.now();
        if (!this.menu) { this.drawerOn = null; this.drawerWant = null; }
      }
      this.dialogKind = this.p.screen.dialogKind(this.dialog, this.pendingTool);
      this.spin = status === "working" ? this.p.screen.spinner(screen) : null;
      // A question covers the status lines: keep the last ones read.
      // (its own words, like "Switching to Sonnet 5.5", aren't the status line).
      this.acceptStatusLine(d ? {} : this.p.screen.statusLine(screen));
      if (this.waitingForPrompt && !this.held() && this.p.screen.promptBody(screen)) this.waitingForPrompt = false;
      if (!this.held()) await this.checkDelivery(screen, cx);
      if (!current()) return;
      if (this.stopRequest) {
        await this.checkStop(screen, cx);
        if (!current()) return;
      }
      changed = true;
    }
    for (const p of this.pending_sends) {
      if (p.state === "unconfirmed" && p.sawWork && p.stopRequested) this.releaseHold(p);
    }
    this.refreshUsage(cx, moved);
    if (this.usageOpen) this.refreshCompact(cx);
    // The queue: the next message once Claude is free.
    const q = this.queue();
    if (q.length && !this.queueFailed(q[0]) && this.queueIdle()) {
      this.sendNow(q[0], cx, false, { queueIndex: 0 });
      changed = true;
    }
    // A running turn's clock: a frame a second while it shows. A picture copied for its thumbnail.
    if (status === "working" || status === "blocked" || this.redraw) { changed = true; this.redraw = false; }
    // Diagrams scrolled into view and not made yet (mermaid.js): made now, the chat redrawn after.
    if (this.diagrams.waiting) cx.spawn(async (cx) => { if (await this.diagrams.run()) cx.notify(); });
    if (changed) cx.notify();
  }

  async readLog(cx, moved = false) {
    // A send can race a folder notification. Never append the same range twice.
    if (this.readingLog?.log === this.log) return this.readingLog.task;
    const reader = this.readingLog = { log: this.log };
    try { return await (reader.task = this.readLogRange(cx, moved)); }
    finally { if (this.readingLog === reader) this.readingLog = null; }
  }

  async readLogRange(cx, moved) {
    this.dirty = false; this.readAt = Date.now();
    const log = this.log, end = log.end, first = end == null;
    if (first) { this.loading = true; cx.notify(); }
    try {
      const more = await log.more(first ? this.pendingLogStart() : undefined);
      if (log !== this.log) return false;
      if ((more || first) && this.activity && this.p.backgroundTasks) {
        const tasks = this.p.backgroundTasks(log.records);
        if (this.activity.read(tasks, first || log.end < end)) this.screenAt = 0;
      }
      if (more || first || moved || this.rebaseDelivery) this.rebuild(cx);
      const recovered = this.readError != null;
      this.readError = null;
      return more || first || moved || recovered;
    } catch (e) {
      if (log !== this.log) return false;
      const error = String(e?.message ?? e);
      this.bindSource(this.addr, null, "Could not read the conversation log.", cx);
      this.readError = error;
      return true;
    } finally { if (log === this.log) this.loading = false; }
  }

  rebuild(cx) {
    if (!this.log) return;
    const live = this.status === "working" || this.status === "blocked";
    const tl = this.p.buildTimeline(this.log.records, { live, cwd: this.sess?.cwd });
    // Extend only the older end of the snapshot. Repeated text is common,
    // and a new prompt arriving at the tail must not shift the current entry.
    if (this.histRows && this.log.prepended > this.histAbove) {
      const added = this.log.prepended - this.histAbove;
      const count = tl.historyPositions.findIndex(i => i >= added);
      this.histRows.unshift(...tl.history.slice(0, count < 0 ? undefined : count));
      this.histAbove = this.log.prepended;
    }
    const previousModel = this.modelState();
    this.tl = tl; this.rows = tl.rows.filter((r) => !this.withdrawn.has(r.key)); this.model = tl.model; this.usage = tl.usage; this.todos = tl.todos;
    this.acceptModelReceipts(modelReceipts(this.rows, this.log.records, this.log.prepended), previousModel);
    this.pendingTool = tl.pending;
    this.askPending = tl.pending?.name === "AskUserQuestion";
    this.dialogKind = this.p.screen.dialogKind(this.dialog, this.pendingTool);
    this.claimSent();
    const keys = new Set(this.rows.map((r) => r.key));
    if (this.seen && (!this.pinned || this.search)) for (const key of keys) if (!this.seen.has(key)) this.fresh++;
    this.seen = keys;
  }

  rememberDelivery() {
    if (!this.sessionKey) return;
    const pending = this.pending_sends.filter(p => p.dispatchedAt != null && !p.retired);
    if (!pending.length && !this.lastSent) return;
    this.deliveries ??= new Map();
    this.deliveries.set(this.sessionKey, { pending, last: this.lastSent, seq: this.sendSeq, claimed: this.claimed });
  }

  resumeDelivery(key) {
    const saved = this.deliveries?.get(key);
    if (!saved) return;
    this.deliveries.delete(key);
    this.pending_sends = saved.pending.filter(p => !p.failed);
    this.lastSent = saved.last;
    this.sendSeq = saved.seq;
    this.claimed = saved.claimed;
    // Reopening a long log can load a different tail. Keep the dispatch
    // boundary without retaining whole transcripts for inactive tabs.
    this.rebaseDelivery = true;
  }

  sharedHolds() {
    return this.sessionKey ? shared(QUEUE)?.[holdKey(this.sessionKey)] ?? [] : [];
  }

  // Another Console may dispatch, confirm or dismiss a message while this one stays open.
  // Adopt its markers before reading the log, so either view can finish delivery.
  restoreHolds() {
    const holds = this.sharedHolds();
    const released = p => p?.hold && !holds.some(h => h.hold === p.hold);
    if (released(this.lastSent)) this.lastSent = null;
    if (this.pending_sends.some(released)) this.pending_sends = this.pending_sends.filter(p => !released(p));
    // shared.json is saved in the background. After an abrupt exit a snapshot
    // can still contain the dispatched head but no marker. Never guess on cold open.
    this.visited ??= new Set();
    const cold = !this.visited.has(this.sessionKey);
    this.visited.add(this.sessionKey);
    if (cold && !holds.length) {
      const q = this.queue();
      if (q.length && !this.queueFailed(q[0])) {
        Object.assign(queueRows.get(q[0]), { failed: true, review: true });
        this.setQueue(q);
      }
    }
    for (const h of holds) {
      if (this.lastSent?.hold === h.hold || this.pending_sends.some(p => p.hold === h.hold)) continue;
      this.sendSeq = Math.max(this.sendSeq, h.at);
      this.pending_sends.push({ ...h, state: "unconfirmed", recovered: true, images: [],
        text: "Previous submission · check the terminal" });
      this.rebaseDelivery = this.dirty = true;
    }
  }

  releaseHold(p, key = this.sessionKey) {
    if (!p?.hold || !key) return;
    const all = { ...shared(QUEUE) }, slot = holdKey(key);
    if (!all[slot]?.some(h => h.hold === p.hold)) return;
    all[slot] = all[slot].filter(h => h.hold !== p.hold);
    if (!all[slot].length) delete all[slot];
    setShared(QUEUE, all);
  }

  dropPending(p) {
    this.pending_sends = this.pending_sends.filter((x) => x !== p);
    if (!p.key) this.releaseHold(p);
  }

  clearLast() {
    this.releaseHold(this.lastSent);
    this.lastSent = null;
  }
  dismissPending(p, cx) {
    if (this.stopRequest?.job === p) this.stopRequest = null;
    this.dropPending(p); cx.notify();
  }

  /** The most recent typed message, including one logged before the terminal replied.
   *  An unconfirmed bubble is not an active send. See stopCandidate for early Esc. */
  activeSend() {
    return this.pending_sends.findLast((p) => p.position != null && p.state !== "unconfirmed") ?? this.lastSent;
  }

  pendingLogStart() {
    const queued = this.queue().map(m => queueRows.get(m).cursor);
    const ends = [...this.pending_sends, ...queued].map(p => p?.logEnd).filter(Number.isSafeInteger);
    return ends.length ? Math.min(...ends) : undefined;
  }

  // An image can evict the previous prompt. Prefer the original byte boundary
  // or the last record before dispatch, including a reply after that prompt.
  dispatchPosition(cursor, above) {
    if (cursor.logEnd != null && this.log.start === cursor.logEnd) return -above;
    if (cursor.lastRecord) {
      const index = this.log.indexOfRecord?.(cursor.lastRecord);
      if (index >= 0) return index + 1 - above;
    }
    const prev = this.rows.find(r => r.key === cursor.after);
    if (prev) return prev.recordIndex + 1 - above;
    if (!cursor.after && !this.log.start) return cursor.position;
    return null;
  }

  claimSent() {
    const above = this.log.prepended ?? 0;
    if (this.rebaseDelivery) {
      this.rebaseDelivery = false;
      for (const job of this.pending_sends) {
        if (job.position == null) continue;
        const position = this.dispatchPosition(job, above);
        if (position != null) job.position = position;
        else if (this.log.start) job.position = this.log.records.length - above;
      }
      if (this.lastSent) {
        const row = this.rows.find(r => r.key === this.lastSent.key);
        if (row) this.lastSent.recordIndex = row.recordIndex - above;
      }
    }
    // A paste can return an error after Claude recorded the message on a different tab.
    // Match these recoverable rows by the same dispatch cursor as live submissions.
    const queue = this.queue();
    const candidates = [...this.pending_sends];
    for (const m of queue) {
      const cursor = queueRows.get(m).cursor;
      if (!cursor) continue;
      const position = this.dispatchPosition(cursor, above);
      if (position != null) candidates.push({ ...m, ...cursor, queued: m, position });
    }
    candidates.sort((a, b) => a.at - b.at);
    const accepts = (job, row) => job.recovered
      ? this.p.send.matchesStamp(job, row, messageStamp)
      : this.p.send.matchesReceipt(job, row);
    for (const { row, bubble } of claimRows(this.rows, candidates, this.claimed, above, accepts)) {
      this.claimed.add(row.key);
      bubble.key = row.key;
      if (bubble.queued) {
        queue.splice(queue.indexOf(bubble.queued), 1);
        this.setQueue(queue);
        bubble.submitted = true;
      } else this.dropPending(bubble);
      this.clearLast();
      if (bubble.recovered) bubble.submitted = true;
      bubble.state = "recorded";
      bubble.recordIndex = row.recordIndex - above;
      this.lastSent = bubble;
    }
    if (this.lastSent && (this.tl.lastResponse - above >= this.lastSent.recordIndex ||
        !this.rows.some((r) => r.key === this.lastSent.key))) this.clearLast();
  }

  /** Observe the prompt while a message is in flight. A local command may be working well
   *  before it's logged. Once idle, read the transcript AFTER the screen: a fast reply can
   *  already have left a grey suggestion in the box before the folder watch fires. */
  async checkDelivery(screen, cx) {
    const p = this.activeSend() ?? this.pending_sends.findLast((x) => x.state === "unconfirmed" && !x.retired);
    if (!p) return;
    const prompt = this.p.screen.promptBody(screen)?.text;
    const working = this.status === "working" || Boolean(this.p.screen.spinner(screen));
    // A delivery acknowledgement can precede the first working status, especially for local commands.
    if (!working && p.state === "unconfirmed") return;
    if (working) p.sawWork = true;
    if (p.recovered && !p.key) return;
    if (working || !p.submitted || prompt == null) {
      p.state = deliveryState(p, { working, prompt });
      return;
    }
    if (this.log) {
      await this.readLog(cx);
      if (!this.log || this.readError || this.dirty || this.log.end !== this.log.size || p !== this.activeSend()) return;
    }
    if (this.interrupting) return;
    if (this.log && !p.recovered && takenBack({ candidate: p, prompt, working, lastResponse: this.tl.lastResponse - (this.log.prepended ?? 0) }) &&
        this.p.send.returnedPrompt(p, prompt)) {
      await this.takeBack(p, prompt, cx);
      return;
    }
    for (const waiting of this.pending_sends) waiting.state = deliveryState(waiting, { working, prompt });
    // A stale idle sample can precede the first working frame. A local
    // command may finish with only its command receipt and no working frame.
    if (p === this.lastSent) {
      // A short turn can go straight to done with only the user's receipt.
      // Require another free prompt after the grace period, never a timer alone.
      p.idleSince ??= Date.now();
      if (p.sawWork || p.command || p.stopRequested || Date.now() - p.idleSince >= 3000) this.clearLast();
    }
  }

  finishTracking(p) {
    if (p === this.lastSent) this.clearLast();
    else { p.state = "unconfirmed"; p.retired = true; this.releaseHold(p); }
  }

  restore(p, cx) {
    const draft = prependDraft(p, { text: this.text(), images: this.images });
    this.setText(draft.text, cx, draft.images);
    this.focusInput();
  }

  /** A take-back is inferred, so leave a different/newly edited prompt alone. No key is
   *  delivered to another terminal, a question or a turn that has started in the meantime. */
  async takeBack(p, prompt, cx) {
    if (this.editing) return;
    const io = this.sourceIO(cx), addr = this.addr, scope = this.scope, current = this.currentTarget();
    this.takingBack = true;
    try {
      const now = await this.p.send.stateOf(io, addr);
      if (!now.live || now.status === "working" || now.status === "blocked") return;
      const again = this.p.screen.promptBody(await this.p.send.readScreen(io, addr));
      if (!current() || p !== this.activeSend()) return;
      // Do not let a later poll turn a newly typed draft into our returned message.
      if (again?.text !== prompt) { this.finishTracking(p); return; }
      if (this.dirty || this.sending) return;
      io.returned = { job: p, prompt };
      const cleared = await io.hc(["keys", addr, "ctrl+c"]).catch(() => null);
      if (!current() || p !== this.activeSend()) return;
      if (cleared?.code !== 0) {
        this.finishTracking(p);
        this.note = "Couldn't clear the returned text. Check the terminal.";
        return;
      }
      if (this.stopRequest?.job === p) this.stopRequest = null;
      this.dropPending(p);
      if (p.key) {
        this.withdrawn.add(p.key);
        this.rows = this.rows.filter((r) => r.key !== p.key);
        this.clearLast();
      }
      const typed = this.text().trim();
      this.restore(p, cx);
      this.note = typed ? "Taken back: the message is in the box again, above what you were typing" : "Taken back: the message is in the box again";
    } finally { if (scope === this.scope) { this.takingBack = false; this.screenAt = 0; } }
  }

  queue(key = this.sessionKey) {
    if (this.sess?.sdk) return (this.sdkData?.queue ?? []).map(m => ({ ...m, images: m.images ?? [] }));
    if (!key) return [];
    return ((shared(QUEUE) ?? {})[key] ?? []).map((row, i) => {
      const message = asMessage(row);
      queueRows.set(message, { scope: this.scope, id: row?.id ?? "legacy-" + i, failed: !!row?.failed, cursor: row?.cursor, review: row?.review });
      return message;
    });
  }

  setQueue(list, key = this.sessionKey, dispatch = null) {
    if (!key) return;
    const all = { ...(shared(QUEUE) ?? {}) };
    if (!list.length) delete all[key];
    else all[key] = list.map(m => {
      const row = queueRows.get(m);
      return { ...asMessage(m), id: row?.id ?? (Date.now() + "-" + (++queueSerial)), failed: !!row?.failed, cursor: row?.cursor, review: row?.review };
    });
    if (dispatch) {
      // A steer can overlap a paste from a different view with the same local counter.
      const holds = all[holdKey(key)] ?? [];
      for (const h of holds) {
        if (h.at >= dispatch.at) dispatch.at = this.sendSeq = Math.max(this.sendSeq, h.at) + 1;
      }
      const { at, dispatchedAt, command, images, text } = dispatch;
      const hold = dispatch.hold = dispatchedAt + "-" + (++queueSerial) + "-" + at;
      const stamp = messageStamp(this.p.send.receiptText(text, images.length));
      all[holdKey(key)] = [...holds,
        { ...dispatchCursor(dispatch), dispatchedAt, command, hold, stamp, imageCount: images.length }];
    }
    setShared(QUEUE, all);
    if (key === this.sessionKey) {
      if (all[key]?.[0]?.failed) this.note = (all[key][0].cursor || all[key][0].review) ? STEER_ERROR : QUEUE_ERROR;
      else if (this.note === QUEUE_ERROR || this.note === STEER_ERROR) this.note = null;
    }
  }

  /** Never apply a delayed click to a replacement, including a duplicate with identical text. */
  sameQueued(message, expected) {
    if (!message) return false;
    if (!expected) return true;
    const row = queueRows.get(expected);
    return row?.scope === this.scope && queueRows.get(message)?.id === row.id &&
      message.text === expected.text && message.images.length === expected.images.length &&
      message.images.every((p, i) => p === expected.images[i]);
  }

  queueFailed(m) { return !!queueRows.get(m)?.failed; }
  queueUncertain(m) { const r = queueRows.get(m); return !!(r?.cursor || r?.review); }

  awaitingReceipt() {
    return this.sharedHolds().length > 0 || !!this.lastSent || this.pending_sends.some(p => p.position != null && !p.retired &&
      !(p.state === "unconfirmed" && p.sawWork && p.stopRequested));
  }

  queueIdle() {
    return !this.waitingForPrompt && !this.awaitingReceipt() && (this.status === "idle" || this.status === "done") && !this.held() && !this.editing &&
      !this.sending && !this.interrupting && !this.loading && !this.takingBack && this.sourceReady();
  }

  canSteer(m) {
    if (this.p?.sdk) return false;
    const text = this.p.send.cleanText(m?.text);
    return Boolean(!this.queueUncertain(m) && (text || m?.images?.length) && !/^[!/]/.test(text) && this.status === "working" &&
      !this.held() && !this.editing && !this.sending && !this.interrupting &&
      !this.loading && !this.takingBack && this.sourceReady());
  }

  // ------------------------------------------------------------------ the command list

  cacheKey() {
    const cwd = this.sess?.cwd;
    return this.machine ? JSON.stringify([this.machine, this.sess?.root, cwd]) : cwd;
  }

  /** Built-ins are available immediately. Scan skills on the agent host only. */
  scanDisk(cx) {
    const cwd = this.sess?.cwd, commands = this.p.commands, machine = this.machine, key = this.cacheKey();
    if (!cwd || Date.now() - (catalogs.get(key)?.at ?? 0) < 20000) return;
    const catalog = commands.fallback(), scope = this.scope;
    const scan = { at: Date.now(), catalog: catalogs.get(key)?.catalog ?? catalog, loading: true };
    catalogs.set(key, scan);
    cx.spawn(async (cx) => {
      const found = await commands.scan(cwd, machine).catch(() => []);
      if (catalogs.get(key) !== scan) return;
      catalogs.set(key, { at: Date.now(), catalog: commands.withFound(catalog, found) });
      if (scope !== this.scope || this.menu?.kind !== "slash") return;
      this.updateMenu(); cx.notify();
    });
  }

  /** The folder's files for the @ menu (git's list, else the top two levels), kept a minute. */
  loadFiles(cx) {
    const cwd = this.sess?.cwd;
    if (!cwd || this.filesLoading) return;
    const machine = this.machine, key = this.cacheKey();
    const had = fileLists.get(key);
    if (had && Date.now() - had.at < 60000) return;
    const scope = this.scope;
    this.filesLoading = true;
    cx.spawn(async (cx) => {
      let files = [];
      const r = await exec("git", ["-c", "core.quotepath=false", "ls-files", "--cached", "--others", "--exclude-standard"], { cwd, on: machine, timeout: 8000 }).catch(() => null);
      if (r?.code === 0) files = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 20000);
      else if (machine) files = await remoteFiles(machine, cwd).catch(() => []);
      else {
        for (const n of (await readdir(cwd).catch(() => [])) ?? []) {
          if (n.startsWith(".")) continue;
          const sub = await readdir(`${cwd}/${n}`).catch(() => null);
          if (sub) for (const m of sub.slice(0, 200)) files.push(`${n}/${m}`); else files.push(n);
        }
      }
      fileLists.set(key, { at: Date.now(), files });
      if (scope !== this.scope) return;
      this.filesLoading = false;
      if (this.menu?.kind === "at") this.updateMenu();
      cx.notify();
    });
  }

  // ------------------------------------------------------------------ the composer

  /** The composer's message: its text with "[Image k]" where each picture sits (send.js). */
  text() { return this.slash ? this.single.value() : contentToMessage(this.input.content()).text; }
  /** Puts a message in the composer; `images` are the pictures its marks point at. */
  setText(v, cx, images = this.images) {
    this.endHistory();
    const slash = !this.p?.sdk && !this.answering() && !this.excerpt && !images.length && (Boolean(menuOf(v)?.kind === "slash") || (/^\/\S*( [^\n]*)?$/.test(v) && this.slash));
    const content = messageToContent(slash ? "" : v, slash ? [] : images, () => `img-${++this.tokenN}`);
    this.input.set_value(content);
    this.images = contentToMessage(content).images;
    this.draftPics?.keep(this.images);
    this.single.set_value(slash ? v : "");
    this.slash = slash;
    const end = slash ? v.length : content.text.length;
    (slash ? this.single : this.input).set_selected_range({ start: end, end });
    this.updateMenu();
    cx?.notify();
  }
  focusInput() { (this.search ? this.searchInput : this.slash ? this.single : this.input).focus(); }

  /** What the empty box says: what a message does now (queue, decline, answer, keep planning). */
  placeholderNow() {
    if (this.p?.sdk) return this.status === "working"
      ? (this.sdkData?.controls?.steer && !this.sdkData.nativeWait && this.mw >= fs(510) ? "working" : "compactWorking") : "idle";
    const short = this.mw > 0 && this.mw < fs(510);
    if (this.status === "blocked" && this.dialog) {
      if (this.askPending) return short ? "compactAsk" : "ask";
      if (this.dialogKind === "permission") return short ? "compactPermission" : "permission";
      if (this.dialogKind === "plan") return short ? "compactPlan" : "plan";
    }
    if (this.status === "working") {
      return short ? "compactWorking" : "working";
    }
    return "idle";
  }

  // Keep one native editor through ready, sending, working and questions.
  // Replacing it to change a hint can lose focus between Enter and Esc.
  makeInputs() {
    // Only the native editor sees IME preedit. A separate label over the
    // editor would stay visible until the first Chinese character is committed.
    const s = this.input = TextareaState.new({ placeholder: placeholders(this.p.name).idle });
    s.set_auto_grow(1, 8);
    s.on("submit", (e, cx) => this.nativeSubmit(s, e, cx));
    s.on("change", (_e, cx) => {
      const before = this.promptCaret;
      const platform = window()?.platform;
      const candidate = !this.p?.sdk && before?.input === s && this.histAt < 0 && !this.slash && !this.uploading &&
        (platform === "macos" || this.machine) && pastedPath(before.text, s.content(), s.selected_range(), platform);
      this.typed(cx, candidate);
      if (candidate) this.offerPicture(candidate, cx);
      this.nativeEdit = before;
    });
    s.on("paste_other", (_e, cx) => this.pasteImage(cx));
    s.on("focus", () => { this.inputFocused = true; });
    s.on("blur", () => { this.inputFocused = false; this.pendingRecall = null; this.handledArrows.clear(); });
  }

  // Some hosts deliver a native submit instead of the bound action. GPUI
  // emits change first, with a newline in place of the selection. Undo only
  // that exact edit, including any replaced tokens, never a draft newline.
  nativeSubmit(input, event, cx) {
    const before = this.nativeEdit;
    this.nativeEdit = null;
    if (event.shift || input !== this.input || this.slash) return;
    if (before?.input === input) {
      const { start, end } = input.selected_range();
      const at = start - 1, text = input.value(), old = before.text;
      const tail = at + old.length - text.length + 1;
      if (start === end && at >= 0 && tail >= at && text[at] === "\n" &&
          text === old.slice(0, at) + "\n" + old.slice(tail)) {
        input.set_value(before.content);
        input.set_selected_range({ start: at, end: tail });
        this.syncImages();
        this.updateMenu();
      }
    }
    this.submit(cx, { steer: Boolean(event.secondary) });
  }

  /** Preserve literal newlines, inline file/image chips and the native UTF-16 selection. */
  snapshot() {
    const editor = this.slash ? this.single : this.input;
    return { slash: this.slash, content: editor.content(), range: editor.selected_range(), editing: this.editing, excerpt: this.excerpt };
  }

  restoreSnapshot(d, cx) {
    this.endHistory();
    this.slash = d.slash; this.editing = d.editing; this.excerpt = d.excerpt ?? null;
    this.input.set_value(d.slash ? "" : d.content);
    this.single.set_value(d.slash ? d.content : "");
    this.images = contentToMessage(this.input.content()).images;
    this.draftPics?.keep(this.images);
    (d.slash ? this.single : this.input).set_selected_range(d.range);
    this.updateMenu();
    cx.notify();
  }

  keepDraft() {
    if (!this.sessionKey) return;
    const d = this.histDraft ?? this.snapshot();
    // A preflight still waiting to dispatch will be refused after a switch. Keep its text too.
    const typing = this.pending_sends.filter((p) => p.position == null && !p.fromQueue && !p.fromPicker);
    if (this.sendJob && !this.sendJob.cancelled && !this.sendJob.fromQueue && !this.sendJob.fromPicker && this.sendJob.position == null && !typing.includes(this.sendJob)) typing.push(this.sendJob);
    if (typing.length) {
      let draft = contentToMessage(d.content);
      for (const p of typing.reverse()) draft = prependDraft(p, draft);
      drafts.set(this.sessionKey, { ...draft, excerpt: d.excerpt });
    } else if (this.sdkPrompt?.restore) drafts.set(this.sessionKey, { ...d, sdkPrompt: this.sdkPrompt });
    else if (d.content.text || d.editing != null || d.excerpt) drafts.set(this.sessionKey, d);
    else drafts.delete(this.sessionKey);
  }

  takeDraft(cx) {
    const d = drafts.get(this.sessionKey);
    if (d?.sdkPrompt && this.sess?.sdk) this.sdkPrompt = d.sdkPrompt;
    if (d?.content) this.restoreSnapshot(d, cx);
    else { this.excerpt = d?.excerpt ?? null; this.setText(d?.text ?? "", cx, d?.images ?? []); }
  }

  endHistory() {
    this.pictureOffer = null;
    if (this.attachment?.replace) this.cancelAttachment();
    if (this.attachment) this.attachment.submit = null;
    this.histAt = -1; this.histRows = null; this.histDraft = null; this.histText = null;
    this.promptCaret = null; this.pendingRecall = null; this.nativeEdit = null;
  }

  /** A stable history while new messages arrive. Recalling /commands does not open a menu. */
  recall(key, cx) {
    this.pendingRecall = null;
    if (!this.histRows?.length) {
      this.histRows = [...(this.tl?.history ?? [])];
      this.histAbove = this.log?.prepended ?? 0;
      this.histDraft = this.snapshot();
    }
    if (key === "up" && this.histAt === this.histRows.length - 1) {
      if (this.log?.start && !this.paused) {
        this.pendingRecall = this.promptCaret;
        this.loadOlder(cx);
      }
      return;
    }
    this.histAt += key === "up" ? 1 : -1;
    if (this.histAt < 0) { this.restoreSnapshot(this.histDraft, cx); return; }
    const message = asMessage(this.histRows[this.histRows.length - 1 - this.histAt]);
    const content = messageToContent(message.text, message.images, () => "img-" + ++this.tokenN);
    const text = content.text;
    this.histText = text; this.excerpt = null;
    this.images = message.images; this.draftPics?.keep(this.images); this.pictureOffer = null; this.cancelAttachment();
    this.input.set_value(this.images.length ? content : text);
    const end = key === "up" && text.includes("\n") ? text.indexOf("\n") : text.length;
    this.input.set_selected_range({ start: end, end });
    this.rememberCaret(true);
    cx.notify();
  }

  /** After an edit: the pictures are the tokens left, numbered again in order. */
  syncImages() {
    const content = this.input.content();
    this.images = contentToMessage(content).images;
    this.draftPics?.keep(this.images);
    const spans = [...(content.tokens ?? [])].sort((a, b) => a.range.start - b.range.start);
    let k = 0;
    const labels = spans.map((s) => (isFileToken(s.token) ? s.token.label : `Image ${++k}`));
    if (spans.every((s, i) => s.token.label === labels[i])) return this.rememberCaret(false, content);
    const sel = this.input.selected_range();
    this.input.set_value({ text: content.text, tokens: spans.map((s, i) => ({ range: s.range, token: { ...s.token, label: labels[i] } })) });
    this.input.set_selected_range(sel);
    this.rememberCaret();
  }

  /** A picture put where the cursor is, as a token (pasted, dropped or picked). */
  addImage(path, cx) {
    if (this.slash) this.leaveSlash(cx, "");
    this.input.replace_with_token({ id: `img-${++this.tokenN}`, text: String(path), label: `Image ${this.images.length + 1}` });
    this.syncImages();
  }

  /** A file that isn't a picture, as a chip where the cursor is (its name; sent as "@path"). */
  addFile(path, cx) {
    if (this.slash) this.leaveSlash(cx, "");
    this.input.replace_with_token({ id: `file-${++this.tokenN}`, text: `@${mentionText(path, this.sess?.cwd ?? null, this.sess?.platform)}`, label: String(path).split(/[\\/]/).pop() });
    this.input.replace(" ");
  }

  /** A file chip clicked (its ✕): the chip goes. */
  removeFile(id, cx) {
    const content = this.input.content();
    const s = (content.tokens ?? []).find((x) => x.token.id === id);
    if (!s) return;
    const end = content.text[s.range.end] === " " ? s.range.end + 1 : s.range.end;
    const cut = end - s.range.start;
    this.input.set_value({ text: content.text.slice(0, s.range.start) + content.text.slice(end),
      tokens: content.tokens.filter((x) => x !== s).map((x) => (x.range.start > s.range.start ? { ...x, range: { start: x.range.start - cut, end: x.range.end - cut } } : x)) });
    this.input.set_selected_range({ start: s.range.start, end: s.range.start });
    this.typed(cx);
    this.focusInput();
  }

  /** A picture's ✕ in the composer: its token goes, and the marks after it count down. */
  removeImage(i, cx) {
    const { text, tokens = [] } = this.input.content();
    const image = tokens.filter(s => !isFileToken(s.token)).sort((a,b) => a.range.start - b.range.start)[i];
    if (!image) return;
    const { start, end } = image.range;
    const shift = n => n <= start ? n : n < end ? start : n - (end - start);
    const caret = this.input.selected_range();
    this.input.set_value({ text: text.slice(0, start) + text.slice(end),
      tokens: tokens.filter(s => s !== image).map(s => ({ token: s.token,
        range: { start: shift(s.range.start), end: shift(s.range.end) } })) });
    this.input.set_selected_range({ start: shift(caret.start), end: shift(caret.end) });
    this.draftHover = null;
    this.typed(cx);
    this.focusInput();
  }

  /** Each change: the menus follow the text; a / at the start moves to the one-row line. */
  typed(cx, path = null) {
    if (["model", "reading", "activity"].includes(this.menu?.kind)) this.closeMenu(cx);
    const v = this.slash ? this.single.value() : this.input.value();
    if (this.histAt >= 0 && !this.slash && v === this.histText) return;
    this.endHistory();
    if (this.p?.sdk) {
      if (!this.sdkPrompt?.restore) this.sdkPrompt = null;
      this.syncImages();
      if (this.sdkData?.controls) sdkTyped(this, cx, path);
      cx.notify();
      return;
    }
    if (!path && !this.answering() && !this.excerpt && !this.slash && !this.input.content().tokens?.length && /^\/[^\s\n]*$/.test(v)) {
      this.slash = true; this.single.set_value(v); this.single.set_selected_range({ start: v.length, end: v.length }); this.input.set_value("");
      const current = this.currentTarget();
      cx.timer.after(0, () => { if (current() && this.slash) this.single.focus(); });
    } else if (this.slash && !v.startsWith("/")) this.leaveSlash(cx, "");
    if (!this.slash) this.syncImages();
    if (this.slash || menuOf(v)?.kind === "slash") this.scanDisk(cx);
    if (path) this.closeMenu(cx); else this.updateMenu();
    if (this.menu?.kind === "at") this.loadFiles(cx);
    cx.notify();
  }

  leaveSlash(cx, add) {
    const v = this.single.value() + add;
    this.slash = false;
    this.input.set_value(v); this.input.set_selected_range({ start: v.length, end: v.length }); this.single.set_value("");
    const current = this.currentTarget();
    cx.timer.after(0, () => { if (current() && !this.slash) this.input.focus(); });
    this.updateMenu();
    cx.notify();
  }

  updateMenu() {
    const next = this.p?.sdk || this.answering() ? null : menuOf(this.text());
    const m = this.excerpt && next?.kind === "slash" ? null : next;
    if (this.menu && !["slash", "at"].includes(this.menu.kind) && !m) return;   // a chip's pick stays
    if (!m) { this.menu = null; this.drawerOn = null; this.drawerWant = null; return; }
    const key = this.cacheKey();
    if (m.kind === "slash") {
      const cat = catalogs.get(key)?.catalog ?? this.p.commands.fallback();
      const list = menuItems(cat, m.query, cat.commands.length, { inline: Boolean(m.inline) });
      const total = m.inline ? (cat?.commands ?? []).filter((c) => c.skill && c.source !== "MCP").length : cat?.commands.length ?? 0;
      const same = this.menu?.kind === "slash" && this.menu.query === m.query && this.menu.inline === Boolean(m.inline);
      const chosen = same && this.menu.at > 0 ? this.menu.items[this.menu.at]?.name : null;
      const at = chosen ? Math.max(0, list.findIndex(c => c.name === chosen)) : 0;
      this.menu = { kind: "slash", query: m.query, start: m.start, inline: Boolean(m.inline),
        items: list, at, total, loading: !!catalogs.get(key)?.loading };
    } else {
      const list = fileItems(fileLists.get(key)?.files ?? [], m.query, 40);
      this.menu = { kind: "at", query: m.query, start: m.start, items: list, at: 0 };
    }
    this.showDrawer(this.menu.kind);
  }

  /** A drawer comes in: drawn at opacity 0, then 1 (150 ms; render turns it on a frame later). */
  showDrawer(id) {
    if (this.drawerOn === id) return;
    this.drawerWant = id;
  }

  /** `outside`: a press outside a chip's card closed it, so that chip's own click right after
   *  doesn't open it again. */
  closeMenu(cx, outside = false) {
    if (this.menu?.kind === "activity" && this.activity) {
      this.activity.failed = this.activity.failed.filter(row => !this.menu.seen.has(row.id));
    }
    if (outside && this.menu) this.menuShut = { kind: this.menu.kind, at: Date.now() };
    this.menu = null; this.drawerOn = null; this.drawerWant = null; cx.notify();
  }
  justShut(kind) { return this.menuShut?.kind === kind && Date.now() - this.menuShut.at < 300; }

  pickMenu(i, cx, run = true) {
    if (this.p?.sdk && this.sdkData?.controls) return sdkPick(this, i, cx, run);
    const m = this.menu;
    if (!m) return;
    const item = m.items[i];
    if (item == null) return;
    if (m.kind === "slash" && m.inline) {
      // Mid-sentence: the skill's name goes in where the / is, as Claude Code's Tab puts it.
      const cur = this.text();
      this.menu = null; this.drawerOn = null; this.drawerWant = null;
      this.setText(`${cur.slice(0, m.start)}/${item.name} `, cx);
    } else if (m.kind === "slash") {
      const v = `/${item.name} `;
      this.menu = null; this.drawerOn = null; this.drawerWant = null;
      if (run && !item.hint && !this.p.commands.opensInTerminal(item.name, "x")) { this.setText(`/${item.name}`, cx); this.submit(cx); return; }
      this.setText(v, cx);
    } else if (m.kind === "at") {
      const cur = this.text();
      const v = `${cur.slice(0, m.start)}@${item.includes(" ") ? `"${item}"` : item} `;
      this.menu = null; this.drawerOn = null; this.drawerWant = null;
      this.setText(v, cx);
    } else if (m.kind === "mode") {
      this.pickMode(item, cx);
      return;
    } else if (m.kind === "model") {
      this.chooseModelSetting(m, "model", i, cx);
      return;
    }
    this.focusInput();
    cx.notify();
  }

  /** Which of ↑ ↓ Tab Esc keyDown would take now (keys.js). */
  // GPUI routes actions along the keyboard focus path. Listen above both
  // the transcript and the prompt, without claiming normal terminal keys.
  bindConsoleFind(root) {
    if (this.preview || this.menu?.kind === "reading" || this.menu?.kind === "model") return root;
    return root.track_focus(this.consoleFocus).key_context("TimelineTerminalChatView")
      // The log gives content coordinates, including its scroll offset. Pin
      // the location picker to the pointer in this unscrolled pane instead.
      .on_mouse_down("left", e => { this.filePoint = e.local_position; })
      .on_action("timeline-terminal-chat-ctrl-f", (_e, cx) => this.keyDown({ keystroke: "ctrl-f" }, cx))
      .on_key_down((e, cx) => {
        const k = e.keystroke ?? e.key;
        if (k === "ctrl-f" || (k === "f" && e.modifiers?.control) ||
            (k === "escape" && (this.filePicker || this.selectingCode.size)) ||
            (this.search && ["up", "down", "escape"].includes(k))) this.keyDown(e, cx);
      });
  }

  // The textarea handles vertical motion before the wrapper sees a key. Its
  // selection is in UTF-16, including chips. Remember it across parent renders:
  // even an unrelated repaint can land between a native move and key-up.
  rememberCaret(recalled = false, content = this.input.content()) {
    const { start, end } = this.input.selected_range();
    this.promptCaret = { input: this.input, text: content.text, content, start, end, recalled };
  }

  composerKeys(box) {
    const keys = this.wantedKeys();
    // A native textarea inserts a newline over the selection before "submit".
    // Take Enter first, leaving Shift+Enter and single-line fields to GPUI.
    if (!this.slash && !this.search && !this.menu?.fontKey) {
      keys.add("enter");
      keys.add("ctrl-enter");
    }
    this.nativeEdit = null;
    if (!this.slash && (this.promptCaret?.input !== this.input || this.promptCaret.text !== this.input.value())) this.rememberCaret();
    if (!this.menu && !this.slash && !this.search) {
      // Keep browsing until a real caret move or edit. The previous
      // frame's height cannot tell us how a newly recalled entry wraps.
      const { text, recalled, end } = this.promptCaret;
      if (text) {
        if (!recalled || (this.histAt === this.histRows.length - 1 && !this.log?.start)) keys.delete("up");
        if (!recalled || end !== text.length) keys.delete("down");
      }
    }
    const dispatch = (e, cx) => {
      const key = e.keystroke ?? e.key;
      if (key === "up" || key === "down") {
        if (!keys.has(key)) return;
        this.handledArrows.add(key);
      }
      this.keyDown(e, cx);
    };
    for (const key of KEYS) box.on_action(`timeline-terminal-chat-${key}`, (_e, cx) => {
      if (key === "enter" || key === "ctrl-enter") {
        cx.stop_propagation();
        this.submit(cx, { steer: key === "ctrl-enter" });
      } else dispatch({ keystroke: key }, cx);
    });
    return box.key_context(keyContext(keys)).on_key_down(dispatch)
      .on_key_up((e, cx) => this.promptMoved(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.promptMoved(null, cx));
  }

  promptMoved(e, cx) {
    const key = e?.keystroke ?? e?.key;
    // Direction changes can overlap. Consume each action's release once.
    const handled = this.handledArrows.delete(e?.key ?? key);
    if (this.menu || this.slash || this.preview || this.usageOpen || this.search) return;
    const before = this.promptCaret;
    const { start, end } = this.input.selected_range();
    if (before?.input !== this.input || before.start !== start || before.end !== end || before.text !== this.input.value()) {
      this.rememberCaret();
      if (before?.recalled) cx.notify();
      return;
    }
    if (handled && key === "up" && before.recalled) cx.notify();
    // No movement at the visual edge. Recheck eligibility (selection, IME,
    // history and logical boundaries) without replaying a bound action.
    if (!handled && (key === "up" || key === "down")) this.keyDown(e, cx);
  }

  wantedKeys() {
    if (this.search) return new Set(["up", "down", "escape", "ctrl-f"]);
    if (this.menu?.kind === "activity") return new Set(["escape", "ctrl-f"]);
    if (this.menu?.kind === "reading") return new Set(["escape"]);
    if (this.menu?.kind === "model") return new Set(["up", "down", "left", "right", "tab", "shift-tab", "escape"]);
    const editor = this.slash ? this.single : this.input;
    const keys = wantedKeys({ menu: this.menu, slash: this.slash, text: editor.value(), range: editor.selected_range(), histAt: this.histAt,
      history: this.histRows?.length || this.tl?.history?.length || (this.log?.start ? 1 : 0), preview: this.preview,
      usageOpen: this.usageOpen, sending: Boolean(this.sendJob || this.editing || (this.p?.sdk && (this.sending || this.sdkData?.approval))), working: this.status === "working", asking: this.dialogKind === "other",
      pending: Boolean(this.stopCandidate()) });
    if (this.filePicker || this.selectingCode.size || this.pictureOffer || this.attachment) keys.add("escape");
    if (this.answering() && !this.menu && !this.preview && !this.usageOpen) {
      const qs = this.p.askQuestions(this.pendingTool);
      if (qs.length > 1) { keys.add("alt-left"); keys.add("alt-right"); }
      const options = qs[this.askState().q]?.options ?? [];
      for (let i = 0; i < Math.min(options.length, 9); i++) keys.add("alt-" + (i + 1));
    }
    if (!this.preview) keys.add("ctrl-f");
    return keys;
  }

  /** The composer's keys: the menus' ↑ ↓ Tab Enter Esc, Alt+digit for a question's options,
   *  ↑ ↓ at the first/last line for history, Esc to stop. */
  keyDown(e, cx) {
    if (e.isComposing || e.composing || e.keyCode === 229) return false;
    const k = e.keystroke ?? e.key;
    if (this.filePicker && k === "escape") {
      this.filePicker = null; cx.notify(); cx.stop_propagation(); return true;
    }
    if (this.preview && k === "escape") { this.closePreview(cx); cx.stop_propagation(); return true; }
    if (!this.preview && (k === "ctrl-f" || (k === "f" && e.modifiers?.control &&
        !e.modifiers.shift && !e.modifiers.alt && !e.modifiers.platform))) {
      this.openSearch(cx); cx.stop_propagation(); return true;
    }
    if (this.search) {
      if (k === "escape") this.closeSearch(cx);
      else if (k === "up" || k === "down") this.moveSearch(k === "up" ? -1 : 1, cx);
      else return false;
      cx.stop_propagation(); return true;
    }
    if (this.usageOpen && k === "escape") { this.closeUsage(cx); cx.stop_propagation(); return true; }
    const m = this.menu;
    if (this.p?.sdk && this.sdkData?.controls && sdkKey(this, k, cx)) return true;
    if (m?.kind === "reading") return readingKey(this, k, cx);
    if (m?.kind === "model" && k !== "escape" && this.wantedKeys().has(k)) return this.moveModelChoice(m, k, cx);
    if (m && m.items.length && (k === "up" || k === "down")) {
      m.at = (m.at + (k === "down" ? 1 : m.items.length - 1)) % m.items.length; this.menuJump = true; cx.stop_propagation(); cx.notify(); return true;
    }
    if (k === "shift-tab" && !this.slash) { if (!this.p?.sdk) this.cycleMode(cx); cx.stop_propagation(); return true; }
    if (m && k === "tab") { this.pickMenu(m.at, cx, false); cx.stop_propagation(); return true; }
    if (m && k === "escape") { this.closeMenu(cx); cx.stop_propagation(); return true; }
    if (k === "escape" && (this.pictureOffer || this.attachment)) {
      this.pictureOffer = null; this.cancelAttachment();
      cx.notify(); cx.stop_propagation(); return true;
    }
    if (k === "escape" && this.selectingCode.size) {
      this.toggleCode([...this.selectingCode].at(-1), cx);
      cx.stop_propagation(); return true;
    }
    if (!m && k === "escape" && this.editing) { this.cancelEdit(cx); cx.stop_propagation(); return true; }
    if (!m && k === "escape" && this.dialog && this.dialogKind === "other") { this.cancelDialog(cx); cx.stop_propagation(); return true; }
    if (!m && this.answering() && (k === "alt-left" || k === "alt-right")) {
      this.askGo(k === "alt-left" ? -1 : 1, cx); cx.stop_propagation(); return true;
    }
    const digit = /^alt-([1-9])$/.exec(k);
    if (digit) {
      const n = Number(digit[1]);
      if (this.answering()) this.askPick(n - 1, cx);
      else if (this.dialog && this.dialog.options.some((o) => o.n === n)) this.answerOption(n, cx);
      cx.stop_propagation();
      return true;
    }
    if (!m && (k === "up" || k === "down") && this.wantedKeys().has(k)) {
      this.recall(k, cx);
      cx.stop_propagation();
      return true;
    }
    if (!m && k === "escape" && (this.sendJob || this.status === "working" || (this.p?.sdk && (this.sending || this.sdkData?.approval)) || this.stopCandidate())) {
      this.stopTurn(cx); cx.stop_propagation(); return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ sending

  /** Enter or Send: what it does depends on what Claude is doing. Working: queued (steer: typed
   *  in now, read at Claude's next step). A question: the answer, or for a permission, "no, do
   *  this instead". A command that draws in the terminal switches there. */
  submit(cx, { steer = false } = {}) {
    if (this.search) return;
    if (this.uploading) {
      if (this.attachment) this.attachment.submit ??= { steer };
      return;
    }
    this.pictureOffer = null;
    if (this.menu?.kind === "activity") this.closeMenu(cx);
    if (this.menu?.kind === "reading") { this.closeMenu(cx); return; }
    if (!this.sourceReady() || (steer && this.held() && !this.editing)) return;
    if (this.p?.sdk) {
      if (this.sdkData?.controls && sdkEnter(this, cx)) return;
      const quote = this.excerpt ? quoted(this.excerpt.source, this.excerpt.text) : "";
      return dispatchSDK(this, cx, dataDir(), { text: quote + this.text(), steer });
    }
    if (this.menu?.kind === "model") {
      const m = this.menu;
      if (!m.slider) this.chooseModelSetting(m, "model", m.at, cx);
      else if (m.eff >= 0 && m.efforts[m.eff] !== m.effort) this.chooseModelSetting(m, "effort", m.eff, cx);
      else this.closeMenu(cx);
      return;
    }
    // Quotes are separate from the editor, so ordinary editing, history and
    // image tokens cannot corrupt them. Serialize only on explicit submission.
    if (this.excerpt && !this.editing && this.held()) {
      this.note = "Answer in the terminal or remove the quote before answering this question.";
      cx.notify(); return;
    }
    const message = () => this.p.send.cleanText((this.excerpt ? quoted(this.excerpt.source, this.excerpt.text) : "") + this.text());
    // During an edit Enter saves the literal text, even if a dialog or suggestion appeared.
    // Tab still completes a command or mention explicitly.
    if (this.editing) {
      const text = message();
      if (text || this.images.length) this.finishEdit(cx, { text, images: [...this.images] });
      return;
    }
    if (this.menu?.kind === "mode" && !this.text().trim()) {
      this.pickMenu(this.menu.at, cx);
      return;
    }
    if (!this.excerpt && this.menu && ["slash", "at"].includes(this.menu.kind) && this.menu.items.length && !/\s/.test(this.text().slice(1))) {
      const it = this.menu.items[this.menu.at];
      if (this.menu.kind === "at" || (it && `/${it.name}` !== this.text())) { this.pickMenu(this.menu.at, cx); return; }
    }
    const text = message();
    const images = [...this.images];
    if (images.length && this.status === "blocked" && (this.askPending || this.dialogKind === "permission" || this.dialogKind === "plan")) {
      this.note = "This answer only takes text. Send pictures after the question closes.";
      cx.notify(); return;
    }
    if (this.status === "blocked" && this.askPending) { this.askSubmit(text, cx); return; }
    if (!text && !images.length) return;
    const clear = () => {
      const commandLine = this.slash;
      this.excerpt = null; this.setText("", cx, []); this.note = null; this.histAt = -1; this.menu = null; this.drawerOn = null; this.drawerWant = null;
      if (commandLine) this.focusInput();
    };
    if (this.status === "blocked" && this.dialog && (this.dialogKind === "permission" || this.dialogKind === "plan")) {
      if (this.settling()) return;
      clear();
      this.sendNow({ text, images: [] }, cx, false, { decline: this.dialog.sig });
      return;
    }
    if (text.startsWith("/") && !images.length) { clear(); this.sendCommand(text, cx); return; }
    if (steer && this.canSteer({ text, images })) { clear(); this.sendNow({ text, images }, cx, true); return; }
    if (!this.queueIdle() || this.queue().length) {
      this.setQueue([...this.queue(), { text, images }]); clear(); this.pinned = true; cx.notify(); return;
    }
    clear();
    this.sendNow({ text, images }, cx, false);
  }

  sendNow(m, cx, steer, { queueIndex = null, decline = null, fromPicker = false } = {}) {
    if (!this.sourceReady()) return;
    const fromQueue = queueIndex != null, key = this.sessionKey;
    if (!decline && (this.loading || this.takingBack)) {
      if (!fromQueue) this.setQueue([...this.queue(), m]);
      cx.notify(); return;
    }
    const addr = this.addr, scope = this.scope, provider = this.p, current = this.currentTarget();
    const command = !decline && !steer && m.text.startsWith("/") && !m.images.length;
    const [name, ...args] = command ? m.text.slice(1).split(/\s+/) : [];
    const term = command && provider.commands.opensInTerminal(name, args.join(" "));
    const setting = command && !term && (name === "model" || name === "effort")
      ? { name, target: args.join(" ").trim(), before: this.modelState()[name], key: this.receipts?.[name + "Key"] } : null;
    // Use the same local skill list as the slash menu while the receipt is pending.
    // This affects presentation only. The provider decides when to send a command.
    const skill = command && !fromPicker && !!catalogs.get(this.cacheKey())?.catalog.commands
      .some(c => c.skill && (c.name === name || c.aliases?.includes(name)));
    const job = { ...m, steer, command, skill, fromQueue, fromPicker, decline: !!decline, at: ++this.sendSeq, state: "sending" };
    this.sendJob = job;
    // The queue owns this message until the last check before hc send.
    // Drawing an optimistic row during each poll makes a ghost You flash.
    if (!term && !fromQueue) this.pending_sends.push(job);
    this.pinned = true;
    this.busy(cx, async (io, task) => {
      io.cancelled = () => job.cancelled || !current();
      let removed = false, deferred = false;
      io.beforeSend = (terminal) => {
        if (!decline) {
          // Recheck after the adapter's prompt reads. A new question must not receive
          // text, and a steer must not jump the queue after the active turn ends.
          const latest = terminals().find(t => t.address === addr);
          const observed = latest?.report?.state ?? latest?.status?.state ??
            (typeof latest?.status === "string" ? latest.status : null);
          const states = [this.status, terminal.status?.state];
          if (observed) states.push(observed);
          const ready = states.every(status => steer ? status === "working" && !this.bg :
            status === "idle" || status === "done" || (status === "working" && !!this.bg));
          // A sibling may have pasted during the asynchronous terminal and session checks.
          if (!ready || this.held() || this.editing || this.interrupting || (!steer && this.sharedHolds().length)) {
            deferred = true;
            return false;
          }
        }
        const q = this.queue();
        if (fromQueue) {
          if (!this.sameQueued(q[queueIndex], m)) { deferred = true; return false; }
          q.splice(queueIndex, 1);
          if (!term) this.pending_sends.push(job);
          removed = true;
        }
        // Snapshot immediately before hc send, not on enqueue and not after its promise.
        job.position = (this.log?.records.length ?? 0) - (this.log?.prepended ?? 0);
        job.after = this.rows.findLast(r => r.recordIndex != null)?.key;
        job.logEnd = this.log?.end ?? (job.images.length && !this.sess?.path ? 0 : undefined);
        job.lastRecord = this.log?.lastRecordId;
        job.dispatchedAt = Date.now();
        job.turn = terminal.turn;
        this.stopRequest = null;
        this.clearLast();
        for (const p of this.pending_sends) if (!steer && p.state === "unconfirmed") {
          p.retired = true; this.releaseHold(p);
        }
        if (removed || !term) this.setQueue(q, key, term ? null : job);
        if (removed) task.notify();
        this.screenAt = 0;
      };
      io.followUp = (check) => task.spawn(async (next) => {
        if (!current()) return;
        const result = await check(this.sourceIO(next));
        if (!result.ok && current() && this.pending_sends.includes(job)) {
          this.dropPending(job); this.note = result.note; next.notify();
        }
      });
      let r;
      try {
        if (io.cancelled()) r = { ok: false, reason: "cancelled", note: provider.send.NOTES.cancelled };
        else if (decline) r = await provider.send.declineWith(io, addr, decline, m.text);
        else if (command && !term) r = await provider.send.sendCommand(io, addr, m.text);
        else r = await provider.send.sendText(io, addr, m.text, { images: m.images, steer });
      } catch (e) {
        r = { ok: false, note: String(e?.message ?? e) };
      }
      // Until dispatch the queue still owns this row. Restore a failed paste to
      // its original session even if a tab switch happened during hc send.
      if (!r.ok && job.position != null && !job.key && this.sessionKey === key && this.log) {
        await this.readLog(task);
      }
      if (!r.ok && job.key) r = { ok: true };
      const waiting = job.position == null && (deferred || r.reason === "working" || r.reason === "blocked");
      if (scope === this.scope && waiting && r.promptMissing && !fromPicker) this.waitingForPrompt = true;
      if (!r.ok && fromQueue && !job.key) {
        const q = this.queue(key);
        if (removed) q.splice(Math.min(queueIndex, q.length), 0, m);
        // A failed preflight did not touch the terminal. Once dispatched even a
        // failed steer may have arrived, so require a receipt or a deliberate edit.
        const failed = removed || (!steer && !waiting && current() && this.sameQueued(q[queueIndex], m));
        if (failed) {
          const meta = queueRows.get(removed ? m : q[queueIndex]);
          meta.failed = true;
          if (removed) meta.cursor = dispatchCursor(job);
        }
        if (removed || failed) this.setQueue(q, key);
      }
      // A remote paste may land even if the transport reports an error. As after a
      // tab switch, keep a single reviewable row until its receipt arrives.
      const uncertain = !r.ok && !fromQueue && !fromPicker && job.position != null &&
        (scope !== this.scope || this.machine != null);
      if (uncertain) {
        const recovered = { text: job.text, images: job.images };
        queueRows.set(recovered, { failed: true, cursor: dispatchCursor(job) });
        this.setQueue([recovered, ...this.queue(key)], key);
      }
      if (scope !== this.scope) {
        // An A → B → A switch can bring the same job back before hc returns.
        if (r.ok) { job.submitted = true; job.aside = r.aside; }
        else {
          job.failed = true;
          this.releaseHold(job, key);
          if (this.sessionKey === key) this.dropPending(job);
        }
        if (this.sessionKey === key) { this.dirty = true; this.screenAt = 0; task.notify(); }
        return r;
      }
      if (this.sendJob === job) this.sendJob = null;
      if (job.cancelled && job.position == null && !fromQueue && !fromPicker) return { ok: true };
      if (setting) {
        if (r.ok) {
          this.modelWatch = { ...setting, until: Date.now() + 10000 };
          if (setting.name === "model") this.modelReadUntil = this.modelWatch.until;
        }
        this.syncModelCard();
      }
      if (r.ok) {
        job.submitted = true; job.aside = r.aside;
        if (this.stopRequest?.job === job) this.tryStop(this.stopRequest, task);
        if (fromQueue && this.note === STEER_ERROR) this.note = null;
        if (term && current()) this.toTerminal();
      } else {
        if (this.stopRequest?.job === job) this.stopRequest = null;
        this.dropPending(job);
        if (this.lastSent === job) this.clearLast();
        if (fromQueue) {
          if (waiting || !current() || job.key) return { ok: true };
          return { ok: false, note: steer ? STEER_ERROR : QUEUE_ERROR };
        }
        if (uncertain) return { ok: true };
        if (waiting && !(fromPicker && r.reason === "blocked")) {
          this.setQueue([...this.queue(), m]);
          return { ok: true };
        }
        // The model card never removed anything from the composer.
        if (!fromPicker) this.restore(job, task);
      }
      return r;
    });
  }

  /** A question is on screen (reported blocked or not): what's sent waits in the queue. */
  held() { return this.status === "blocked" || Boolean(this.dialog); }

  /** Esc for the question on screen, if it's still the same one. */
  cancelDialog(cx) {
    const d = this.dialog;
    if (!d || this.settling()) return;
    this.dispatchStop(cx, (io, addr) => this.p.send.cancelDialog(io, addr, d.sig));
  }

  /** A slash command: sent like a message (queued while Claude works); one that draws a screen
   *  in the terminal (/resume, /model with nothing after it) switches the tab there. */
  sendCommand(command, cx, fromPicker = false) {
    if (!this.sourceReady()) return;
    const m = { text: command, images: [] };
    if (!this.queueIdle() || this.queue().length) {
      this.setQueue([...this.queue(), m]); cx.notify(); return;
    }
    this.sendNow(m, cx, false, { fromPicker });
  }

  /** Serializes typing steps. Esc and supplemental screen checks run outside this lane. */
  busy(cx, step) {
    if (!this.sourceReady()) return;
    const scope = this.scope, current = this.currentTarget();
    this.sending = true;
    cx.notify();
    cx.spawn(async (cx) => {
      if (scope !== this.scope) return;
      const io = this.sourceIO(cx, current);
      // One step at a time: a model then its effort, picked quickly, must not type over each other.
      const prev = this.lane;
      const run = (async () => {
        await prev;
        if (scope !== this.scope) return null;
        try { return await step(io, cx); }
        catch (e) { return { ok: false, note: String(e?.message ?? e) }; }
      })();
      this.lane = run;
      const r = await run;
      if (scope !== this.scope) return;
      if (this.lane === run) { this.sending = false; this.lane = null; }
      if (r && !r.ok && r.note) this.note = r.note;
      this.dirty = true; this.screenAt = 0;
      cx.notify();
    });
  }

  /** A card that came up less than 400 ms ago takes no key or click: one meant for what was
   *  there before must not answer it. (Each answer also reads the screen again first and sends
   *  nothing when the question there is another: send.js `answer`.) */
  settling() { return Date.now() - (this.dialogAt ?? 0) < 400; }

  answerOption(n, cx) {
    const d = this.dialog;
    if (!d || this.settling()) return;
    this.busy(cx, async (io) => {
      const r = await this.p.send.answer(io, this.addr, d.sig, n);
      if (this.dialog === d && r.ok) this.dialog = null;
      return r;
    });
  }

  // During a layout switch Herdr can render the outgoing view with the new
  // options. Wait for the next turn so only surviving views begin a sync.
  localUsageTarget() {
    // An SSH mod pane can initialize with just {terminal: "t1", relative: true}
    // before its first poll. Never use that interval to change client settings.
    return !(embeddedSDK(this.where) || this.machine || machineOf(this.where?.terminal) || machineOf(this.where?.pane) ||
      machineOf(activeTab()) || (this.where?.relative && !this.sess));
  }

  scheduleUsage(cx) {
    const usage = this.p?.usage;
    if (!usage?.sync || checking() || this.usageScheduled || !this.localUsageTarget()) return;
    if (this.usageSource === usage && this.usageKey === (usage.key?.() ?? usage.option())) return;
    this.usageScheduled = true;
    cx.timer.after(0, cx => {
      this.usageScheduled = false;
      this.syncUsage(cx);
    });
  }

  // The layout owns its switch even when the terminal is visible. Apply it once
  // per change, without waiting for a Claude session or writing during mod check.
  syncUsage(cx, { enable, retry = false } = {}) {
    const usage = this.p?.usage;
    if (!usage?.sync || checking() || !this.localUsageTarget()) return;
    const option = usage.option();
    if (retry && option == null) enable = this.retryUsage;
    const standaloneChange = typeof enable === "boolean";
    if (standaloneChange && (option != null || this.changingUsage)) return;
    const key = usage.key?.() ?? option;
    if (!standaloneChange && !retry && this.usageSource === usage && this.usageKey === key) return;
    this.usageSource = usage;
    this.usageKey = key;
    this.usageError = null;
    this.retryUsage = undefined;
    const action = this.changingUsage = {};
    if (standaloneChange || retry) cx.notify();
    action.task = cx.spawn(async (task) => {
      try {
        if (standaloneChange) {
          if (usage.option() != null) return;
          await usage.setOwn(enable);
        }
        if (action !== this.changingUsage) return;
        const result = await usage.sync(null, retry, () => action.task?.is_done?.());
        if (action === this.changingUsage) this.usageError = result?.error ?? null;
      } catch (e) {
        if (action === this.changingUsage) {
          if (standaloneChange) this.retryUsage = enable;
          this.usageError = String(e?.message ?? e);
        }
      } finally {
        if (action === this.changingUsage) {
          this.changingUsage = null;
          this.limitsAt = 0;
          this.limitsRequest = null;
          if (this.usageOpen) this.refreshUsage(task, true);
          task.notify();
        }
      }
    });
  }

  // Read independently of the queue. A late read cannot repaint another
  // terminal, a resumed session or a view whose switch was just turned off.
  refreshUsage(cx, force = false) {
    const usage = this.p.usage, session = this.sess?.id;
    if (!usage?.read || !session) return;
    const option = usage.option(), now = Date.now();
    if (option === false) {
      this.limitsRequest = null;
      if (this.limits) { this.limits = null; this.limitsAt = 0; cx.notify(); }
      return;
    }
    if (this.limitsRequest || (!force && this.limits?.option === option &&
      now - this.limitsAt < (this.usageOpen || this.status === "working" ? 2000 : 10000))) return;
    const machine = this.machine, current = this.currentTarget(), request = this.limitsRequest = {};
    cx.spawn(async (cx) => {
      const data = await usage.read(session, option, machine).catch(() => null);
      if (this.limitsRequest !== request) return;
      this.limitsRequest = null;
      if (!current() || this.sess?.id !== session || option !== usage.option()) return;
      const next = { session, option, ...data };
      const expired = [next.saved?.five, next.saved?.seven].some(x => x?.resetsAt > this.limitsAt && x.resetsAt <= now);
      const changed = expired || this.usageOpen || JSON.stringify(this.limits) !== JSON.stringify(next);
      this.limitsAt = now; this.limits = next;
      if (changed) cx.notify();
    });
  }

  // The session object is refreshed on every poll. The verified scope stays
  // stable until the host, PID, session or working directory actually changes.
  refreshCompact(cx, force = false) {
    const { sess, machine, model, compact, sessionKey, p } = this;
    if (!sess?.id || !model || !Number.isFinite(this.usage) || !p.usage?.compactWindow) return;
    if (!force && compact?.key === sessionKey && compact.model === model && Date.now() - compact.at < 30000) return;
    const current = this.currentTarget();
    const request = this.compact = { key: sessionKey, model, at: Date.now(), pending: true };
    cx.spawn(async task => {
      const value = await p.usage.compactWindow(model, sess, machine).catch(() => null);
      if (this.compact !== request) return;
      if (!current() || !this.usageOpen || this.model !== model || this.sessionKey !== sessionKey) {
        this.compact = null;
        return;
      }
      this.compact = { ...request, pending: false, value };
      task.notify();
    });
  }

  openUsageSettings(cx) {
    this.closeUsage(cx);
    run("app.settings", { section: "look" });
  }

  /** The usage card: open it (fading in), or close it. A press outside closes it
   *  first, so the chip's own click right after doesn't open it again. */
  toggleActivity(cx) {
    if (this.menu?.kind === "activity") return this.closeMenu(cx);
    if (!this.activity?.visible || !this.sourceReady() || this.justShut("activity") || this.dialog) return;
    this.closeUsage(cx);
    this.menu = { kind: "activity", items: [], seen: new Set(this.activity.failed.map(t => t.id)) };
    this.drawerOn = null;
    this.showDrawer("activity");
    this.focusInput();
    cx.notify();
  }

  toggleUsage(cx, from = "ctx") {
    if (this.usageOpen) return this.closeUsage(cx);
    if (Date.now() - this.usageClosedAt < 300) return;
    if (this.menu) this.closeMenu(cx);
    this.usageFrom = from;
    this.usageOpen = true; this.usageOn = false; cx.notify();
    this.refreshUsage(cx, true);
    this.refreshCompact(cx, true);
    cx.timer.after(16, (cx) => { if (this.usageOpen) { this.usageOn = true; cx.notify(); } });
  }

  closeUsage(cx, outside = false) {
    if (!this.usageOpen) return;
    this.usageOpen = false; this.usageOn = false; this.compact = null;
    if (outside) this.usageClosedAt = Date.now();
    cx.notify();
  }

  /** All terminal writes, including each key of a multi-step answer, recheck the live
   *  terminal and the PID registration. A stale shared address is never sufficient. */
  sourceIO(cx, current = this.currentTarget()) {
    const { addr, sess, p } = this;
    const failed = { code: 1, stdout: "", stderr: "Claude Code session changed" };
    const io = {
      pause: (ms) => cx.sleep(ms),
      cancelled: () => !current(),
      hc: async (args) => {
        if (!current()) return failed;
        const op = args[0], target = op === "interrupt" || op === "get" ? args.at(-1) : op === "put" || args[1] === "--force" ? args[2] : args[1];
        if (target !== addr) return failed;
        if (op === "get" || op === "read") return hc(args);
        if (!["send", "keys", "interrupt", "put"].includes(op)) return failed;
        if (op === "put" && (!this.machine || args.length !== 4 || args[1] !== "--json")) return failed;
        // A prompt already on disk belongs to the terminal, even if its text
        // is identical to the one about to be dispatched.
        if (op === "send" && this.log && (this.machine || this.dirty || this.readingLog)) {
          await this.readLog(cx);
          if (!current() || this.dirty || this.log?.end !== this.log?.size) return failed;
        }
        const k = await this.terminalDetails(addr);
        if (!current() || this.terminalPid(k) !== sess.pid) return failed;
        const status = k.status?.state;
        if (op === "interrupt" && status !== "working") return failed;
        if ((io.stopping || (op === "keys" && args[2] === "ctrl+s")) && status === "blocked") return failed;
        if (op === "keys" && args[2] === "ctrl+c" && (status === "working" || status === "blocked")) return failed;
        const machine = machineOf(addr);
        const s = await p.findSession(sess.pid, sess, k.foreground?.cwd ?? k.cwd, machine, k).catch(() => null);
        if (!current() || s?.id !== sess.id || s.pid !== sess.pid || s.workerPid !== sess.workerPid || s.cwd !== sess.cwd ||
            (s.machine ?? null) !== machine || s.root !== sess.root) return failed;
        // A remote lookup may take longer than the prompt it is guarding.
        if (machine && ((op === "send" && args[1] !== "--force") || (op === "keys" && args[2] === "ctrl+s"))) {
          // The other screen may have started typing since the first read.
          const screen = await p.send.readScreen(io, addr);
          const body = p.screen.promptBody(screen);
          if (!current() || !body || body.text !== (io.expectedPrompt ?? "")) return failed;
        }
        if (io.dialogSig != null) {
          const screen = await p.send.readScreen(io, addr);
          if (!current() || p.screen.dialogOn(screen, true)?.sig !== io.dialogSig) return failed;
          io.dialogSig = null;
        }
        if (op === "keys" && args[2] === "shift+tab") {
          const last = terminals().find(x => x.address === addr);
          if (status === "blocked" || this.held() || (last?.report?.state ?? last?.status?.state ?? last?.status) === "blocked") return failed;
        }
        if (io.returned || io.stopping || (op === "keys" && args[2] === "ctrl+s")) {
          // The last session lookup can outlive the turn or the prompt we saw.
          const clear = io.returned;
          let screen;
          if (clear || (io.stopping && op === "keys")) {
            screen = await p.send.readScreen(io, addr);
            if (!current() || !p.screen.promptBody(screen)) return failed;
          }
          const last = terminals().find(x => x.address === addr);
          const observed = last?.report?.state ?? last?.status?.state ?? last?.status;
          if (!current() || this.held() || observed === "blocked") return failed;
          if (io.stopping) {
            const turn = io.stopping.job?.turn ?? k.turn;
            if (!this.sameStop(io.stopping) || (turn == null && op === "interrupt" && observed !== "working")) return failed;
            if (turn != null) {
              const latest = await this.terminalDetails(addr);
              if (!current() || !this.sameStop(io.stopping) || this.terminalPid(latest) !== sess.pid ||
                  latest.turn !== turn || latest.status?.state !== status) return failed;
            }
          }
          if (clear && (this.activeSend() !== clear.job || this.dirty || this.sending || this.editing ||
              observed === "working" || p.screen.promptBody(screen).text !== clear.prompt)) return failed;
        }
        if (op === "send") {
          // A watch can fire during the final session lookup. Read the
          // new records and repeat that lookup once before claiming a cursor.
          if (this.log && (this.dirty || this.readingLog)) {
            if (io.rechecked) return failed;
            io.rechecked = true;
            return io.hc(args);
          }
          if (io.cancelled()) return failed;
          if (io.beforeSend?.(k) === false) return failed;
        }
        return hc(args);
      },
    };
    return io;
  }

  // A first idle sample can arrive between hc accepting a paste and the
  // agent announcing work. Keep Esc available only for our own recent send.
  stopCandidate() {
    return this.activeSend() ?? this.pending_sends.findLast(p => !p.retired && !p.recovered &&
      !p.sawWork && !p.command && p.submitted && Date.now() - p.dispatchedAt < SEND_WINDOW);
  }

  // A delayed stop belongs to the same submission, not simply the same PID.
  // The log cursor is stable across prepends. Core's turn advances on idle.
  sameStop(request) {
    const { job, cursor } = request;
    if (this.stopRequest !== request || this.held() || this.paused || Date.now() - request.at >= SEND_WINDOW) return false;
    if (!request.sent && job && this.status !== "working" &&
        this.tl?.lastResponse - (this.log?.prepended ?? 0) >= (job.recordIndex ?? cursor)) return false;
    const latest = this.tl?.historyPositions?.at(-1);
    if (latest != null && latest - (this.log.prepended ?? 0) >= (job?.recordIndex != null ? job.recordIndex + 1 : cursor)) return false;
    return job ? !job.failed && !job.retired : this.status === "working";
  }

  sdkConfigure(change, cx) {
    if (this.p?.sdk) dispatchSDK(this, cx, dataDir(), { change });
  }

  sdkDecide(request, allow, cx, extra = {}) {
    if (this.p?.sdk) dispatchSDK(this, cx, dataDir(), { approval: request, allow, answers: extra.answers });
  }

  stopTurn(cx) {
    if (this.p?.sdk) return dispatchSDK(this, cx, dataDir(), { stop: true });
    const job = this.sendJob;
    if (job && job.position == null) {
      if (job.cancelled) return;
      job.cancelled = true;
      if (!job.fromQueue && !job.fromPicker) {
        this.dropPending(job);
        this.restore(job, cx);
        this.note = this.p.send.NOTES.cancelled;
        cx.notify();
      }
      return;
    }
    const pending = this.stopCandidate();
    if (this.interrupting || this.held() || (!pending && this.status !== "working")) return;
    if (this.stopRequest && this.sameStop(this.stopRequest)) return;
    const cursor = pending?.position ?? (this.log?.records.length ?? 0) - (this.log?.prepended ?? 0);
    const request = this.stopRequest = { job: pending, cursor, at: Date.now() };
    this.tryStop(request, cx);
  }

  tryStop(request, cx) {
    if (this.interrupting || request.sent || !this.sameStop(request)) return;
    const job = request.job;
    this.dispatchStop(cx, async (io, addr) => {
      io.stopping = request;
      io.working = () => { if (job) job.sawWork = true; };
      // Ordinary input may still be inside a bracketed paste. Only a submitted
      // local command can require a raw Esc without a working status.
      const r = await this.p.send.interrupt(io, addr, { pending: Boolean(job?.command && job.submitted) });
      if (request !== this.stopRequest) return { ok: true };
      if (!r.ok || (r.waiting && !job)) this.stopRequest = null;
      else if (!r.waiting) {
        request.sent = true;
        request.stopped = r.stopped;
        if (job) job.stopRequested = true;
      }
      return r;
    });
  }

  // Only a confirmed, early interruption can put a local copy back without
  // a returned terminal draft. Keep the transcript and never clear another
  // draft. A genuine returned prompt is handled separately by takeBack.
  async checkStop(screen, cx) {
    const request = this.stopRequest;
    if (!request || this.interrupting) return;
    const job = request.job;
    if (!this.sameStop(request)) {
      this.stopRequest = null;
      return;
    }
    if (!request.sent) {
      // The window can miss a whole working state. If Core supplied a turn
      // number, query it directly and revalidate that turn before any write.
      if (this.status === "working" || job?.turn != null) this.tryStop(request, cx);
      return;
    }
    if (this.status === "working" || !job?.submitted || this.sending || this.editing) return;
    const interrupted = () => job.key && this.tl?.interruptedPrompt === job.key;
    if ((!request.stopped && !interrupted()) || !this.p.screen.promptBody(screen)) return;
    // A fast reply may have retired the send before checkDelivery read the
    // idle screen. Recheck the transcript before restoring a local copy.
    if (this.log) {
      await this.readLog(cx);
      if (!this.sameStop(request) || !this.log || this.readError || this.dirty || this.log.end !== this.log.size ||
          this.sending || this.editing || this.status === "working") return;
      this.stopRequest = null;
      if (!interrupted() && (!request.stopped ||
          this.tl.lastResponse - (this.log.prepended ?? 0) >= (job.recordIndex ?? job.position))) return;
    } else {
      // A first prompt can be stopped before the session creates a file.
      if (job.logEnd != null || job.turn == null || !request.stopped) return;
      this.stopRequest = null;
    }
    if (job.command || job.fromQueue || job.steer || job.recovered || job.aside || job.fromPicker || job.decline) return;
    this.dropPending(job);
    if (job === this.lastSent) this.clearLast();
    this.restore(job, cx);
    this.note = "Stopped. The original message is back in the input.";
  }

  dispatchStop(cx, stop) {
    if (this.interrupting) return;
    const addr = this.addr, scope = this.scope, current = this.currentTarget();
    if (!current()) return;
    this.interrupting = true;
    cx.spawn(async (cx) => {
      try {
        if (!current()) return;
        const r = await stop(this.sourceIO(cx), addr);
        if (current() && !r.ok && r.note) this.note = r.note;
      } finally {
        if (scope === this.scope) {
          this.interrupting = false; this.dirty = true; this.screenAt = 0;
          cx.notify();
        }
      }
    });
  }

  /** The permission mode chip's menu: each mode and what it does, the current one ticked.
   *  Opening it changes nothing. */
  openMode(cx) {
    if (this.menu?.kind === "mode") { this.closeMenu(cx); return; }
    if (this.justShut("mode")) return;
    this.closeUsage(cx);
    const now = this.modeNow();
    const list = MODE_LIST.map((m) => ({ ...m, current: m.value === now }));
    this.menu = { kind: "mode", title: "Permission mode", items: list, at: Math.max(0, list.findIndex((x) => x.current)), confirm: false };
    this.drawerOn = null; this.drawerWant = null;
    this.menuJump = true;
    this.showDrawer("mode");
    cx.notify();
  }

  /** A mode picked: Shift+Tab until the terminal shows it (send.js switchMode). Full access asks
   *  once more in the menu first. */
  pickMode(item, cx, sure = false) {
    if (item.current) { this.closeMenu(cx); this.focusInput(); return; }
    if (item.value === "bypassPermissions" && !sure) { this.menu.confirm = true; cx.notify(); return; }
    this.closeMenu(cx);
    this.focusInput();
    this.busy(cx, (io) => this.p.send.switchMode(io, this.addr, item.value));
  }

  cycleMode(cx) {
    this.busy(cx, async (io) => { const r = await this.p.send.pressKey(io, this.addr, "shift+tab"); await io.pause(400); return r; });
  }

  modeNow() { return this.line?.mode ?? this.tl?.mode ?? "default"; }

  renderClaudeBar() {
    const p = this.liveBar, id = this.where.overlay, t = theme();
    const button = (action, glyph, label) => div().id("native-" + action).size(27).flex_none().flex()
      .items_center().justify_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).tooltip(label)
      .on_click(() => { setShared(panelEvent, { id, session: p.session, action }); closeOverlay(id); })
      .child(icon(glyph, 14, t.muted));
    return h_flex().size_full().px(10).gap(8).items_center().text_size(13).text_color(t.foreground)
      .bg(t.canvas).border_b_1().border_color(t.border)
      .child(icon("terminal", 15, t.accent)).child(div().font_medium().child(p.title))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(p.address + "  ·  Click inside to use the keyboard"))
      .child(button("size", p.large ? "minimize" : "maximize", p.large ? "Restore size" : "Expand"))
      .child(button("hide", "x", "Hide panel without answering"));
  }

  closeClaudePanel() {
    const panel = this.claudePanel;
    this.claudePanel = this.panelWait = null;
    if (panel) closeOverlay(panel.id);
  }

  syncClaudePanel(data, cx) {
    const panel = this.claudePanel, key = waitKey(data);
    if (panel) {
      if (!isOwner(panel, panelOwner(this, activeTab()))) return this.closeClaudePanel();
      if (panel.wait && !key && !data.nativePanel) {
        this.closeClaudePanel();
        cx.notify();
        return;
      }
      if (key && panel.wait !== key) {
        // The next request may be a question immediately after an approval.
        this.closeClaudePanel();
        this.openClaudePanel(cx, null, panel.large);
      } else if (!key && data.state === "working" && panel.turn !== data.turns.at(-1)?.uuid) {
        this.closeClaudePanel();
      }
      return;
    }
    if (!key) { this.panelWait = null; return; }
    if (this.panelWait === key || this.search || this.preview || !shownNow(this.where)) return;
    this.openClaudePanel(cx);
  }

  openClaudePanel(cx, requested, large = false) {
    const owner = panelOwner(this, activeTab());
    if (!owner || !shownNow(this.where)) return;
    const d = this.sdkData;
    if (requested && !d.nativeWait && !d.nativePanel && !d.steering && !d.queue?.length &&
        ["idle", "done"].includes(d.state) && !this.sending) {
      dispatchSDK(this, cx, dataDir(), { action: "panel", item: requested });
      return;
    }
    if (requested && !d.nativeWait && !d.nativePanel) {
      this.note = "Finish this turn to open /" + requested + ". Live input is available under Controls.";
      cx.notify();
      return;
    }
    // A deliberate reopen also replaces a host-dismissed window.
    if (this.claudePanel) this.closeClaudePanel();
    const wait = this.panelWait = waitKey(d);
    const id = openOverlay(panelSpec(owner, d, requested, large));
    this.claudePanel = { ...owner, id, wait, large, turn: d.turns.at(-1)?.uuid };
    cx.notify();
  }

  openClaudeCommand(text, cx) {
    const match = /^\/([a-z]+)$/.exec(text.trim());
    if (!match || !isNativePanel(match[1]) || this.images.length || this.excerpt ||
        this.sdkData.nativeWait || this.sdkData.queue?.length || !["done", "idle"].includes(this.status)) return false;
    if (!this.sdkData.controls?.panels?.includes(match[1]) || this.sending) return false;
    this.openClaudePanel(cx, match[1]);
    if (this.sending && this.text() === text) this.setText("", cx, []);
    return true;
  }

  /** To the terminal: in a pane, its terminal's pane takes the keyboard; in a block that follows
   *  a map, this tab's entry goes (the layout shows its terminals again) and its pane is focused. */
  toTerminal() {
    this.closeClaudePanel();
    const w = this.where, addr = this.addr;
    if (w.follow) {
      const tab = activeTab(), map = { ...(shared(w.follow) ?? {}) };
      if (!tab || map[tab] !== addr || !belongsToTab(addr, tab)) return;
      delete map[tab]; setShared(w.follow, map);
      if (w.stack && w.back) run("layout.select", { stack: w.stack, child: w.back });
    }
    const pane = addr && panes().find((x) => x.terminal === addr && x.tab === activeTab());
    if (pane) run("pane.focus", { pane: pane.pane });
  }

  // ------------------------------------------------------------------ the queue

  steerQueued(i, cx, expected) {
    const m = this.queue()[i];
    if (!this.sameQueued(m, expected) || !this.canSteer(m)) return;
    this.sendNow(m, cx, true, { queueIndex: i });
  }

  /** Hold the original separately from both the working copy and the prior composer
   *  snapshot. A switch away saves all three together under the same session key. */
  sdkResume(cx, item = this.sdkData?.queue?.[0]) {
    if (this.p?.sdk) dispatchSDK(this, cx, dataDir(), { action: "resume", item });
  }

  editQueued(i, cx, expected) {
    if (this.p?.sdk) return dispatchSDK(this, cx, dataDir(), { action: "restore", item: expected });
    if (this.editing || this.sending || this.takingBack || !this.sourceReady()) return;
    const q = this.queue(), original = q[i];
    if (!this.sameQueued(original, expected)) return;
    this.editing = { original, index: i, draft: this.histDraft ?? this.snapshot() };
    this.closeMenu(cx);
    this.excerpt = null;
    this.setText(original.text, cx, [...original.images]);
    this.setQueue(q.filter((_, j) => j !== i));
    this.focusInput();
  }

  finishEdit(cx, replacement) {
    if (!this.editing || !this.sourceReady()) return;
    const { original, index, draft } = this.editing, q = this.queue();
    q.splice(Math.min(index, q.length), 0, replacement ?? original);
    this.setQueue(q);
    this.closeMenu(cx);
    this.restoreSnapshot(draft, cx);
    this.focusInput();
  }

  cancelEdit(cx) { this.finishEdit(cx); }

  removeQueued(i, cx, expected) {
    if (this.p?.sdk) return dispatchSDK(this, cx, dataDir(), { action: "remove", item: expected });
    if (this.editing || this.sending || !this.sourceReady()) return;
    const q = this.queue();
    if (!this.sameQueued(q[i], expected)) return;
    this.setQueue(q.filter((_, j) => j !== i)); cx.notify();
  }

  // ------------------------------------------------------------------ Claude's question

  answering() {
    return !this.editing && this.status === "blocked" && this.askPending && this.dialog && this.pendingTool?.name === "AskUserQuestion";
  }

  askState() {
    const id = this.pendingTool?.id ?? "-";
    if (!this.asks.has(id)) this.asks.set(id, { q: 0, answers: this.p.askQuestions(this.pendingTool).map(() => ({ picks: [] })), closed: false });
    return this.asks.get(id);
  }

  askPick(i, cx) {
    if (!this.answering() || this.settling() || this.askSubmitting || this.askState().sent) return;
    const qs = this.p.askQuestions(this.pendingTool), st = this.askState(), q = qs[st.q];
    if (!q || i < 0 || i >= q.options.length) return;
    const a = st.answers[st.q];
    if (q.multiSelect) a.picks = a.picks.includes(i) ? a.picks.filter((x) => x !== i) : [...a.picks, i].sort((x, y) => x - y);
    else { a.picks = [i]; if (st.q < qs.length - 1) return this.askGo(1, cx); }
    this.focusInput(); cx.notify();
  }

  askGo(d, cx) {
    if (!this.answering() || this.settling() || this.askSubmitting || this.attachment) return;
    const st = this.askState(), next = st.q + d;
    if (!st.answers[next] || st.sent) return;
    if (this.images.length || this.excerpt) {
      this.note = "Remove the attachment or quote before switching questions.";
      cx.notify(); return;
    }
    st.answers[st.q].other = this.text();
    st.q = next;
    st.closed = false;
    this.setText(st.answers[next].other ?? "", cx);
    this.focusInput();
  }

  /** Sends the answers: the picks, and what is typed as the shown question's own words. */
  askSubmit(text, cx) {
    if (this.editing || !this.sourceReady()) return;
    const qs = this.p.askQuestions(this.pendingTool), st = this.askState(), d = this.dialog;
    if (!qs.length || !d || this.settling() || this.askSubmitting || st.sent) return;
    const answers = st.answers.map((a, i) => ({ picks: [...a.picks], other: (i === st.q ? text : a.other ?? "").trim() }));
    if (!answers.some((a) => a.picks.length || a.other)) { this.note = "Pick an option or type an answer"; cx.notify(); return; }
    const scope = this.scope, draft = this.text();
    this.askSubmitting = true;
    this.busy(cx, async (io, task) => {
      try {
        const r = await this.p.send.answerAsk(io, this.addr, d.sig, qs, answers);
        if (r.ok && scope === this.scope) {
          st.sent = true;
          if (this.text() === draft && !this.editing && !this.images.length) this.setText("", task);
        }
        return r;
      } finally { if (scope === this.scope) this.askSubmitting = false; }
    });
  }

  askSkip(cx) { this.cancelDialog(cx); }

  /** A successful local command may arrive before the status bar redraws. Ignore
   *  the previous value until that bar catches up, including on subsequent polls. */
  acceptModelReceipts(next, previous) {
    if (this.receipts && next.modelKey && next.modelKey !== this.receipts.modelKey) {
      const confirmed = next.model || this.p.modelLabel(this.model ?? "");
      // The selected model often appears before its effort. Don't fall back
      // to the ordinary 20 s idle interval in between these two updates.
      this.modelReadUntil = Date.now() + 10000;
      this.staleModel = previous.model !== confirmed ? previous.model || null : null;
      this.staleEffort = null;
      if (previous.model !== confirmed) { this.line.model = null; this.line.effort = null; }
    }
    if (this.receipts && next.effortKey && next.effortKey !== this.receipts.effortKey) {
      this.staleEffort = previous.effort !== next.effort ? previous.effort : null;
      this.line.effort = next.effort;
    }
    this.receipts = next;
    this.syncModelCard();
  }

  acceptStatusLine(line) {
    const fresh = Object.fromEntries(Object.entries(line).filter(([, value]) => value != null));
    if (this.staleModel && fresh.model === this.staleModel) {
      delete fresh.model; delete fresh.effort;
    } else if (fresh.model) {
      this.staleModel = null;
      if (fresh.model !== this.modelState().model) {
        this.line.effort = null;
        this.staleEffort = null;
      }
    }
    if (fresh.effort && fresh.effort === this.staleEffort) delete fresh.effort;
    else if (fresh.effort) this.staleEffort = null;
    this.line = { ...this.line, ...fresh };
    this.syncModelCard();
    if (!this.modelWatch && fresh.model && fresh.effort) this.modelReadUntil = 0;
  }

  /** Keep the chip and card in agreement without treating a click as a receipt. */
  modelState() {
    const confirmed = this.receipts?.model || this.p.modelLabel(this.model ?? "");
    const model = this.line.model || confirmed;
    const effort = this.line.effort ?? (model === confirmed ? this.receipts?.effort : null) ?? null;
    return { model, effort };
  }

  syncModelCard() {
    const watch = this.modelWatch, state = this.modelState();
    if (watch) {
      const now = state[watch.name]?.toLowerCase();
      const target = this.p.modelLabel(watch.target).toLowerCase();
      const matched = target === "default" ? now && state[watch.name] !== watch.before :
        now === target || now?.startsWith(target + " ");
      if (matched || Date.now() >= watch.until || this.receipts?.[watch.name + "Key"] !== watch.key) this.modelWatch = null;
    }
    const m = this.menu;
    if (m?.kind !== "model") return;
    const pending = Boolean(this.modelWatch || this.sendJob?.fromPicker);
    if (m.model !== state.model || m.effort !== state.effort || m.pending !== pending) {
      this.setModelCard(m.page);
    }
  }

  setModelCard(page) {
    const cat = catalogs.get(this.cacheKey())?.catalog;
    const { model, effort } = this.modelState();
    const choices = modelChoices(cat?.models?.length ? cat : this.p.commands.fallback(),
      this.log?.records ?? [], this.p.modelLabel, model, effort);
    // Replace the snapshot so a click from the previous model cannot select a
    // different item that has moved into the same position.
    this.menu = { kind: "model", ...choices, page, pageOn: true, slider: page === "slider",
      pending: Boolean(this.modelWatch || this.sendJob?.fromPicker) };
    const preview = this.modelWatch?.name === "effort" ? this.modelWatch.target :
      this.sendJob?.fromPicker ? /^\/effort (\w+)$/.exec(this.sendJob.text)?.[1] : null;
    if (preview && choices.efforts.includes(preview)) this.menu.eff = choices.efforts.indexOf(preview);
    this.menuJump = page === "list";
  }

  /** Opening this chip is local, even if the terminal has a native picker open. */
  openPick(kind, cx) {
    if (kind !== "model" || !this.sourceReady()) return;
    if (this.menu?.kind === kind) { this.closeMenu(cx); return; }
    if (this.justShut(kind)) return;
    this.closeUsage(cx);
    this.setModelCard("slider");
    this.drawerOn = null; this.showDrawer("model");
    this.focusInput();
    cx.notify();
  }

  modelPage(page, cx) {
    const m = this.menu;
    if (m?.kind !== "model" || m.page === page) return;
    const next = { ...m, page, pageOn: false, slider: page === "slider", drag: false,
      eff: m.pending ? m.eff : m.efforts.indexOf(m.effort) };
    this.menu = next;
    this.menuJump = page === "list";
    cx.notify();
    cx.timer.after(16, (cx) => { if (this.menu === next) { next.pageOn = true; cx.notify(); } });
  }

  /** Preview during a drag. A page switch, new receipt or Esc discards the drag. */
  effortDown(x, cx, width) {
    const m = this.menu;
    if (m?.kind !== "model" || !m.slider || m.pending || this.held() || this.editing) return;
    const i = stepAt(x, m.efforts.length, width);
    if (i < 0) return;
    m.drag = true; m.eff = i; cx.notify();
  }
  effortMove(x, cx, width) {
    const m = this.menu;
    if (!m?.drag) return;
    const i = stepAt(x, m.efforts.length, width);
    if (i >= 0 && i !== m.eff) { m.eff = i; cx.notify(); }
  }
  effortUp(cx) {
    const m = this.menu;
    if (!m?.drag) return;
    m.drag = false;
    this.chooseModelSetting(m, "effort", m.eff, cx);
  }

  /** Arrow keys and Tab only preview. Enter is the editor's submit event. */
  moveModelChoice(m, key, cx) {
    if (key === "up" || key === "down") {
      this.modelPage("list", cx);
      m = this.menu;
      const n = m.items.length;
      if (n) m.at = m.at < 0 ? (key === "down" ? 0 : n - 1) : (m.at + (key === "down" ? 1 : n - 1)) % n;
      this.menuJump = true;
    } else if ((key === "left" || key === "right") && m.efforts.length && !m.pending && !this.held() && !this.editing) {
      this.modelPage("slider", cx);
      m = this.menu;
      m.eff = Math.max(0, Math.min(m.efforts.length - 1, m.eff + (key === "right" ? 1 : -1)));
    } else if (key === "tab" || key === "shift-tab") {
      this.modelPage(m.slider ? "list" : "slider", cx);
    }
    cx.stop_propagation(); cx.notify();
    return true;
  }

  /** Only explicit choices enter the normal, session-checked command lane. */
  chooseModelSetting(m, section, i, cx) {
    if (this.p?.sdk && this.sdkData?.controls) return sdkChoose(this, m, section, i, cx);
    if (this.menu !== m || m?.kind !== "model" || m.pending || !this.sourceReady()) return;
    const isModel = section === "model";
    const value = isModel ? m.items[i]?.value : m.efforts[i];
    if (!value) return;
    if (this.held() || this.editing) {
      this.note = this.editing ? "Finish editing before changing the model." : "Close the terminal prompt before changing the model.";
      this.closeMenu(cx); return;
    }
    const { model, effort } = this.modelState();
    if (m.model !== model || m.effort !== effort) {
      this.syncModelCard(); cx.notify(); return;
    }
    this.modelPage("slider", cx);
    this.focusInput();
    if (isModel ? m.items[i].current : value === m.effort) return;
    const prefix = isModel ? "/model " : "/effort ";
    const command = prefix + value;
    const pending = [...this.pending_sends.filter(p => !p.retired), ...this.queue()];
    if (pending.findLast(p => p.text.startsWith(prefix))?.text === command) return;
    this.sendCommand(command, cx, true);
    if (this.sendJob?.fromPicker) { this.syncModelCard(); cx.notify(); }
    else this.closeMenu(cx); // A queued change is visible in the queue.
  }

  // ------------------------------------------------------------------ pictures and files

  // Only a native edit proposes a path. A restored message and slash command
  // remain literal. A remote path never causes a client file read by itself.
  offerPicture(candidate, cx) {
    if (!this.sourceReady() || this.uploading) return;
    if (this.machine) {
      this.pictureOffer = candidate;
      cx.notify();
    } else this.startAttachment([candidate.path], cx, { replace: candidate });
  }

  acceptPicture(offer, cx) {
    if (!this.machine || this.pictureOffer !== offer || this.input.value() !== offer.text) return;
    this.pictureOffer = null;
    this.startAttachment([offer.path], cx, { replace: offer });
  }

  cancelAttachment() {
    if (!this.attachment) return;
    this.attachment = null;
    this.uploading = false;
    this.note = null;
  }

  cliAttachment(cx) {
    if (this.sdkData?.harness !== "cli" || this.sdkData?.pictures) return false;
    this.sdkPrompt = { ...this.sdkPrompt, message: "Attach files or paste pictures in Claude Code. Your draft stays here." };
    cx.notify();
    return true;
  }

  pasteImage(cx) {
    if (this.cliAttachment(cx)) return;
    if (this.p?.sdk && (!this.sdkData?.pictures || this.images.length >= 4)) {
      this.note = "This session cannot attach another picture."; cx.notify(); return;
    }
    const platform = window()?.platform;
    if (platform !== "windows" && platform !== "macos") {
      this.note = "Drop or attach the image file on this computer."; cx.notify(); return;
    }
    const path = `${dataDir()}/paste-${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
    this.startAttachment([platform === "windows" ? path.replace(/\//g, "\\") : path], cx, { clipboard: platform });
  }

  dropped(paths, cx) {
    if (!paths?.length || this.uploading || !this.sourceReady()) return;
    if (this.p?.sdk) {
      if (this.cliAttachment(cx)) return;
      const pictures = paths.filter(p => /\.(png|jpe?g)$/i.test(p));
      if ((this.machine && !this.sdkData?.remoteV2) || !this.sdkData?.pictures || this.images.length + pictures.length > 4) {
        this.note = this.sdkData?.pictures ? "Attach up to four PNG or JPEG pictures." : "Pictures are disabled for this session."; cx.notify(); return;
      }
      if (pictures.length !== paths.length) {
        if (this.machine) {
          this.note = "Only PNG or JPEG uploads. Mention project files by their path on " + this.machine + ".";
          cx.notify(); return;
        }
        if (!this.sdkData.develop) {
          this.note = "Enable Tools in a new SDK tab to mention project files."; cx.notify(); return;
        }
        return this.startAttachment(paths, cx, { sdkFiles: true });
      }
    }
    if (this.machine && !this.p?.sdk) return this.startAttachment(paths, cx);
    for (const p of paths) IMAGE_EXT.test(p) ? this.addImage(p, cx) : this.addFile(p, cx);
    this.focusInput(); cx.notify();
  }

  // A single owner spans both clipboard conversion and the optional upload.
  // Enter can wait for that owner. Esc, an edit or a session change invalidates
  // the pending send. A lost reply must never trigger a second upload.
  startAttachment(paths, cx, { clipboard, replace, sdkFiles } = {}) {
    if (!paths.length || this.uploading || !this.sourceReady() || this.search) return;
    const { editing, addr, input } = this, target = this.currentTarget();
    // SSH SDK attachments travel only when sending via the authenticated
    // relay. Keep the draft on this computer until the user submits it.
    const machine = this.p?.sdk ? null : this.machine;
    const job = this.attachment = { replace, submit: null };
    const current = () => this.attachment === job && target() && this.editing === editing &&
      input === this.input && (!replace || (!this.slash && input.value() === replace.text));
    this.uploading = true;
    this.note = machine ? "Attaching to " + machine + "…" : null;
    this.focusInput();
    cx.spawn(async task => {
      let kept = false, error = null, complete = false;
      try {
        if (!current()) return;
        if (sdkFiles) {
          paths = await sdkAttachments(this, paths, exec, appHome());
          if (!current()) return;
          if (!paths || machine) { error = "Choose up to eight accessible project files or PNG/JPEG pictures."; return; }
        }
        if (clipboard) {
          await mkdir(dataDir(), { recursive: true });
          if (!current()) return;
          const [program, args] = clipboardCommand(clipboard, modDir(), paths[0]);
          const r = await exec(program, args, { timeout: 10000 }).catch(() => null);
          if (r?.code !== 0 || r.stdout.trim() !== "ok") { error = "No picture on the clipboard"; return; }
        }
        if (replace && !machine) {
          const exists = await fileProbe()(replace.path).catch(() => false);
          const sel = input.selected_range();
          if (sel.start !== replace.caret || sel.end !== sel.start) return;
          if (!exists) { complete = true; return; } // an ordinary text paste
        }
        const io = machine ? this.sourceIO(task, current) : null;
        for (const path of paths) {
          if (!current()) return;
          let dest = path;
          if (machine) {
            const r = await io.hc(["put", "--json", addr, path]);
            if (!current()) return;
            dest = r.code === 0 && JSON.parse(r.stdout)?.path;
            if (typeof dest !== "string" || !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(dest) ||
                /[\r\n\0]/.test(dest) || (IMAGE_EXT.test(path) && !IMAGE_EXT.test(dest))) throw new Error();
          }
          if (replace) input.set_selected_range(replace.range);
          if (IMAGE_EXT.test(dest)) {
            this.addImage(dest, task);
            // Only a successful, explicit put has a client-side original.
            // Never treat a path from history or the server as a local one.
            if (machine) {
              const preview = this.draftPicture(dest, path);
              if (clipboard) await preview.ready; // finish reading before unlink
            }
          } else {
            if (sdkFiles && /\S$/.test(input.value().slice(0, input.selected_range().start))) input.replace(" ");
            this.addFile(dest, task);
          }
          kept = true;
        }
        complete = true;
      } catch { error = machine ? "Could not attach the file. Check the remote connection." : "Could not attach the picture."; }
      finally {
        // Only the new clipboard export is ours. Never unlink a picked original.
        if (clipboard && (machine || !kept)) unlink(paths[0]).catch(() => null);
        if (this.attachment === job) {
          this.attachment = null; this.uploading = false;
          this.note = error;
          task.notify();
          if (complete && job.submit && target() && editing === this.editing && !this.search && !this.preview)
            this.submit(task, job.submit);
        }
      }
    });
    cx.notify();
  }

  attach(cx) {
    const current = this.currentTarget(), editing = this.editing;
    if (!current()) return;
    cx.spawn(async (cx) => {
      const prompt = this.p?.sdk && this.machine ? "Attach PNG or JPEG to " + this.machine
        : this.p?.sdk && this.sdkData?.develop ? "Add project path or attach picture"
        : this.machine ? "Upload to " + this.machine : "Attach";
      const ps = await pickFiles({ prompt, multiple: true });
      if (current() && editing === this.editing && ps?.length) this.dropped(ps, cx);
    });
  }

  // GPUI images require an app-relative file. A view owns only the copies it
  // created, even when another window shows the same session and path.
  draftPicture(path, upload) {
    const machine = this.p?.sdk ? null : this.machine;
    if (this.paused || !this.images.includes(path) ||
        !localImage(path, machine ? this.sess?.platform : window()?.platform, "")) return {};
    if (!this.draftPics) {
      const cache = this.draftPics = new DraftPictures(dataDir(), {
        mkdir, unlink, writeFile,
        read: (p, original) => original ? readFile(original) : !machine ? readFile(p) :
          remotePicture(machine, p, () => this.draftPics === cache && this.images.includes(p), this.yieldPicture),
      }, () => { this.redraw = true; });
    }
    return this.draftPics.get(path, upload);
  }

  previewDraft(i, cx) {
    const p = this.images[i], entry = this.draftPicture(p);
    this.draftHover = null;
    if (!entry.rel) {
      if (entry.failed) { this.note = "Picture preview unavailable. Check the file or connection."; cx.notify(); }
      else if (entry.ready) {
        const current = this.currentTarget();
        cx.spawn(async task => {
          await entry.ready;
          if (current() && this.images[i] === p && this.draftPics?.entries.get(p) === entry && entry.rel) this.previewDraft(i, task);
        });
      }
      return;
    }
    const paths = this.images.filter(path => this.draftPicture(path).rel);
    const at = this.images.slice(0, i).filter(path => this.draftPicture(path).rel).length;
    this.openPreview(paths, at, cx, null, Object.fromEntries(paths.map(path => [path, this.draftPicture(path).size])), true);
  }

  releasePictures() {
    this.cancelAttachment();
    this.draftHover = this.pictureOffer = null;
    const drafts = this.draftPics?.keep([]);
    this.draftPics = this.sdkUploads = this.sdkImageDrafts = null;
    const old = this.pictureCache;
    this.pictureCache = new Map();
    const work = [drafts];
    for (const pic of old?.values() ?? []) {
      if (pic.file) work.push(unlink(pic.file).catch(() => null));
    }
    return Promise.all(work);
  }

  async close() {
    if (this.liveBar) return;
    this.closeClaudePanel();
    await this.releasePictures();
  }

  // Only generated diagrams use the client cache directly. Other images
  // in remote history are scoped to this session and read from its host.
  remotePic(path) {
    if (!this.machine || !this.sess || !localImage(path, this.sess.platform, "")) return null;
    const cache = this.pictureCache, machine = this.machine;
    if (this.paused) return null;
    if (this.sess.sdk && (this.sdkData?.remoteMachine !== machine || this.sdkData?.session !== this.sess.id ||
        !remoteSDKPicture(this.sdkData, path, this.sdkPast))) return null;
    const old = cache.get(path);
    if (old && (!old.retry || Date.now() < old.retry)) return old;
    const pic = { rel: null, size: null };
    cache.set(path, pic);
    pic.ready = (async () => {
      const submitted = this.sess.sdk ? this.sdkUploads?.get(path) : null;
      const bytes = submitted ?? await remotePicture(machine, path, () => cache === this.pictureCache, this.yieldPicture);
      if (!bytes || cache !== this.pictureCache) return;
      const size = imageSize(bytes);
      if (!size || size.w * size.h > 64000000) return;
      const name = "remote-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + path.slice(path.lastIndexOf("."));
      const dir = dataDir() + "/thumbs", file = dir + "/" + name;
      await mkdir(dir, { recursive: true });
      if (cache !== this.pictureCache) return;
      try {
        await writeFile(file, bytes);
        if (cache !== this.pictureCache) return;
        if (submitted) this.sdkUploads?.delete(path);
        pic.file = file;
        pic.rel = "data/timeline-terminal-chat/thumbs/" + name;
        pic.size = size; this.redraw = true;
      } finally {
        if (!pic.file) await unlink(file).catch(() => null);
      }
    })().catch(() => null).finally(() => {
      if (!pic.rel) {
        pic.retry = Date.now() + 30000;
        if (cache === this.pictureCache && this.sess?.sdk) this.redraw = true;
      }
    });
    return pic;
  }

  thumbSize(path) {
    if (this.machine) return this.remotePic(path)?.size ?? null;
    if (!localImage(path, window()?.platform, dataDir())) return null;
    const p = String(path).replace(/\\/g, "/");
    // External images are measured from the bytes already being copied by thumb().
    if (!thumbSizes.has(p) && p.toLowerCase().startsWith(dataDir().toLowerCase() + "/")) {
      thumbSizes.set(p, null);
      readFile(path).then(imageSize).then(size => {
        if (size) { thumbSizes.set(p, size); this.redraw = true; }
      }).catch(() => null);
    }
    return thumbSizes.get(p) ?? null;
  }

  /** A picture's app-relative copy for image() (it reads only under the app folder): pasted
   *  ones are there already; others are copied once. undefined: not a picture to show. */
  thumb(path, diagram = false) {
    if (this.machine && !diagram) return this.remotePic(path)?.rel;
    if (!localImage(path, window()?.platform, dataDir())) return undefined;
    const p = String(path).replace(/\\/g, "/");
    const home = dataDir();
    if (p.toLowerCase().startsWith(home.toLowerCase() + "/")) return `data/timeline-terminal-chat/${p.slice(home.length + 1)}`;
    if (!IMAGE_EXT.test(p)) return undefined;
    if (thumbs.has(p)) return thumbs.get(p);
    thumbs.set(p, null);
    const name = `thumb-${[...p].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}${/\.\w+$/.exec(p)?.[0] ?? ".png"}`;
    (async () => {
      const bytes = await readFile(path);
      await mkdir(`${home}/thumbs`, { recursive: true }).catch(() => null);
      await writeFile(`${home}/thumbs/${name}`, bytes);
      thumbSizes.set(p, imageSize(bytes));
      thumbs.set(p, `data/timeline-terminal-chat/thumbs/${name}`); this.redraw = true;
    })().catch(() => null);
    return null;
  }

  // ------------------------------------------------------------------ the list

  /** Pictures shown large over the chat (Esc, a click outside or × closes; ‹ › between them;
   *  Ctrl+wheel or − ＋ zoom, a drag or the wheel moves a zoomed one; keys in previewKey). `sizes`: known sizes by path. */
  openPreview(paths, at, cx, label = null, sizes = null, draft = false) {
    const remote = this.machine && label !== "Mermaid" && !(this.p?.sdk && draft);
    const safe = p => remote ? localImage(p, this.sess?.platform, "") : localImage(p, window()?.platform, dataDir());
    if (!safe(paths?.[at])) return;
    const list = paths.filter(safe);
    at = paths.slice(0, at).filter(safe).length;
    this.preview = { draft, paths: list, at: Math.min(at, list.length - 1), label, scale: null, dx: 0, dy: 0, sizes: new Map(Object.entries(sizes ?? {})), drag: null };
    const pv = this.preview;
    for (const p of list) if (!pv.sizes.has(p)) cx.spawn(async (cx) => {
      if (remote && this.sess?.sdk && this.pictureCache.get(p)?.retry) this.pictureCache.delete(p);
      const pic = remote && this.remotePic(p);
      if (pic) await pic.ready;
      const size = remote ? pic?.size : await readFile(p).then(imageSize).catch(() => null);
      if (remote && !size && this.preview === pv && p === list[at]) {
        this.closePreview(cx); this.note = "Remote image unavailable. Check the connection and file size."; return;
      }
      pv.sizes.set(p, size);
      if (this.preview === pv) cx.notify();
    });
    // The view takes the keyboard (Esc, ← →, 0, F) once it's drawn.
    cx.timer.after(0, () => { if (this.preview === pv) this.pvFocus.focus(); });
    cx.notify();
  }
  closePreview(cx) { this.preview = null; this.previewShutAt = Date.now(); this.focusInput(); cx.notify(); }

  // A standalone layout may have no Files panel. Keep remote material on
  // its own host and show a literal excerpt, never open its path in Explorer.
  async openRemoteFile({ path, line, endLine }, cx) {
    const on = this.machine, current = this.currentTarget();
    if (!on || !current()) return;
    if (IMAGE_EXT.test(path)) { this.openPreview([path], 0, cx); return; }
    const raw = await readTextFile(path, { on }).catch(() => null);
    if (!current() || this.preview) return;
    if (raw == null || raw.includes("\0")) {
      this.note = "No text preview available. Open this file on " + on + "."; cx.notify(); return;
    }
    const lines = raw.split(/\r?\n/), first = Math.max(0, Math.min(lines.length - 1, (line || 1) - 1) - 8);
    const text = lines.slice(first, first + 300).map((s, i) =>
      (first+i+1 >= line && first+i+1 <= (endLine || line) ? "> " : "  ") + (first+i+1) + "  " + s).join("\n").slice(0, 64000);
    this.preview = { file: true, label: on + "   " + path, text };
    this.pvFocus.focus(); cx.notify();
  }

  previewLayer(t) {
    const pv = this.preview;
    if (pv.file) {
      // Indented Markdown is literal code, including links and embedded markup.
      return v_flex().id("remote-file").absolute().top(0).left(0).size_full().bg(t.canvas).track_focus(this.pvFocus)
        .on_key_down((e, cx) => { if (this.previewKey(e.keystroke ?? e.key, cx)) cx.stop_propagation(); })
        .child(h_flex().w_full().px(16).h(38).flex_none().gap(8)
          .child(div().flex_1().truncate().text_color(t.muted).child(pv.label))
          .child(div().id("file-close").cursor_pointer().p(6).on_click((_e,cx) => this.closePreview(cx)).child(icon("x", 15, t.foreground))))
        .child(div().id("remote-file-scroll").flex_1().w_full().min_h(0).overflow_y_scrollbar().px(16)
          .child(TextView.markdown("remote-excerpt", pv.text.replace(/^/gm, "    ")).raw_html(false).w_full()));
    }
    const path = pv.paths[pv.at];
    const rel = pv.draft ? this.draftPicture(path).rel : this.thumb(path, pv.label === "Mermaid");
    const n = pv.paths.length, many = n > 1;
    const z = this.z || 1, W = Math.max(160, this.W), H = Math.max(160, this.H);
    const size = pv.sizes.get(path) ?? null;
    // Fit keeps the picture clear of the bars (pics.js frameBox); zoomed, it moves under them.
    const box = frameBox(W, H, many);
    const fit = fitScale(size, box.w, box.h), s = pv.scale ?? fit;
    const dw = size ? size.w * s : box.w, dh = size ? size.h * s : box.h;
    const pan = clampPan(pv.dx, pv.dy, dw, dh, box.w, box.h);
    pv.dx = pan.dx; pv.dy = pan.dy;
    const cxm = box.x + box.w / 2, cym = box.y + box.h / 2;
    const left = cxm - dw / 2 + pan.dx, top = cym - dh / 2 + pan.dy;
    const zoomTo = (to, px = 0, py = 0) => { if (!size) return; const m = zoomAt(pv, s, to, px, py); pv.scale = to; pv.dx = m.dx; pv.dy = m.dy; };
    const stop = (f) => (_e, cx) => { cx.stop_propagation(); f(cx); cx.notify(); };
    // A click carries no place: the press before it does.
    const onPic = (p) => { if (!p) return true; const x = p.x / z, y = p.y / z; return x >= left && x < left + dw && y >= top && y < top + dh; };
    const big = dw > box.w + 0.5 || dh > box.h + 0.5;
    const view = div().id("pv-view").absolute().top(0).left(0).w(W).h(H).overflow_hidden().when(big, (d) => d.cursor_grab())
      .on_scroll_wheel((e, cx) => {
        if (!size) return;
        cx.stop_propagation();
        if (e.modifiers?.control) {
          const lp = e.local_position ?? { x: cxm * z, y: cym * z };
          if (e.delta.y) zoomTo(stepFrom(s, e.delta.y > 0 ? 1 : -1), lp.x / z - cxm, lp.y / z - cym);
        } else { pv.dx += e.delta.x / z; pv.dy += e.delta.y / z; }
        cx.notify();
      })
      .on_mouse_down("left", (e) => { pv.drag = { x: e.position.x, y: e.position.y, at: e.local_position, dx: pv.dx, dy: pv.dy, moved: false }; })
      .on_mouse_move((e, cx) => {
        const d = pv.drag;
        if (!d || e.pressed_button !== "left" || !big) return;
        const mx = (e.position.x - d.x) / z, my = (e.position.y - d.y) / z;
        if (!d.moved && Math.hypot(mx, my) < 4) return;
        d.moved = true; pv.dx = d.dx + mx; pv.dy = d.dy + my; cx.notify();
      })
      .on_click((e, cx) => {
        cx.stop_propagation();
        const moved = pv.drag?.moved, at = pv.drag?.at; pv.drag = null;
        // A click on the dark around the picture closes it, as anywhere else outside it.
        if (!moved && !onPic(at)) this.closePreview(cx);
      })
      .child(rel && size ? image(rel).absolute().left(left).top(top).w(dw).h(dh)
        : div().absolute().left(box.x).top(box.y).w(box.w).h(box.h).flex().items_center().justify_center()
          .child(rel ? image(rel).size_full() : div().text_size(TS.ui()).text_color(t.dim).child(rel === null ? "Loading…" : "Can't show this picture")));
    // Round buttons, dark enough to show over a bright picture; one that can't go further stays
    // where it is, dimmed and dead.
    const round = (id, name, d, f, tip, off = false) => div().id(id).size(d).rounded(LOOK.radius.full).flex_none().bg("#232327e6").flex().items_center().justify_center()
      .when(off, (b) => b.opacity(0.4).on_click((_e, cx) => cx.stop_propagation()))
      .when(!off, (b) => b.cursor_pointer().hover((x) => x.bg("#ffffff2e")).tooltip(tip).on_click(f))
      .child(icon(name, 18, "#ededf0"));
    const go = (d) => stop(() => { const to = pageTo(pv.at, n, d); if (to !== pv.at) { pv.at = to; pv.scale = null; pv.dx = pv.dy = 0; } });
    const name = pv.label ?? String(path).split(/[\\/]/).pop();
    const fade = globalThis.window.paint_path(PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build(),
      Background.linear_gradient(180, "#000000b3", "#00000000")).absolute().top(0).left(0).size_full();
    const topBar = h_flex().absolute().top(0).left(0).w(W).h(64).pl(28).pr(14).gap(12).items_center()
      .child(fade)
      .child(div().min_w(0).truncate().text_size(TS.body()).font_weight(500).text_color("#ededf0").child(name))
      .when(many, (h) => h.child(div().flex_none().text_size(TS.body()).text_color(t.muted).child(`${pv.at + 1} / ${n}`)))
      .child(div().flex_1())
      .when(!this.machine && window()?.platform === "windows", (h) => h.child(round("pv-open", "external-link", 38, stop(() => { exec("explorer.exe", [String(path).replace(/\//g, "\\")]).catch(() => null); }), "Open in the default app")))
      .child(round("pv-x", "x", 38, stop((cx) => this.closePreview(cx)), "Close (Esc)"));
    const side = (id, name, d, x) => div().absolute().top(H / 2 - 24).left(x).child(round(id, name, 48, go(d), d < 0 ? "Previous (←)" : "Next (→)", pageTo(pv.at, n, d) === pv.at));
    const pill = h_flex().absolute().bottom(20).left(0).w(W).justify_center().child(h_flex().id("pv-zoom").h(48).px(5).gap(4).items_center().rounded(LOOK.radius.full)
      .bg("#202024f0").border_1().border_color(LOOK.color.line).on_click((_e, cx) => cx.stop_propagation())
      .child(round("pv-out", "minus", 38, stop(() => zoomTo(stepFrom(s, -1))), "Zoom out (Ctrl+wheel)", !size))
      .child(div().id("pv-pct").w(52).h(38).rounded(LOOK.radius.full).flex().items_center().justify_center().text_size(TS.body()).font_weight(500).text_color("#e6e6ea")
        .when(Boolean(size), (d) => d.cursor_pointer().hover((x) => x.bg("#ffffff1a")).tooltip("Actual size (0)").on_click(stop(() => zoomTo(1))))
        .child(size ? `${Math.round(s * 100)}%` : "–"))
      .child(round("pv-in", "plus", 38, stop(() => zoomTo(stepFrom(s, 1))), "Zoom in (Ctrl+wheel)", !size))
      .child(div().w(1).h(24).mx(4).bg("#ffffff24"))
      .child(round("pv-fit", "fullscreen-off", 38, stop(() => { pv.scale = null; pv.dx = pv.dy = 0; }), "Fit to window (F)", !size)));
    return div().id("preview").absolute().top(0).left(0).size_full().bg("#000000d9").track_focus(this.pvFocus)
      .on_key_down((e, cx) => { if (this.previewKey(e.keystroke ?? e.key, cx)) cx.stop_propagation(); })
      .on_click((_e, cx) => this.closePreview(cx))
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(view)
      .child(topBar)
      .when(many, (d) => d.child(side("pv-prev", "chevron-left", -1, 24)).child(side("pv-next", "chevron-right", 1, W - 72)))
      .child(pill);
  }

  /** The large view's keys: Esc closes, ← → step (no wrapping), 0 is 100%, F fits. */
  previewKey(k, cx) {
    const pv = this.preview;
    if (!pv) return false;
    if (k === "escape") { this.closePreview(cx); return true; }
    if (pv.file) return false;
    if (k === "left" || k === "right") {
      const to = pageTo(pv.at, pv.paths.length, k === "right" ? 1 : -1);
      if (to !== pv.at) { pv.at = to; pv.scale = null; pv.dx = pv.dy = 0; cx.notify(); }
      return true;
    }
    if (k === "0" || k === "f") {
      if (k === "f") { pv.scale = null; pv.dx = pv.dy = 0; }
      else if (pv.sizes.get(pv.paths[pv.at])) {
        // 100% about the middle of the picture as it shows now.
        const box = frameBox(Math.max(160, this.W), Math.max(160, this.H), pv.paths.length > 1);
        const size = pv.sizes.get(pv.paths[pv.at]);
        const s = pv.scale ?? fitScale(size, box.w, box.h);
        const m = zoomAt(pv, s, 1, 0, 0); pv.scale = 1; pv.dx = m.dx; pv.dy = m.dy;
      }
      cx.notify();
      return true;
    }
    return false;
  }

  copy(id, text, cx) {
    cx.write_to_clipboard(text);
    this.copied = id;
    cx.timer.after(1500, (cx) => { if (this.copied === id) { this.copied = null; cx.notify(); } });
  }


  insertQuote(source, text, cx) {
    if (!this.sourceReady() || !text?.trim()) return;
    if (this.search) this.closeSearch(cx);
    this.excerpt = { source, text };
    this.selection = null;
    if (this.slash) this.setText(this.text(), cx);
    this.closeMenu(cx);
    this.endHistory();
    this.focusInput();
    cx.notify();
  }

  // Selection mode belongs to a single block, even across tool rows in the
  // same reply. Esc returns the last block to syntax colours before Stop.
  toggleCode(key, cx) {
    if (!this.selectingCode.delete(key)) this.selectingCode.add(key);
    if (this.selection?.id === "log-" + idOf(key)) this.selection = null;
    this.consoleFocus?.focus();
    cx.notify();
  }

  quoteSelection(cx) {
    const sel = this.selection;
    if (sel) this.insertQuote(sel.source, sel.text, cx);
  }

  // Search never borrows the draft editor or advances the live transcript
  // cursor. New messages keep arriving there while these results stay still.
  openSearch(cx) {
    this.filePicker = null;
    if (!this.sourceReady() || this.preview || this.loading) return;
    if (this.search) {
      this.searchInput.focus();
      this.searchInput.set_selected_range({ start: 0, end: this.searchInput.value().length });
      return;
    }
    this.closeMenu(cx);
    this.closeUsage(cx);
    // Ctrl+F can run after native scrolling but before the wheel callback or
    // its next render. Snapshot the window actually on screen for Esc.
    if (this.scrollTurn && !this.seek) this.updatePin(cx);
    const { list, open, folded, fileGroups, quiet, pinned, firstKey, tail, lastIndex } = this;
    const pageAnchor = pinned ? null : this.pageAnchor?.around ? firstKey : this.pageAnchor;
    const previous = { list, open, folded, fileGroups, quiet, pageAnchor, pinned, firstKey, tail, lastIndex,
      // Reuse the original ledger on Esc. renderLedger still checks source
      // identity, visibility and permission state if new rows arrived.
      ledgerCache: this.ledgerCache,
      range: this.range, historySpace: this.historySpace, headSize: this.headSize,
      pageRows: this.pageRows, turnAnchor: this.turnAnchor, nextPage: this.nextPage, earlier: this.earlier };
    this.searchInput.set_value("");
    const s = this.search = { previous, rows: this.rows, query: "", hits: [], at: -1, loading: false };
    const cached = this.ledgerCache;
    if (cached?.rows === s.rows && !cached.quiet && !cached.blockedId && !cached.folded.size)
      s.items = cached.items;
    if (this.log?.start) {
      const log = s.history = new this.p.Log(this.log.path, this.machine);
      log.records = this.log.records.slice();
      log.start = this.log.start;
    }
    this.selection = this.hoverRail = null;
    this.open = new Set(open);
    this.fileGroups = new Map(fileGroups);
    // Use the private handle even before typing and when nothing matches.
    // Scrolling a blank search must not move the live conversation.
    this.list = this.searchList;
    this.scrollSeek = this.dragY = this.range = null;
    this.scrollTurn = null; this.scrollDirection = 0;
    this.pinned = false;
    this.pageAnchor = pinned ? null : pageAnchor ?? firstKey;
    s.height = list.viewport_size?.().height;
    s.heights = new Map();
    this.seek = pinned ? "end" : firstKey ? {
      key: firstKey, y: (this.W <= 670 ? 13 : 17) + (previous.range?.top ?? 0) + this.historySpace - list.offset().y,
    } : "start";
    cx.timer.after(0, () => { if (this.search === s) this.searchInput.focus(); });
    cx.notify();
  }

  closeSearch(cx) {
    this.filePicker = null;
    const s = this.search;
    if (!s) return;
    this.search = null;
    Object.assign(this, s.previous);
    this.dragY = null;
    this.scrollTurn = null; this.scrollDirection = 0;
    this.hoverRail = this.selection = this.seek = null;
    if (this.fresh && this.firstKey) {
      if (this.pinned || !this.pageAnchor) this.pageAnchor = this.firstKey;
      this.pinned = false;
    }
    if (!cx) return;
    this.searchInput.set_value("");
    const scope = this.scope;
    cx.timer.after(0, () => { if (scope === this.scope && !this.search && this.sourceReady()) this.focusInput(); });
    cx.notify();
  }

  updateSearch(cx, expanded = false) {
    const s = this.search;
    if (!s) return;
    const query = this.searchInput.value().trim();
    if (!expanded && query === s.query) return;
    if (!expanded) s.aim = null;
    const last = s.hits[s.at];
    s.query = query;
    s.items ??= ledger(s.rows, { knownTurn: this.knownTurn });
    s.hits = findEntries(s.items, query, this.p);
    const same = expanded && last ? s.hits.findIndex(hit => hit.occurrence === last.occurrence &&
      (last.tool != null ? hit.tool === last.tool : hit.key === last.key)) : -1;
    s.at = same >= 0 ? same : s.hits.length - 1;
    const hit = s.hits[s.at];
    if (same >= 0 && last.key === hit.key && last.start === hit.start) {
      // Earlier pages changed the result index. Keep any manual scrolling.
      if (!this.seek && this.firstKey) this.pageAnchor = this.firstKey;
    } else if (hit) this.moveSearch(0, cx);
    // Changing the query to a miss must not hide the row we just revealed
    // or invalidate the scroll anchor. Esc restores the original folds.
    else if (last) this.seek = null;
    if (query && s.history && !s.loading && !s.error) {
      s.loading = true;
      cx.timer.after(140, cx => {
        if (this.search !== s) return;
        if (!s.query) { s.loading = false; cx.notify(); return; }
        cx.spawn(cx => this.searchHistory(s, cx));
      });
    }
    cx.notify();
  }

  async searchHistory(s, cx, browsing = false) {
    const log = s.history, anchor = this.pageAnchor;
    try {
      while (log.start && this.search === s && (s.query || browsing)) {
        const before = log.start;
        const loaded = await log.older().catch(() => null);
        // Keep every page we could read if a still older range is unavailable.
        if (loaded == null || log.start >= before) { s.error = "Earlier history unavailable"; break; }
        if (!s.query) break; // scrolling a blank search reads one earlier range at a time
      }
      if (this.search !== s || (!s.query && !browsing)) return;
      const { rows } = this.p.buildTimeline(log.records, { cwd: this.sess.cwd, live: this.held() || this.status === "working" });
      s.rows = rows.filter(r => !this.withdrawn.has(r.key));
      s.items = null;
      if (!log.start || s.error) s.history = null;
      this.updateSearch(cx, true);
      if (browsing && !s.query && !s.error && this.pageAnchor === anchor && this.scrollDirection > 0) this.shiftWindow(cx, true, true);
      // Once the full history is known, keep its turn numbers on the live
      // tail too, without retaining earlier messages after search closes.
      if (!log.start && !s.error) {
        const first = this.rows.find(r => r.kind === "user");
        const item = first && s.items.find(it => it.kind === "user" && it.r.key === first.key);
        if (item) this.knownTurn = { key: first.key, n: item.n };
      }
    } catch {
      s.error = "Earlier history unavailable";
    } finally {
      s.loading = false;
      if (this.search === s) cx.notify();
    }
  }

  moveSearch(delta, cx) {
    const s = this.search;
    if (!s?.hits.length) return;
    this.filePicker = null;
    s.at = (s.at + delta + s.hits.length) % s.hits.length;
    const hit = s.hits[s.at];
    s.preview = hit;
    Object.assign(this, revealEntry(s.previous, hit));
    this.seek = { key: hit.key, ratio: ["name", "title", "description"].includes(hit.field) ? 0 : hit.ratio ?? 0 };
    this.selection = this.hoverRail = null;
    cx.notify();
  }

  searchBar(t, w, inset) {
    const s = this.search, hit = s.hits[s.at], compact = w < 470;
    const ink = t.inlineInk ?? t.accent;
    const tint = /^#[0-9a-f]{6}$/i.test(ink);
    const count = hit ? (s.at + 1) + " / " + s.hits.length : !s.query ? "" : s.loading ? "…" : "No matches";
    const state = this.held() ? "Waiting for you" : s.error ?? (s.loading ? "Searching history…" : this.fresh ? this.fresh + " new" : "");
    const button = (id, tip, name, fn, enabled = true) => h_flex().id("search-" + id).w(compact ? 30 : 34).h(34)
      .justify_center().rounded(LOOK.radius.seg).flex_none().tooltip(tip).text_color(enabled ? t.foreground : t.dim)
      .when(enabled, b => b.cursor_pointer().hover(d => d.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { if (this.search === s) fn(cx); })).child(icon(name, 16));
    const text = (value, color) => div().min_w(0).truncate().text_color(color).child(value);
    const keys = this.wantedKeys();
    const dispatch = (e, cx) => { if (this.search === s) this.keyDown(e, cx); };
    // Keep search mode distinct from the prompt, including an empty query
    // and while reading the transcript with focus outside the input.
    const panel = v_flex().id("search-box").w(w).px(compact ? 6 : 10)
      .rounded(LOOK.radius.sm).border_1().border_color(tint ? ink + "99" : ink)
      .bg(tint ? ink + "17" : t.raised)
      .on_click((_e, cx) => { if (this.search === s) this.searchInput.focus(); })
      .key_context(keyContext(keys)).on_key_down(dispatch);
    for (const key of keys) panel.on_action("timeline-terminal-chat-" + key, (_e, cx) => dispatch({ keystroke: key }, cx));
    if (compact && state) panel.child(h_flex().w_full().pt(3).text_size(12).child(text(state, t.muted)));
    return v_flex().w_full().px(inset).pt(5).pb(5).flex_none().child(panel.child(
      h_flex().w_full().h(46).gap(compact ? 2 : 5).items_center().text_size(13).text_color(t.muted)
        .child(h_flex().w(compact ? 22 : 26).flex_none().justify_center().child(icon("search", 17, ink)))
        .child(div().min_w(0).flex_1().child(Input.new(this.searchInput).h(34).text_size(14).text_color(t.foreground)))
        .when(!compact && !!state, h => h.child(text(state, t.muted)))
        .when(!!count, h => h.child(text(count, hit ? ink : t.muted).flex_none().px(compact ? 2 : 5).font_weight(500)))
        .child(div().w(1).h(20).flex_none().bg(tint ? ink + "40" : t.rule))
        .child(button("prev", "Previous match (Shift+Enter)", "arrow-up", cx => this.moveSearch(-1, cx), !!hit))
        .child(button("next", "Next match (Enter)", "arrow-down", cx => this.moveSearch(1, cx), !!hit))
        .child(button("close", "Return to reading position (Esc)", "x", cx => this.closeSearch(cx)))));
  }

  toggleTurn(key, cx) {
    if (key == null || !this.pageRows.some(it => it.turnKey === key)) return;
    const prompt = "user|" + key;
    const opening = this.folded.has(key);
    this.folded = new Set(this.folded);
    if (opening) this.folded.delete(key);
    else this.folded.add(key);
    this.selection = null;
    this.hoverRail = null;
    // A long answer's prompt can be outside the mounted rows. Its current
    // anchor disappears on collapse, so reveal the original prompt.
    if (!this.pageRows.some(it => it.key === prompt)) {
      this.pageAnchor = prompt;
      this.pinned = false;
      this.seek = prompt;
      cx.notify();
      return;
    }
    const latest = this.pageRows.findLast(it => it.turnKey != null)?.turnKey === key;
    if (this.pinned && (!opening || latest)) this.seek = "end";
    else {
      this.pinned = false;
      this.pageAnchor = this.firstKey;
      this.seek = prompt;
    }
    cx.notify();
  }

  toggleQuiet(cx) {
    this.quiet = !this.quiet;
    this.selection = null;
    if (!this.pinned) {
      const y = (this.W <= 670 ? 13 : 17) + this.historySpace - this.list.offset().y;
      const point = this.range?.readingPoint(y, this.list.viewport_size().height);
      this.pageAnchor = point ? { around: point.key } : this.turnAnchor;
      this.seek = point ?? this.turnAnchor;
    }
    cx.notify();
  }

  goLatest(cx) {
    this.scrollTurn = null; this.scrollDirection = 0;
    this.pageAnchor = null; this.pinned = true; this.fresh = 0;
    this.selection = null; this.seek = "end"; cx.notify();
  }

  loadOlder(cx) {
    if (this.search || this.older || !this.log?.start || this.paused) return;
    const log = this.log, first = this.firstKey, before = log.start, records = log.records;
    this.older = true;
    this.historyError = false;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await log.older();
        if (log !== this.log || records !== log.records) return;
        // An empty range can be valid (only metadata or filtered lines).
        // The byte cursor, not the number of parsed records, proves progress.
        if (log.start >= before) { this.historyError = true; return; }
        // A dispatch can predate the bounded tail read on reconnect.
        if (this.pending_sends.some(p => p.logEnd >= log.start && p.logEnd < before)) this.rebaseDelivery = true;
        const fresh = this.fresh;
        if (this.activity && this.p.backgroundTasks) this.activity.read(this.p.backgroundTasks(log.records), true);
        this.rebuild(cx);
        this.fresh = fresh;
        // Reading ahead is not a navigation request. In particular a late
        // SSH reply must not pull someone back after they reversed direction.
        if (this.firstKey === first && this.scrollDirection > 0 && !this.pinned &&
            !this.paused && !this.search && !this.seek) this.shiftWindow(cx, true, true);
      } catch {
        if (log === this.log && records === log.records) this.historyError = true;
      } finally {
        if (log === this.log) {
          this.older = false;
          const request = this.pendingRecall;
          this.pendingRecall = null;
          // A key can join an outstanding scroll read. Continue through
          // metadata-only pages, but never replace a newer edit or selection.
          if (request && request === this.promptCaret && log.records === records && log.start < before &&
              !this.historyError && !this.paused && !this.search && !this.menu && !this.preview && !this.usageOpen &&
              request.input === this.input && request.text === this.input.value()) {
            const range = this.input.selected_range();
            if (range.start === request.start && range.end === request.end) this.recall("up", cx);
          }
          cx.notify();
        }
      }
    });
  }

  // Slide by half a window. Keep the shared edge at the same screen Y,
  // including file rows, the unread-history placeholder and the two insets.
  shiftWindow(cx, earlier, loaded = false) {
    const list = this.list, s = this.search, height = list.viewport_size().height;
    const y = list.offset().y, below = list.content_size().height - y - height;
    const head = s ? 0 : this.historySpace, gap = this.W <= 670 ? 13 : 17;
    const range = this.range;
    if (!range || !this.firstKey || !height || this.pinned) return;
    const { top, bottom } = range;
    // A reversal before the next paint may leave part of the viewport
    // beyond the opposite edge of the mounted rows.
    if (this.earlier && y < top) earlier = true;
    else if (this.nextPage && below < bottom) earlier = false;
    const key = earlier ? this.firstKey : this.pageRows.at(-1).key;
    // Dragging the native thumb can skip any number of mounted windows.
    // A jump to an endpoint must never require another wheel gesture.
    if (!loaded && ((y <= 1 && this.earlier) || (below <= 3 && this.nextPage))) {
      this.pageAnchor = y <= 1 ? range.items[0].key : null;
      this.seek = y <= 1 ? "start" : "end";
      cx.notify();
      return;
    }
    const target = !loaded && range.target(y, below, height, head, gap);
    if (target) {
      this.pageAnchor = { around: target.key };
      this.seek = target;
      cx.notify();
      return;
    }
    const distance = earlier ? y - top : below - bottom;
    const edge = head && earlier ? head + 400 : Math.max(480, height);
    if (distance > edge) return;
    if (earlier && !this.earlier && !loaded) {
      if (s?.history && !s.loading && !s.error) {
        s.loading = true;
        cx.spawn(cx => this.searchHistory(s, cx, true));
      } else if (!s && !this.historyError) this.loadOlder(cx);
      return;
    }
    if (!earlier && !this.nextPage) return;
    // A merged command or tool group may change its height on prepend.
    // Use its bottom edge when we know the previous measured height.
    const measured = earlier && !s && this.headSize?.key === key ? this.headSize.height : 0;
    const fallback = earlier ? this.pageRows[1]?.key : key;
    this.pageAnchor = { around: key, fallback };
    this.seek = earlier ? { key, fallback, after: !!measured, y: gap + head + top + measured - y, height }
      : { key: this.tail, fallback, after: true, y: height + below - bottom - (gap - 5), height };
    this.pinned = false;
    cx.notify();
  }

  updatePin(cx) {
    const list = this.list;
    const bottom = list.offset().y + list.viewport_size().height >= list.content_size().height - 3;
    if (bottom === this.pinned) return;
    this.pinned = bottom; this.pageAnchor = bottom ? null : this.firstKey;
    if (bottom) {
      this.fresh = 0;
      if (this.nextPage) this.seek = "end";
    }
    cx.notify();
  }

  trackDrag(cx, released, e) {
    const list = this.list, y = list.offset().y;
    let before = this.dragY;
    if (before == null) {
      // GPUI consumes mouse-down on its own scrollbar. The passive window
      // events still report the native offset, even on release outside the bar.
      const last = list.content_size().height - list.viewport_size().height;
      const low = this.range.top, high = last - this.range.bottom;
      const point = e.local_position, bounds = e.bounds;
      const onBar = point && bounds && point.x >= bounds.width - 18 * (this.z || 1) &&
        point.x <= bounds.width && point.y >= 0 && point.y <= bounds.height;
      // A release inside a popup has no press in the list. At fractional
      // scale the native offset can exceed content minus viewport by a few
      // floating-point units. Don't dismiss the popup for that rounding.
      if (!onBar && y >= low - 0.01 && y <= high + 0.01) return;
      before = this.pinned ? last : Math.max(low, Math.min(high, y));
      if (!this.pinned && !this.search && last - y <= 3 && before === y) this.scrolled(cx);
    }
    this.dragY = released ? null : y;
    if (before !== y) this.scrolled(cx, before - y);
  }

  scrolled(cx, delta = 0) {
    if (this.filePicker) { this.filePicker = null; cx.notify(); }
    // A fast drag can cross several windows before GPUI paints even one.
    // Supersede only an unpainted scroll request, never a search or fold.
    if (this.seek && this.seek === this.scrollSeek) {
      this.seek = null;
      this.pageAnchor = this.pinned ? null : this.firstKey;
    }
    const s = this.search, list = this.list, scope = this.scope, anchor = this.pageAnchor;
    if (s) {
      if (this.seek?.corrected && this.seek === s.aim) this.seek = null;
      s.aim = null;
    }
    // Several wheel events can arrive before native layout catches up.
    // Only the latest intent may move the window, even at a shared edge.
    const turn = this.scrollTurn = {};
    this.scrollDirection = Math.sign(delta);
    cx.timer.after(0, cx => {
      if (turn !== this.scrollTurn) return;
      this.scrollTurn = null;
      if (this.search !== s || this.scope !== scope || this.list !== list ||
          this.pageAnchor !== anchor || this.seek || this.paused) return;
      if (!s) this.updatePin(cx);
      if (delta) this.shiftWindow(cx, delta > 0);
      this.scrollSeek = this.seek;
    });
  }

  renderLedger(t, w, inset, onScreen, cx) {
    const blockedId = !this.search && this.held() && this.dialog ? this.pendingTool?.id : null;
    const search = this.search, source = search?.rows ?? this.rows;
    const cached = this.ledgerCache;
    if (!cached || cached.rows !== source ||
        cached.folded !== this.folded || cached.blockedId !== blockedId || cached.quiet !== this.quiet) {
      const options = { blockedId, quiet: this.quiet, folded: this.folded, knownTurn: this.knownTurn };
      const searchable = !this.quiet && !this.folded.size && this.search?.items;
      this.ledgerCache = { ...options, rows: source, items: searchable || ledger(source, options) };
      // Reserve a third digit before reading earlier turns. Keep the gutter stable
      // when switching pages or searching back across turn 100.
      const last = this.ledgerCache.items.findLast(it => it.n);
      this.turnDigits = Math.max(this.turnDigits || 2, this.log?.start ? 3 : 2, String(last?.n || 0).length);
    }
    const pending = this.search ? [] : this.pending_sends;
    const steps = pending.length ? this.ledgerCache.items.slice() : this.ledgerCache.items;
    for (const r of pending) steps.push({ kind: "pending", key: "pending|" + r.at, r });
    // A jump between archived pages replaces every native TextView at once.
    // Keep the scroll range, but bound the work of painting a fresh SDK window.
    const limit = this.p?.sdk ? Math.max(24, Math.min(48, Math.ceil(this.H / 26))) : undefined;
    const page = pageOf(steps, this.pinned && !this.search ? null : this.pageAnchor, limit, true);
    const previousHead = this.firstKey;
    this.pageRows = page.rows;
    // A folded or paged-out block must not keep intercepting Esc in the
    // composer. Search uses its own window and restores the original page.
    if (!search && this.selectingCode.size) {
      for (const key of this.selectingCode) {
        if (!page.rows.some(row => row.key === key)) this.selectingCode.delete(key);
      }
    }
    this.firstKey = page.rows[0]?.key;
    const retained = this.pageAnchor === previousHead;
    if (!search && !this.pinned && (this.pageAnchor?.around || retained)) this.pageAnchor = this.firstKey;
    this.turnAnchor = page.rows.find(x => x.kind !== "ops")?.key;
    this.nextPage = page.next;
    const rows = presentPage(withFileRows(page.rows, this.fileIndex, page.rows.length, this.localFiles, this.fileGroups), this.turnDigits);
    // The slice boundary is not a new turn. Keep the same gaps and author
    // labels when a measured row moves between the middle and either edge.
    if (page.start && rows.length) rows[0].pageStart = false;
    const range = this.range ??= new ScrollRange(search?.previous?.range);
    const oldTop = range.top + (search ? 0 : this.historySpace);
    range.layout(steps, page, rows, w, this.reading);
    prepareMotion(this, rows, onScreen, cx);
    if (onScreen) this.checkLinks(rows, cx);
    // GPUI excludes the scroller's own margin from its scroll range. Keep
    // both insets inside the tracked children so the last line stays visible.
    const gap = this.W <= 670 ? 13 : 17;
    const elements = [div().h(gap).flex_none()];
    this.earlier = !!page.previous;
    if (!search) {
      const waiting = !page.previous && this.log?.start > 0;
      this.historySpace = waiting ? 168 : 0;
      if (this.historySpace) {
        const log = this.log;
        const retry = waiting && this.historyError ? cx => {
          if (log !== this.log) return;
          this.scrollDirection = 1;
          this.loadOlder(cx);
        } : null;
        elements.push(historySkeleton(t, w, this.older, retry, this.turnDigits));
        // A tail of metadata or one short message may not have a scrollbar.
        if (onScreen && waiting && !this.historyError && !this.older && this.pinned) {
          cx.timer.after(0, cx => {
            if (log !== this.log || this.search || !this.pinned || this.historyError || !this.historySpace) return;
            const height = this.list.viewport_size().height;
            if (height && this.list.content_size().height <= height + this.historySpace) this.loadOlder(cx);
          });
        }
      }
    }
    // Receiving an older range or changing the reading width can move the
    // upper spacer. Leave the reader on the same content, even after reversal.
    if (oldTop !== range.top + (search ? 0 : this.historySpace) && retained && !this.seek && !this.pinned && this.firstKey) {
      this.seek = { key: this.firstKey, y: gap + oldTop - this.list.offset().y, height: this.list.viewport_size().height };
    }
    if (range.top) elements.push(div().h(range.top).flex_none());
    const firstRow = elements.length;
    // A panel resize reflows the rows before the highlighted text. Keep
    // the result visible only until the reader scrolls away from it.
    const last = search?.aim;
    if (!this.seek && last?.ratio != null && (last.width !== w || last.paneHeight !== this.H))
      this.seek = { key: last.key, ratio: last.ratio };
    // Keep the zero-height marker through follow-up renders: native
    // scroll_to_item resolves its child index at layout, after JS redraws.
    const aim = this.seek?.key ? this.seek : !this.seek ? search?.aim : null;
    if (search && aim) {
      aim.width = w;
      aim.paneHeight = this.H;
      search.aim = aim;
    }
    const measured = (size, key, cx) => {
      if (!search || this.search !== search) return;
      const h = size.height / (this.z || 1);
      if (key) search.heights.set(key, h);
      else search.height = h;
      // The viewport may settle before a TextView supplies the real row
      // height. Correct each independently, never after a manual scroll.
      const target = search.aim;
      if (!target || this.seek || target.ratio == null) return;
      if (key ? key === target.key && h > search.height / 2 && Math.abs(target.row - h) > 1
              : Math.abs(target.height - h) > 1) {
        target.corrected = true;
        this.seek = target;
        cx.notify();
      }
    };
    for (const it of rows) {
      elements.push(div().id("row-" + idOf(it.key)).w(w).flex_none().min_w(0)
        .child(draw(this, it, t, w))
        .on_size_change((_size, cx) => {
          if (range !== this.range) return;
          range.measure(it.key, _size.height / (this.z || 1));
          if (search) return measured(_size, it.key, cx);
          if (!this.search && it.key === this.firstKey) this.headSize = { key: it.key, height: _size.height / (this.z || 1) };
          // Markdown and pictures can gain height after their first layout.
          if (this.pinned && !this.search && this.lastIndex != null) this.list.scroll_to_item(this.lastIndex);
        }));
    }
    if (range.bottom) elements.push(div().h(range.bottom).flex_none());
    elements.push(div().h(gap - 5).flex_none()); // The composer adds 5 px above its border.
    if (aim) {
      let i = rows.findIndex(it => it.key === aim.key);
      if (i < 0 && aim.fallback) i = rows.findIndex(it => it.key === aim.fallback);
      if (i >= 0) {
        // scroll_to_item only reveals a direct child. A transparent viewport-
        // sized marker with zero net height gives it an exact interval to show.
        const height = aim.height = search?.height || aim.height || Math.max(1, this.H - 70);
        // A native row that stays the same height when search opens may
        // not emit another resize, even with a different excerpt.
        const head = aim.head ?? 0, tail = aim.tail ?? 0;
        const estimate = aim.previewHeight ? aim.previewHeight + head + tail : 0;
        const row = aim.row = search?.heights.get(aim.key) ?? (estimate || range.sizes.get(aim.key)?.height || 0);
        const within = head + Math.max(0, row - head - tail) * (aim.ratio ?? 0);
        const y = aim.y ?? height * 0.35 - (row > height / 2 ? within : 0);
        const at = firstRow + i + (aim.after && (rows[i].key === aim.key || aim.key === this.tail) ? 1 : 0);
        elements.splice(at, 0, div().w(1).h(height).flex_none().mt(-y).mb(y - height));
        if (this.seek === aim) this.list.scroll_to_item(at);
      }
    }
    this.lastIndex = elements.length - 1;
    const movedEnd = this.tail !== rows.at(-1)?.key || oldTop !== range.top + this.historySpace;
    const dest = this.seek || (this.pinned && !search && movedEnd ? "end" : null);
    this.tail = rows.at(-1)?.key;
    this.scrollSeek = this.seek = null;
    if (dest === "end" || dest === "start") this.list.scroll_to_item(dest === "end" ? this.lastIndex : 0);
    else if (dest && !aim) {
      const i = rows.findIndex(it => it.key === dest);
      if (i >= 0) this.list.scroll_to_item(firstRow + i);
    }
    return v_flex().w_full().flex_1().min_h(0).id("console-log").pl(inset)
      .overflow_y_scrollbar().track_scroll(this.list)
      .on_size_change((_size, cx) => {
        if (search) return measured(_size, null, cx);
        if (this.pinned && !this.search) this.list.scroll_to_item(this.lastIndex);
      })
      .on_mouse_down("left", () => {
        this.consoleFocus.focus();
        this.dragY = this.list.offset().y;
      })
      .on_scroll_wheel((e, cx) => { if (e?.delta?.y) this.scrolled(cx, e.delta.y); })
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button === "left" && this.range === range) this.trackDrag(cx, false, e);
      })
      .on_window_mouse_up("left", (e, cx) => {
        if (this.range === range) this.trackDrag(cx, true, e);
      })
      .children(elements);
  }

  // Check bounded batches after layout. Sessions have separate indexes.
  checkLinks(visible, cx) {
    if (this.checkingLinks || !this.localFiles) return;
    const hits = visible.filter(x => x.links?.pending).map(x => x.links);
    if (!hits.length) return;
    const index = this.fileIndex;
    this.checkingLinks = true;
    cx.timer.after(0, (cx) => cx.spawn(async (cx) => {
      if (index !== this.fileIndex) return;
      try { await checkFileBatch(hits.reverse(), this.p?.sdk ? sdkFileProbe(this, exec, appHome()) : fileProbe(this.machine)); }
      finally {
        if (index === this.fileIndex) { this.checkingLinks = false; cx.notify(); }
      }
    }));
  }

  empty(t) {
    const a = agents().find((x) => x.address === this.addr);
    const k = terminals().find((x) => x.address === this.addr);
    const pic = a ? programIcon(a.program, 28, t.muted) : null;
    const msg = this.sourceIssue ? "Waiting for a verified session" : this.readError ? `Can't read the conversation: ${this.readError}` : this.loading ? "Reading the conversation…" : this.sess?.missing ? `This ${this.p.name}'s conversation log wasn't found` : null;
    return v_flex().flex_1().items_center().justify_center().gap(8)
      .when(Boolean(pic), (v) => v.child(pic))
      .child(div().text_size(TS.body()).font_weight(600).text_color(t.foreground).child(a ? agentTitle(a) : this.p.name))
      .child(div().text_size(TS.body()).text_color(t.dim).child(msg ?? `Ask ${this.p.name} anything in ${folderLabel(this.sess?.cwd ?? k?.cwd ?? "")}`));
  }

  // ------------------------------------------------------------------ the view

  render(cx) {
    if (this.liveBar) return this.renderClaudeBar();
    if (this.launcher) return this.pickList(cx);
    this.scheduleUsage(cx);
    this.fonts ??= new Set(fonts());
    const prefs = preferences(this);
    this.reading = resolveAppearance(settings(), null, this.fonts, this.W, prefs);
    // Another pane can enable Follow terminal while a font search is open.
    if (prefs.follow && this.menu?.fontKey) {
      this.menu.fontKey = null;
      this.menu.items = [];
      if (shownNow(this.where)) this.focusInput();
    }
    setFont(this.reading);
    const t = consoleTheme(theme());
    const onScreen = shownNow(this.where);
    if (onScreen && !this.loop && !checking()) this.start(cx);
    if (!onScreen && this.loop) this.stop();
    const W = this.W, H = this.H;
    const { inset, w } = readingColumn(W);
    this.mw = w;
    const hasRows = this.rows.length || this.pending_sends.length || this.log?.start > 0;
    const z = zoom();
    const root = v_flex().size_full().bg(t.canvas).rounded(8).overflow_hidden().relative().font_weight(font().weight)
      .on_size_change((size, cx) => { const W = size.width / z, H = size.height / z; if (W !== this.W || H !== this.H) { this.W = W; this.H = H; this.filePicker = null; cx.notify(); } })
      .on_drop((e, cx) => { if (!this.search && this.sourceReady()) this.dropped(e.paths, cx); });
    if (!this.addr) {
      const machine = machineOf(activeTab()) ?? machineOf(this.where.terminal);
      const unavailable = machine && !machines().some(m => m.name === machine && m.layout === "ready");
      const message = unavailable ? "Waiting for a connection to " + machine + "…"
        : wanted(this.where) ? "Checking session…"
        : this.where.terminal ? "This agent's terminal is unavailable" : "No Claude Code agent in this tab";
      return root.child(v_flex().flex_1().items_center().justify_center().text_size(TS.ui()).text_color(t.dim).child(message));
    }
    // A tab switch can render before the next controller tick. Never flash the
    // preceding terminal's transcript or its draft in the destination tab.
    if (onScreen && (wanted(this.where) !== this.addr || (this.sessionKey && !this.readError && !this.sourceReady()))) {
      return root.child(v_flex().flex_1().items_center().justify_center().text_size(TS.ui()).text_color(t.muted).child("Checking session…"));
    }
    if (this.sourceIssue || !this.sessionKey) {
      return root.child(this.empty(t)).child(h_flex().w_full().py(10).px(inset).gap(8)
        .text_size(TS.meta()).text_color(t.muted).child(icon("circle-alert", 13))
        .child(div().flex_1().min_w(0).child(this.sourceIssue ?? "Checking session…"))
        .child(div().id("source-terminal").cursor_pointer().text_color(t.accent).on_click(() => this.toTerminal()).child("Terminal")));
    }
    if (onScreen) this.bindConsoleFind(root);
    this.z = z;
    const list = hasRows ? this.renderLedger(t, w, inset, onScreen, cx) : null;
    if (this.filePicker && (!list || !onScreen || this.preview || !this.filePicker.attached())) this.filePicker = null;
    if (this.search) return root.child(list ?? this.empty(t)).child(this.searchBar(t, w, inset))
      .when(Boolean(this.filePicker), r => r.child(fileChoices(this, t)))
      .when(Boolean(this.preview), r => r.child(this.previewLayer(t)));
    const blocked = this.held() && this.dialog;
    const terminalPrompt = this.p?.sdk && sdkTerminalPrompt(this, t, w);
    const tail = this.p?.sdk ? terminalPrompt ?? sdkApproval(this, t, w) : blocked
      ? (this.askPending ? null : this.dialogKind === "plan" ? planCard(this, t, w) : this.dialogKind === "permission" ? approval(this, t, w) : otherDialog(this, t, w))
      : null;
    // A chip's menu is its card over the chip (composer.js); the / and @ menus are drawers.
    const drawer = this.menu?.kind === "slash" ? slashMenu(this, t) : this.menu?.kind === "at" ? atMenu(this, t)
      : blocked && this.askPending && !this.menu ? askDrawer(this, t) : null;
    if (blocked && this.askPending && !this.menu) this.showDrawer("ask");
    if (this.drawerWant && this.drawerOn !== this.drawerWant) { const id = this.drawerWant; cx.timer.after(16, (cx) => { if (this.drawerWant === id) { this.drawerOn = id; cx.notify(); } }); }
    const q = this.queue();
    preparePanels(this, cx, hasRows && !this.pinned, q.length);
    const waiting = queued(this, t, w, q);
    const foot = v_flex().id("console-foot").w_full().items_center().px(inset).pt(5).pb(4).flex_none()
      .when(Boolean(tail), (v) => v.child(div().id(this.sdkData?.approval ? "sdk-dialog-" + this.sdkData.approval.id : "dialog-scroll").w(w).max_h(Math.max(96, H * 0.55))
        .overflow_y_scrollbar().child(tail)))
      .when(!!waiting, v => v.child(div().id("queue-scroll").w(w).max_h(Math.max(72, H * (tail ? 0.16 : 0.32)))
        .overflow_y_scrollbar().child(waiting)))
      .when(this.waitingForPrompt && !this.held() && !!this.queue().length, v => v.child(h_flex().w(w).pb(8).gap(6).items_center().text_size(TS.meta()).text_color(t.muted)
        .child(icon("clock", 12)).child(div().flex_1().min_w(0).child("Waiting for the terminal prompt"))
        .child(div().id("prompt-terminal").cursor_pointer().underline().on_click((_e, cx) => this.toTerminal(cx)).child("Show terminal"))))
      .when(Boolean(this.readError) && hasRows && !terminalPrompt, (v) => v.child(h_flex().w(w).pb(8).gap(6).items_center().text_size(TS.meta()).text_color(t.muted).child(icon("circle-alert", 12))
        .child(div().flex_1().min_w(0).truncate().child(`Can't read new messages: ${this.readError} · trying again`))))
      .when(Boolean(this.note), (v) => v.child(h_flex().w(w).pb(8).gap(6).items_center().text_size(TS.meta()).text_color(t.muted).child(icon("circle-alert", 12)).child(div().flex_1().min_w(0).child(this.note))
        .child(div().id("note-x").cursor_pointer().text_color(t.dim).on_click((_e, cx) => { this.note = null; cx.notify(); }).child(icon("x", 12)))))
      .child(this.composerKeys(v_flex().id("composer-keys").flex_none().w(w))
        .when(Boolean(drawer), (v) => v.child(drawer))
        .child(composer(this, t, w)));
    // Position the return action inside the transcript. Its bottom edge
    // follows the native editor, queue and any open question automatically.
    const log = hasRows ? v_flex().w_full().flex_1().min_h(0).relative().overflow_hidden()
      .child(list).when(!this.pinned, v => v.child(endButton(this, t, w))) : this.empty(t).min_h(0);
    return root.child(log)
      .child(foot)
      .when(Boolean(this.filePicker), r => r.child(fileChoices(this, t)))
      .when(Boolean(this.preview), (r) => r.child(this.previewLayer(t)));
  }

  // ------------------------------------------------------------------ the launcher (an overlay)

  /** The shown tab's agents the chat can show (the focused one first). */
  candidates() {
    const tab = activeTab();
    return agents().filter((a) => a.tab === tab && validAddress(a.address) && machineOf(a.address) === machineOf(tab) && (!machineOf(tab) || belongsToTab(a.address, tab)) && providerOf(a)).sort((x, y) => Number(y.focused) - Number(x.focused));
  }

  /** From the palette: one agent in the tab opens at once; more show a list to pick from. */
  launch(cx) {
    const list = this.candidates();
    if (list.length === 1) { this.openPane(list[0]); return; }
    cx.notify();
  }

  /** A palette row may outlive its tab, the agent or the terminal pane. */
  openPane(a) {
    const tab = activeTab();
    if (a.tab !== tab || !this.candidates().some(x => x.address === a.address)) {
      closeOverlay(props()?.overlay);
      return;
    }
    const here = panes().filter(x => x.tab === tab);
    const there = here.find(x => x.mod === "timeline-terminal-chat" && x.name === "Timeline · " + a.address);
    const term = here.find(x => x.terminal === a.address);
    if (there) run("pane.focus", { pane: there.pane });
    else run("pane.split", { direction: "right", ...(term ? { pane: term.pane } : {}), mod: "timeline-terminal-chat", props: machineOf(a.address) ? { terminal: a.address.split("/")[1], relative: true } : { terminal: a.address } });
    closeOverlay(props()?.overlay);
  }

  pickList() {
    const t = theme();
    const list = this.candidates();
    const row = (a) => h_flex().id(`pick-${a.address}`).h(30).px(8).gap(8).items_center().rounded(LOOK.radius.sm).text_size(TS.ui())
      .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.openPane(a))
      .child(programIcon(a.program, 14, t.muted) ?? div()).child(div().min_w(0).flex_1().truncate().child(agentTitle(a)))
      .child(div().size(6).flex_none().rounded(LOOK.radius.full).bg(t[a.status] ?? t.idle));
    return v_flex().size_full().p(4).gap(2).bg(t.popover).rounded(8).border_1().border_color(t.border)
      .child(div().px(8).pt(4).pb(2).text_size(TS.meta()).text_color(t.dim).child(list.length ? "Open Timeline" : "No Claude Code agent in this tab"))
      .children(list.map(row));
  }
}
