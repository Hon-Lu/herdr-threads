// This controller consumes a bounded SDK projection. All command results are pulled from
// that same worker, including when a view is hidden between writing and acknowledgement.
import { sdkFileContext } from "./sdk-refs.js";
import { cliPrompt } from "./sdk-controls.js";
import { postRemoteSDK, readRemoteSDK } from "./providers/sdk-remote.js";
import { exec, readTextFile, writeTextFile } from "herdr";
import { mkdir, readFile, writeFile, unlink } from "fs/promises";
import { positioned, stagePictures } from "./providers/sdk-images.js";
import { command, earlierSDK, localCommand, postSDK, projection, queueCommand, readSDK, rememberUpload } from "./providers/sdk.js";

const inflight = new Map();

export async function stepSDK(view, cx, dir, address, pid, current, binding = null) {
  const old = view.sdkData;
  let data;
  const machine = view.machine;
  // A tab can keep its terminal address while the SDK process restarts.
  // Unbind before any read so a stale error cannot expose the previous draft.
  if (old && (old.pid !== pid || (old.harness === "cli" ? old.session : null) !== (binding?.session ?? null) ||
      (old.remoteMachine ?? null) !== (machine ?? null) ||
      (machine ? machine + "/" + old.address : old.address) !== address)) {
    if (current()) view.bindSource(address, null, "Checking the SDK worker…", cx);
    return;
  }
  try {
    data = machine ? await readRemoteSDK({read: readTextFile}, dir, machine, address, pid, old)
      : await readSDK(readTextFile, dir, address, pid, old);
    if ((data.harness === "cli" ? data.session : null) !== (binding?.session ?? null)) throw Error("Different CLI worker");
  }
  catch {
    if (!current()) return;
    if (!old) view.bindSource(address, null, binding && !machine
      ? "Waiting for the Claude Code connection. You can continue in the terminal."
      : machine
      ? "Remote SDK unavailable. Check the connection and the local sdk-remotes.json entry for " + machine + "."
      : "Waiting for a verified local SDK worker…", cx);
    else { view.readError = binding ? "Claude Code connection unavailable" : "SDK worker unavailable"; cx.notify(); }
    return;
  }
  if (!current()) return;
  // Load history before binding. bindSource resets the view generation on a
  // new tab, so the old current() predicate cannot be used after that call.
  let past;
  if (data !== old && data.pages?.length && !machine) {
    past = await earlierSDK(readTextFile, dir, data, old?.session === data.session ? view.sdkPast : undefined);
    if (!current() || view.sdkData !== old) return;
  }
  if (old?.session !== data.session) {
    const platform = machine && data.remoteV2 ? (/^[a-z]:/i.test(JSON.parse(data.remoteRoute).home) ? "windows" : "linux") : null;
    view.bindSource(address, { id: data.session, pid, sdk: true, platform }, null, cx);
    view.localFiles = null;
  }
  const refreshed = view.readError || view.sourceIssue;
  view.readError = view.sourceIssue = null;
  const pending = inflight.get(view.sessionKey);
  view.sending = Boolean(pending);
  // Draft previews, remote downloads and tool clocks can change while
  // the mailbox revision stays fixed, especially after the final reply.
  if (old === data && !pending && !refreshed) {
    if (view.redraw || data.state === "working" || data.state === "blocked") {
      view.redraw = false;
      cx.notify();
    }
    return;
  }
  view.sdkData = data;
  view.status = data.state;
  if (data !== old) {
    view.sdkPast = past?.loaded;
    view.tl = projection(data, past);
    if (data.cwd && data.develop && !machine) view.localFiles = sdkFileContext(data, view.tl.rows);
    view.rows = view.tl.rows;
  }
  let restored = false;
  if (pending && (data.sequence >= pending.sequence || Date.now() - pending.at > 16000)) {
    inflight.delete(view.sessionKey);
    view.sending = false;
    // Older workers publish only the latest receipt, at the snapshot's sequence.
    const history = Array.isArray(data.receipts) ? data.receipts : [{ sequence: data.sequence, ...data.receipt }];
    const receipt = history.find(r => r?.id === pending.id && r.sequence === pending.sequence);
    const accepted = receipt?.accepted === true;
    if (pending.checking && view.note === "Checking remote delivery…") view.note = null;
    if (!accepted) {
      view.note = receipt ? "Not accepted. Check the current turn."
        : "No matching receipt. Check the conversation before resending.";
      if (pending.text) { view.restore(pending, cx); restored = true; }
    } else if (pending.restore) {
      view.restore(pending.restore, cx);
    }
    const target = pending.type === "send" ? (accepted && receipt.uuid) : pending.stop;
    const steered = pending.type === "steer" && accepted && receipt.uuid === data.turns.at(-1)?.uuid;
    if (pending.stop && (data.state === "working" || data.state === "blocked") && (steered || data.turns.at(-1)?.uuid === target)) {
      dispatchSDK(view, cx, dir, { stop: true });
    }
  }
  if (data.controlError && old?.controlError !== data.controlError) view.note = data.controlError;
  if (binding) {
    if (data.notice !== old?.notice || data.turns.at(-1)?.uuid !== old?.turns.at(-1)?.uuid) view.sdkDismissed = null;
    // A rejected steer can sit immediately before its still-running parent.
    const failed = data.turns.findLast(r => r.status === "rejected" && !r.restored);
    // The Node receipt only acknowledges staging. Claude can still refuse
    // this exact command later (for example after the user pressed Esc).
    if (failed && failed.uuid !== view.lastSDKRejection &&
        (old ? !old.turns.some(r => r.uuid === failed.uuid && r.status === "rejected") : data.notice || failed === data.turns.at(-1))) {
      view.lastSDKRejection = failed.uuid;
      if (!restored && old && !view.text() && !view.excerpt && !view.images.length && !view.search) {
        view.restore({ text: failed.text, images: [] }, cx);
        restored = true;
      }
      view.sdkPrompt = {
        message: restored ? "Not sent. Your draft was restored." : "Claude Code did not accept this message.",
        ...(restored ? {} : { restore: failed.text }),
      };
    }
  }
  if (data.locked && !binding) view.note = data.turns.at(-1)?.status === "error"
    ? "Request failed. Start a new session to avoid replaying that message."
    : "Unconfirmed SDK state. Open a new session to continue.";
  cx.notify();
}

export function dispatchSDK(view, cx, dir, { stop, text, approval, allow, answers, action, item, steer, change }) {
  const data = view.sdkData, key = view.sessionKey;
  if (!data || !view.sourceReady() || (data.locked && action !== "remove" && action !== "restore")) return;
  const pending = inflight.get(key);
  if (pending) {
    if (stop && pending.type !== "stop") {
      pending.stop = pending.type === "send" ? true : data.turns.at(-1)?.uuid;
      if (!pending.writing && pending.type === "send") {
        inflight.delete(key);
        view.sending = false;
        view.restore(pending, cx);
        view.note = "Cancelled before sending.";
        cx.notify();
      }
    }
    return;
  }
  if (approval && (data.approval !== approval || data.state !== "blocked")) return;
  const draft = !stop && !action && !approval && !change;
  if (draft && !text?.trim()) return;
  if (data.harness === "cli") {
    if (draft && data.nativeWait && data.state !== "working") return;
    const message = draft ? cliPrompt(view, text) : null;
    if (message) { view.sdkPrompt = { ...view.sdkPrompt, message }; cx.notify(); return; }
    if (data.nativeWait && (stop || steer || action === "resume")) return;
  }
  if (draft && text.length > 8192) {
    view.note = "Shorten this message to 8,192 characters.";
    cx.notify(); return;
  }
  if (draft && view.images.length && (!data.pictures || !positioned(text, view.images.length))) {
    view.note = "Use up to four pictures. Remove any extra [Image n] labels.";
    cx.notify(); return;
  }
  const immediate = draft && data.state === "working" && steer;
  if (immediate && (!data.controls?.steer || view.images.length || data.steering)) {
    view.note = "Only one text steer at a time. Press Enter to queue.";
    cx.notify(); return;
  }
  const req = change ? localCommand(data, "configure", change)
    : immediate ? localCommand(data, "steer", text)
    : action
    ? queueCommand(data, action === "restore" ? "remove" : action, item?.uuid)
    : draft && data.state === "working"
      ? queueCommand(data, "queue", data.turns.at(-1)?.uuid, text)
      : command(data, !!stop, text, approval, allow);
  if (!req) {
    if (approval) view.note = "This request is no longer active.";
    else if (data.queuePaused) view.note = "Resume or clear your paused queue first.";
    else if (action) view.note = "This item is no longer queued.";
    else if (!stop) view.note = data.approval ? "Review this tool request first. Your draft stays here."
      : "Wait for this turn to end or stop it. Your draft stays here.";
    cx.notify(); return;
  }
  view.note = null;
  if (!view.sdkPrompt?.restore) view.sdkPrompt = null;
  const current = view.currentTarget(), machine = view.machine, address = view.addr;
  if ((machine ?? null) !== (data.remoteMachine ?? null)) return;
  if (action === "restore") {
    const queued = data.queue.find(m => m.uuid === item.uuid);
    if (!queued || queued.role === "peer") return;
    if (machine && queued.images?.length) {
      view.note = "Keep or remove this queued picture. To send it again, attach the original file.";
      cx.notify(); return;
    }
    req.restore = { text: queued.text, images: queued.images };
  }
  if (answers && approval?.name === "AskUserQuestion") req.answers = answers;
  if (draft && view.images.length) req.images = [...view.images];
  inflight.set(key, req);
  view.sending = true;
  if (draft) {
    view.excerpt = null;
    view.setText("", cx, []);
    view.pinned = true;
    view.seek = "end";
  }
  cx.notify();
  cx.spawn(async task => {
    let discard;
    const ready = () => inflight.get(key) === req && current();
    try {
      const write = (file, raw, expected) => {
        req.writing = true;
        return writeTextFile(file, raw, expected);
      };
      const { restore, images, ...wire } = req;
      const media = [];
      if (images) {
        if (machine && !data.remoteV2) throw Error("Remote pictures are disabled");
        if (machine) await mkdir(dir + "/sdk", { recursive: true });
        const read = async path => {
          const bytes = await readFile(path);
          media.push(bytes);
          return bytes;
        };
        discard = await stagePictures({ readFile: machine ? read : readFile, writeFile, unlink }, dir, wire, images, ready);
      }
      if (machine) {
        try {
          await postRemoteSDK({read:readTextFile,write:writeTextFile,unlink,exec}, dir, machine, address,
            data, wire, ready, () => {
              if (media.length && ready()) rememberUpload(view.sdkUploads ??= new Map(), data, wire, media);
              req.writing = true;
            });
        } finally {
          // The relay has made its own copy, even if its reply was lost.
          if (discard) await discard();
        }
        return;
      }
      await postSDK({ read: readTextFile, write }, dir, data, wire, ready);
    } catch (error) {
      if (!machine && !req.writing && discard) await discard();
      if (inflight.get(key) !== req) return;
      if (machine && req.writing && !error?.beforeCore) {
        // A lost transport acknowledgement says nothing about worker acceptance.
        // Keep polling this session for the original receipt, without retrying.
        if (current()) { view.note = "Checking remote delivery…"; task.notify(); }
        req.checking = true;
        return;
      }
      // Retain the input while its view is hidden. Reopening must never resubmit it.
      if (!current()) { req.at = 0; return; }
      inflight.delete(key);
      view.sending = false;
      view.note = machine && error?.beforeCore
        ? "Not sent. Check the local SDK relay and machine settings."
        : req.images && !discard && !req.writing
        ? /granted read root/.test(String(error)) ? "Herdr cannot read that folder. Paste the picture or select one in your home folder."
          : "Picture unavailable or too large. Attach PNG or JPEG files up to 4 MiB total."
        : "Could not confirm delivery. Check the conversation before resending.";
      if (req.text) view.restore(req, task);
      task.notify();
    }
  });
}
