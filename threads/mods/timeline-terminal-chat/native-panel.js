// Claude renders its own permission, question and settings controls in the
// original PTY. Mount that same terminal as an ephemeral Herdr window over
// Timeline. Nothing here inspects pixels, sends keys or selects another tab.
export const panelEvent = "timeline-terminal-chat.panelEvent";
const titles = {
  model: "Model & effort", effort: "Effort", permissions: "Permissions",
  tasks: "Background tasks", mcp: "MCP servers", skills: "Skills",
  status: "Status", usage: "Usage", config: "Settings", help: "Help",
};
export function panelTitle(d, requested) {
  const kind = d.nativePanel ?? requested;
  if (Object.hasOwn(titles, kind)) return titles[kind];
  if (d.starting) return "Connect to Claude";
  if (!d.nativeWait) return "Claude Code";
  if (d.nativeWait.startsWith("Review permissions")) return "Review permission";
  if (d.nativeWait.startsWith("Answer Claude")) return "Choose a response";
  return "Claude Code";
}

export function panelSpec(owner, d, requested, large) {
  const { address, tab, session, pid } = owner;
  return {
    kind: "window", width: large ? 0.93 : 0.69, height: large ? 0.89 : 0.63,
    layout: { type: "column", children: [
      { type: "block", size: { px: 38 }, content: { mod: "timeline-terminal-chat",
        props: { panel: { address, tab, session, pid, title: panelTitle(d, requested), large } } } },
      { type: "block", content: { terminal: address } },
    ] },
  };
}

// A dismissal hides only this request. A second native prompt, including
// another request for the same tool, gets its own chance to open.
export function waitKey(d) {
  if (!d || d.harness !== "cli" || (d.locked && !d.starting)) return null;
  if (d.nativePanel) return JSON.stringify([d.session, "panel", d.nativePanel, d.sequence]);
  if (!d.nativeWait) return null;
  return JSON.stringify([d.session, d.nativeWaitId ?? d.turns.at(-1)?.uuid, d.nativeWait]);
}
export function panelOwner(view, tab) {
  const d = view.sdkData;
  if (!tab || !d || d.harness !== "cli" || (d.locked && !d.starting) || !view.sourceReady() ||
      (d.remoteMachine ? d.remoteMachine + "/" : "") + d.address !== view.addr ||
      d.session !== view.sess?.id || d.pid !== view.sess?.pid) return null;
  return { address: view.addr, session: d.session, tab, pid: d.pid };
}
export function isOwner(panel, owner) {
  return !!owner && owner.session === panel.session && owner.pid === panel.pid &&
    owner.tab === panel.tab && owner.address === panel.address;
}
