import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { icon } from "./model.js";
import { changeOption, selectSession, sessionLabel } from "./sdk-launch.js";

export function sdkPicker(view, t) {
  const sdk = view.sdk;
  const offline = sdk.runtime.fixture;
  const pane = v_flex().w_full().min_w(0).gap(8);
  const line = (text, color = t.dim) => div().text_size(12).text_color(color).child(text);
  if (sdk.failure) return pane.child(h_flex().gap(7).items_center()
    .child(icon("circle-alert", 14, t.blocked)).child(line(sdk.failure, t.blocked))
    .child(div().flex_1())
    .child(view.chip(t, "sdk-retry", false, "Retry", (_e, cx) => view.openSDK(cx))));
  if (!sdk.ready) return pane.child(line("Checking the local SDK and saved sessions…"));
  if (sdk.history) {
    const select = row => (_e, cx) => { selectSession(sdk, row); cx.notify(); };
    return pane
      .child(h_flex().gap(7).items_center().child(view.label(t, "SESSIONS", "This folder"))
        .child(div().flex_1()).child(view.chip(t, "sdk-close-list", false, "Back", (_e, cx) => { sdk.history = false; cx.notify(); })))
      .child(v_flex().id("sdk-history").max_h(156).gap(2).overflow_y_scrollbar()
        .children([null, ...sdk.sessions].map((row, i) => {
          const ready = !row || row.ready;
          return h_flex().id("sdk-row-" + i).h(31).px(9).flex_none().gap(8).rounded(6).items_center()
            .text_size(12.5).text_color(ready ? t.foreground : t.dim)
            .tooltip(row?.id ?? "Start without loading a session")
            .when(ready, r => r.cursor_pointer().hover(x => x.bg(t.hover)).on_click(select(row)))
            .child(icon(row ? "history" : "message-square-plus", 14, sdk.resume === row ? t.accent : t.muted))
            .child(row ? sessionLabel(row) : "New session")
            .child(div().flex_1())
            .when(!ready, r => r.child(line("Unconfirmed")))
            .when(sdk.resume === row, r => r.child(icon("circle-check", 14, t.accent)));
        })));
  }
  const option = (name, label, tip) => view.toggle(t, "sdk-" + name, sdk[name], label, tip,
    (_e, cx) => { changeOption(sdk, name); cx.notify(); });
  return pane
    .child(h_flex().items_center().gap(8).child(icon("bot", 15, t.accent))
      .child(line("Claude  ·  Haiku  ·  Low", t.foreground)).child(div().flex_1())
      .child(line(offline ? "Offline fixture" : "Live  ·  Uses your Claude account", offline ? t.muted : t.working)))
    .child(div().text_size(12).text_color(t.muted).truncate().tooltip(sdk.folder).child(sdk.folder))
    .child(view.opener(t, "sdk-sessions", "Choose a saved session for this folder", [
      icon("history", 14, t.muted),
      div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
        .child(sdk.resume ? sessionLabel(sdk.resume) : "New session"),
      line(sdk.sessions.length + " saved"),
    ], (_e, cx) => { sdk.history = true; cx.notify(); }))
    .child(h_flex().gap(16).flex_wrap()
      .child(sdk.resume ? line("Saved session", t.accent) : option("save", "Save locally",
        "Keep conversation text and pictures on this computer to resume later"))
      .child(option("develop", "Tools", "Review file operations and shell commands in Timeline"))
      .child(option("peers", "HC messages", "Terminal input from other agents can send prompts and use your plan")))
    .when(sdk.develop, p => p.child(h_flex().gap(16).flex_wrap()
      .child(option("trusted", "Project settings", "Trust the project settings and skills in this folder"))
      .when(sdk.trusted, r => r.child(option("mcp", "MCP servers", "Use only servers from sources you trust")))))
    .when(sdk.develop, p => p.child(line(sdk.trusted
      ? "Only open trusted projects. Settings and hooks can run code."
      : "Tools can edit files and run commands.", t.muted)))
    .when(sdk.peers, p => p.child(line("Other terminals can send prompts and consume usage.", t.working)));
}
