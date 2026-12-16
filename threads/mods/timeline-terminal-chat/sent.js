// Match a submission by transcript position and order. A provider can reject
// unrelated prompts or commands entered directly into the same terminal.

/** Rows a sent bubble can become: a message, a slash command or skill, a !command. */
const SENT = new Set(["user", "command", "bash"]);

/**
 * The cursor is the number of records already loaded when typing starts. Older pages inserted
 * above them don't advance it. Each new prompt takes one waiting bubble in order, including a
 * steer that first appears as a queued attachment. Transcript timestamps needn't be present.
 */
export function claimRows(rows, bubbles, claimed, prepended = 0, accepts) {
  const out = [];
  const left = bubbles.filter((b) => b.position != null && !b.retired);
  for (const row of rows ?? []) {
    if (!left.length) break;
    if (!SENT.has(row.kind) || claimed.has(row.key)) continue;
    const i = left.findIndex((b) => row.recordIndex - prepended >= b.position && (!accepts || accepts(b, row)));
    if (i < 0) continue;
    out.push({ row, bubble: left[i] });
    left.splice(i, 1);
  }
  return out;
}

/** An idle prompt alone can be a grey suggestion or a restored draft. Only a return from
 *  working, or a requested stop with a matching receipt, can be a take-back. */
export function takenBack({ prompt, working, candidate, lastResponse }) {
  return Boolean(candidate?.submitted && (candidate.sawWork || (candidate.stopRequested && candidate.recordIndex != null)) && !candidate.aside && !working &&
    String(prompt ?? "").trim() && lastResponse < (candidate.recordIndex ?? candidate.position));
}

/** A local command can run for minutes before a transcript entry exists. An idle terminal
 *  without a receipt is inconclusive. Keep its bubble until a receipt arrives or it's dismissed. */
export function deliveryState(bubble, { working, prompt }) {
  if (bubble.retired || bubble.position == null || prompt == null) return bubble.state;
  if (working) return !prompt.trim() && !bubble.steer ? "running" : bubble.state;
  return bubble.submitted ? "unconfirmed" : bubble.state;
}

/** What the box holds after a take-back: what was sent, above anything typed since. */
export function backInBox(sent, typed) {
  return String(typed ?? "").trim() ? `${sent}\n${typed}` : sent;
}

/** Preserve the whole draft, renumbering tokens when both messages have pictures. */
export function prependDraft(p, draft) {
  const before = p.images ?? [], after = draft.images ?? [];
  const typed = draft.text.replace(/\[Image (\d+)\]/g, (s, n) => +n <= after.length ? `[Image ${before.length + +n}]` : s);
  return { text: backInBox(p.text, typed), images: [...before, ...after] };
}

// Compare a receipt after a view reload without saving the submitted prompt or its attachments.
// Length plus two independent checksums are for matching only, never for authorizing a write.
export function messageStamp(text) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) + c | 0;
  }
  return [text.length, a, b].join(".");
}
