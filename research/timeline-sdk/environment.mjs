// Only for a synthetic project and loopback fixtures, never the user's account.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export function sandbox(saved = false) {
  const root = process.cwd();
  const session = process.env.HC_SESSION;
  const address = process.env.HC_TERMINAL_ID;
  if (!/^tslab[a-f0-9]{11}$/.test(session) || !path.basename(root).startsWith(session + '-') ||
      !/^t[a-z0-9]+$/.test(address)) throw Error('Run via sandbox.py only');
  const config = JSON.parse(fs.readFileSync('fixture.json','utf8'));
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) throw Error('fixture');
  const url = 'http://127.0.0.1:' + config.port;
  const home = path.resolve(saved ? 'profile-saved' : 'profile-' + address);
  fs.mkdirSync(home, { recursive:true });
  // Core on Windows can refresh USERPROFILE and login variables. Reset before loading any SDK.
  for (const k of Object.keys(process.env)) {
    if (!/^(HC_SESSION|HC_TERMINAL_ID|USERNAME|USERDOMAIN|COMPUTERNAME|systemroot|windir|comspec|os|systemdrive|pathext|path|programfiles.*|number_of_processors|processor_architecture|commonprogramfiles.*)$/i.test(k)) delete process.env[k];
  }
  Object.assign(process.env, {
    HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, TMP:home, TEMP:home,
    CLAUDE_CONFIG_DIR:home, CODEX_HOME:home, ANTHROPIC_BASE_URL:url,
    ANTHROPIC_API_KEY:'offline-lab-only', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1', DISABLE_TELEMETRY:'1', DISABLE_AUTOUPDATER:'1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS:'1', CLAUDE_CODE_ATTRIBUTION_HEADER:'0',
    HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1',
    NO_PROXY:'127.0.0.1,localhost', API_TIMEOUT_MS:'19000',
  });
  const require = createRequire(path.resolve(config.sdkRoot,'package.json'));
  const work = path.resolve('synthetic-project');
  fs.mkdirSync(work,{recursive:true});
  return {root, address, home, url, config, work, require};
}
