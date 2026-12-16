// Resolve only the active model on the same computer that owns the session.
// Keep a missing setting distinct from a failed read of a higher priority file.
import { readTextFile, home } from "herdr";
import { modelKey } from "./usage.js";
import { remoteCompact } from "./remote.js";

const scopes = ["Project local", "Project", "User", "Model default"];
const valid = v => Number.isFinite(v) && v >= 100000;

export async function compactWindow(model, session, machine = null) {
  if ((session.machine ?? null) !== machine || !session.cwd) return null;
  const key = modelKey(model);
  if (machine != null) {
    const row = await remoteCompact(machine, key, session.cwd);
    if (!Array.isArray(row) || !Number.isInteger(row[0]) || !scopes[row[0]] ||
        !(valid(row[1]) || row[1] === null)) return null;
    return { source: scopes[row[0]], tokens: row[1] };
  }
  const base = session.cwd.replace(/\\/g, "/").replace(/\/+$/, "") + "/.claude";
  const files = [base + "/settings.local.json", base + "/settings.json", (session.root || home() + "/.claude") + "/settings.json"];
  for (const [scope, path] of files.entries()) {
    const text = await readTextFile(path);
    if (text == null) continue;
    const file = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!file || typeof file !== "object" || Array.isArray(file)) return null;
    const models = file.modelSettings ?? {};
    const own = models[key] ?? Object.entries(models).find(([k]) => modelKey(k) === key)?.[1];
    for (const value of [own?.autoCompactWindow, file.autoCompactWindow]) {
      if (value === "auto" || valid(value)) return { source: scopes[scope], tokens: value === "auto" ? null : value };
    }
  }
  return { source: scopes[3], tokens: null };
}
