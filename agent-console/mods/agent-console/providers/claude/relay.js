// Terminal Chat owns the opt-in switch and the status line. Sharing its files
// keeps two views of one terminal from competing to change Claude's settings.
import { appHome, layoutOptions, readTextFile } from "herdr";
import { readSaved } from "./usage.js";

const folders = () => ["terminal-chat", "threads-chat"].map(name => `${appHome().replace(/\\/g, "/")}/data/${name}`);

// null means this layout has no switch. In that case follow the standalone
// preference, including when another pane turns it off.
export function usageOption() {
  const options = layoutOptions();
  return typeof options?.usage_limits === "boolean" ? options.usage_limits : null;
}

async function standaloneOn() {
  for (const dir of folders()) {
    const text = await readTextFile(`${dir}/options.json`).catch(() => null);
    if (text == null) continue;
    try { return JSON.parse(text)?.usage_limits === true; } catch { return false; }
  }
  return false;
}

export async function readUsage(session, option) {
  const on = option ?? await standaloneOn();
  if (!on || !/^[a-zA-Z0-9_-]+$/.test(session ?? "")) return { on, saved: null };
  // TRANSITION(0.2): the installed relay may still write in threads-chat.
  // Compare complete snapshots. A newer one can legitimately omit a limit.
  const rows = await Promise.all(folders().map(async dir => {
    const text = await readTextFile(`${dir}/usage/${session}.json`).catch(() => null);
    return readSaved(text, session);
  }));
  return { on, saved: rows.filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null };
}
