// Herdr started from the Dock or Finder has only the system PATH, without nvm, mise or Homebrew,
// so "node" alone is not found there. A login shell finds the node the person's terminal uses.
import { exec, window } from "herdr";

async function works(cmd) {
  const r = await exec(cmd, ["--version"], { timeout: 8000 }).catch(() => null);
  return r?.code === 0 && /^v\d+\.\d+\.\d+\b/m.test(r.stdout);
}

// Only keep a verified executable. A pending exec can outlive the build that started it and never resolve.
let found = null;
export async function nodeBin() {
  if (found) return found;
  if (await works("node")) return (found = "node");
  if (window()?.platform !== "macos") return null;
  for (const sh of ["/bin/zsh", "/bin/bash"]) {
    const r = await exec(sh, ["-lic", "command -v node"], { timeout: 8000 }).catch(() => null);
    if (r?.code !== 0) continue;
    // Ignore login banners. The command's last line must be an absolute path, not an alias.
    const path = r.stdout.trim().split(/\r?\n/).at(-1);
    if (/^\/[^\x00-\x1f\x7f]+\/node$/.test(path) && await works(path)) return (found = path);
  }
  return null;
}
