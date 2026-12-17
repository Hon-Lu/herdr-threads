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
  const option = (name, label, tip) => view.toggle(t, "sdk-" + name, sdk[name], label, tip,
    (_e, cx) => { changeOption(sdk, name); cx.notify(); });
  return pane
    .child(h_flex().items_center().gap(8).child(icon("bot", 15, t.accent))
      .child(line("Claude  ·  Haiku  ·  Low", t.foreground)).child(div().flex_1())
      .child(line(offline ? "Offline fixture" : "Live  ·  Uses your Claude account", offline ? t.muted : t.working)))
    .when(sdk.runtime.cli, p => p.child(h_flex().items_center().gap(6)
      .child(view.chip(t, "sdk-native", !!sdk.cli, "Claude Code", (_e, cx) => {
        if (!sdk.cli) changeOption(sdk, "cli");
        cx.notify();
      }).tooltip("Use the official CLI in Herdr on desktop and mobile"))
      .child(view.chip(t, "sdk-managed", !sdk.cli, "SDK", (_e, cx) => {
        if (sdk.cli) changeOption(sdk, "cli");
        cx.notify();
      }).tooltip("Review tools and attachments directly in Timeline"))
      .child(div().flex_1())
      .child(line(sdk.machine ? "SSH  ·  " + sdk.machine : "Local", t.muted))))
    .child(div().text_size(12).text_color(t.muted).truncate().tooltip(sdk.folder).child(sdk.folder))
    .child(view.opener(t, "sdk-sessions", "Resume a Claude Code or Timeline session in this folder", [
      icon("history", 14, t.muted),
      div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
        .child(sdk.resume ? sdk.resume.title || sessionLabel(sdk.resume) : "New session"),
      line(sdk.resume ? sessionLabel(sdk.resume) : "Resume · " + sdk.sessions.length, t.accent),
    ], (_e, cx) => { sdk.history = true; cx.notify(); }))
    .when(sdk.cli, p => p
      .child(line("Share the native Claude terminal with Herdr Mobile.", t.foreground))
      .child(line("Claude manages history, project settings, tools and approvals. Only use trusted projects.")))
    .when(!sdk.cli, p => p.child(h_flex().gap(16).flex_wrap()
      .child(sdk.resume ? line("Resume in Timeline", t.accent) : option("save", sdk.machine ? "Save on host" : "Save locally",
        "Keep conversation history on the computer running Claude"))
      .child(option("develop", "Tools", "Review file operations and shell commands in Timeline"))
      .child(option("peers", "HC messages", "Terminal input from other agents can send prompts and use your plan"))))
    .when(sdk.develop, p => p.child(h_flex().gap(16).flex_wrap()
      .child(option("trusted", "Project settings", "Trust the project settings and skills in this folder"))
      .when(sdk.trusted, r => r.child(option("mcp", "MCP servers", "Use only servers from sources you trust")))))
    .when(sdk.develop, p => p.child(line(sdk.trusted
      ? "Only open trusted projects. Settings and hooks can run code."
      : "Tools can edit files and run commands.", t.muted)))
    .when(sdk.peers, p => p.child(line("Other terminals can send prompts and consume usage.", t.working)));
}
