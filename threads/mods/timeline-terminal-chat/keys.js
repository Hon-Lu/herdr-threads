// Timeline: which keys the composer takes for itself right now. The textarea binds
// them as its own actions before any key handler hears them, so ours are bound under key-context
// flags (`TimelineTerminalChatUp > Input`…) that render sets only while we want the key. A key we don't
// want is then never ours: the textarea moves its cursor as usual. Handing a bound action back
// (cx.propagate) doesn't reach the textarea in Herdr: it ends at Herdr's command fallback,
// "timeline-terminal-chat-up failed: unknown command".

export const KEYS = ["up", "down", "left", "right", "tab", "escape", "shift-tab", "ctrl-f", "enter", "ctrl-enter",
  "alt-left", "alt-right", ...Array.from({ length: 9 }, (_, i) => "alt-" + (i + 1))];
export const flagOf = (key) => `TimelineTerminalChat${key.split("-").map((p) => p[0].toUpperCase() + p.slice(1)).join("")}`;

/** Bind history only on the first/last logical line of an unselected draft. Native
 *  textarea offsets are UTF-16, including the underlying text of chips. */
export function wantedKeys(s) {
  const out = new Set();
  if (s.composing) return out;
  const menu = s.menu ?? null;
  const items = menu?.items?.length ?? 0;
  if (menu && items && !menu.slider) { out.add("up"); out.add("down"); }
  if (menu?.slider) { out.add("left"); out.add("right"); }   // the effort slider's steps
  if (!menu && !s.slash && s.history > 0 && !s.preview && !s.usageOpen) {
    const text = s.text ?? "";
    const { start, end } = s.range ?? {};
    if (start === end && Number.isInteger(start) && start >= 0 && start <= text.length) {
      if (!text.slice(0, start).includes("\n")) out.add("up");
      if (s.histAt >= 0 && !text.slice(end).includes("\n")) out.add("down");
    }
  }
  if (menu) out.add("tab");
  if (!s.slash) out.add("shift-tab");          // the next permission mode, as in the terminal
  if (s.preview || s.usageOpen || menu || s.sending || s.working || s.pending || s.asking) out.add("escape");
  return out;
}

/** The composer's key_context: "TimelineTerminalChat" and a flag for each wanted key. */
export const keyContext = (wanted) => ["TimelineTerminalChat", ...KEYS.filter((k) => wanted.has(k)).map(flagOf)].join(" ");

/** What cx.bind_keys gets, once. */
export const bindings = () => [
  ...KEYS.map((key) => ({ keystroke: key, action: `timeline-terminal-chat-${key}`, context: `${flagOf(key)} > Input` })),
  // Text views and the transcript gutter are siblings of the composer.
  // Keep this binding local to the active Console, including its descendants.
  { keystroke: "ctrl-f", action: "timeline-terminal-chat-ctrl-f", context: "TimelineTerminalChatView" },
];
