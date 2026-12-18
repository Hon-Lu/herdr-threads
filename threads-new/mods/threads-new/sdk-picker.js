import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { icon } from "./model.js";
import { selectSession, sessionLabel } from "./sdk-launch.js";

export function sdkPicker(view, t) {
  const sdk = view.sdk;
  const offline = sdk.runtime.fixture;
  const pane = v_flex().w_full().min_w(0).gap(8);
  const line = (text, color = t.dim) => div().text_size(12).text_color(color).child(text);
  if (sdk.failure) return pane.child(h_flex().gap(7).items_center()
    .child(icon("circle-alert", 14, t.blocked)).child(line(sdk.failure, t.blocked))
    .child(div().flex_1())
    .child(view.chip(t, "sdk-retry", false, "Retry", (_e, cx) => view.openSDK(cx))));
  if (!sdk.ready) return pane.child(line(sdk.machine ? "Checking Timeline on " + sdk.machine + "…" : "Checking Timeline and saved sessions…"));
  if (sdk.history) {
    const select = row => (_e, cx) => { selectSession(sdk, row); cx.notify(); };
    // Bound the number of native controls even for a long-lived project.
    const size = 32, total = Math.max(1, Math.ceil(sdk.sessions.length / size));
    const page = Math.min(sdk.page ?? 0, total - 1);
    const move = delta => (_e, cx) => { sdk.page = page + delta; cx.notify(); };
    return pane
      .child(h_flex().gap(7).items_center().child(view.label(t, "RESUME", "This folder"))
        .child(div().flex_1())
        .when(page > 0, r => r.child(view.chip(t, "sdk-newer", false, "Newer", move(-1))))
        .when(total > 1, r => r.child(line((page + 1) + " / " + total)))
        .when(page + 1 < total, r => r.child(view.chip(t, "sdk-older", false, "Older", move(1))))
        .child(view.chip(t, "sdk-close-list", false, "Back", (_e, cx) => { sdk.history = false; cx.notify(); })))
      .child(v_flex().id("sdk-history-" + page).max_h(168).gap(2).overflow_y_scrollbar()
        .children([null, ...sdk.sessions.slice(page * size, (page + 1) * size)].map(row => {
          const title = row ? row.title || "Claude session" : "New session";
          return h_flex().id("sdk-row-" + (row?.id ?? "new")).h(31).px(9).flex_none().gap(8).rounded(6).items_center()
            .text_size(12.5).text_color(t.foreground)
            .tooltip(row ? title + "  ·  " + row.id : "Start without loading a session")
            .cursor_pointer().hover(x => x.bg(t.hover)).on_click(select(row))
            .child(icon(row ? "history" : "message-square-plus", 14, sdk.resume === row ? t.accent : t.muted))
            .child(div().min_w(0).flex_1().truncate().child(title))
            .when(!!row, r => r.child(line(sessionLabel(row), t.muted)))
            .when(sdk.resume === row, r => r.child(icon("circle-check", 14, t.accent)));
        })))
      .child(line(sdk.sessions.length ? "Close the original Claude session before resuming it here."
        : "No Claude sessions found in this folder.", t.muted));
  }
  return pane
    .child(h_flex().items_center().gap(8).child(icon("bot", 15, t.accent))
      .child(line("Claude  ·  Haiku  ·  Low", t.foreground)).child(div().flex_1())
      .child(line(offline ? "Offline fixture" : "Live  ·  Uses your Claude account", offline ? t.muted : t.working)))
    .child(div().text_size(12).text_color(t.muted).truncate().tooltip(sdk.folder).child(sdk.folder))
    .child(view.opener(t, "sdk-sessions", "Resume a Claude Code or Timeline session in this folder", [
      icon("history", 14, t.muted),
      div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
        .child(sdk.resume ? sdk.resume.title || sessionLabel(sdk.resume) : "New session"),
      line(sdk.resume ? sessionLabel(sdk.resume) : "Resume · " + sdk.sessions.length, t.accent),
    ], (_e, cx) => { sdk.history = true; cx.notify(); }))
    .child(h_flex().gap(7).items_center()
      .child(icon("terminal", 14, t.accent))
      .child(line("Claude Code  ·  Desktop + Herdr Mobile", t.foreground))
      .child(div().flex_1()).child(line(sdk.machine ? "SSH  ·  " + sdk.machine : "Local", t.muted)))
    .child(line("Only open trusted projects. Claude uses this folder’s settings, hooks and tools."));
}
