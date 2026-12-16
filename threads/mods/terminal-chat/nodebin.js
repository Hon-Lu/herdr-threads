// Herdr started from the Dock or Finder has only the system PATH, without nvm, mise or Homebrew,
// so "node" alone is not found there. A login shell finds the node the person's terminal uses.
import { exec } from "herdr";

let found = null;
/** The node to run: "node" when it is on PATH, else the path a login shell gives, else "node". Found once. */
export function nodeBin() {
  return (found ??= (async () => {
    if ((await exec("node", ["--version"], { timeout: 8000 }).catch(() => null))?.code === 0) return "node";
    for (const sh of ["/bin/zsh", "/bin/bash"]) {
      const r = await exec(sh, ["-lic", "command -v node"], { timeout: 8000 }).catch(() => null);
      const path = String(r?.stdout ?? "").split("\n").map((l) => l.trim()).reverse().find((l) => l.startsWith("/") && l.endsWith("/node"));
      if (path) return path;
    }
    return "node";
  })());
}
