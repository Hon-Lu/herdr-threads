// Launch an unmodified CLI only with a fresh local configuration and an offline model endpoint.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './environment.mjs';

import { fileURLToPath } from 'node:url';
const {config,url,work,home,root} = sandbox();
const params = [fileURLToPath(new URL('./reporter.mjs',import.meta.url)),config.hc,root,config.peer,process.argv[2]];
const codex = process.argv[2] === 'codex';
if (codex) {
  process.env.TMP = process.env.TEMP = path.join(root,'TEMP');
  const data = [
    'model_provider = "fixture"',
    'model = "gpt-5.4-mini"',
    'approval_policy = "on-request"',
    'sandbox_mode = "read-only"',
    'check_for_update_on_startup = false',
    '[model_providers.fixture]',
    'name = "fixture"',
    'base_url = "' + url + '/v1"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
    '[mcp_servers.lab]',
    'command = '+JSON.stringify(process.execPath),
    'args = '+JSON.stringify(params),
    'env_vars = ["HC_SESSION","HC_TERMINAL_ID","USERNAME","USERDOMAIN","COMPUTERNAME"]',
    '[analytics]',
    'enabled = false',
    '[projects.'+JSON.stringify(work)+']',
    'trust_level = "trusted"',
    '[notice]',
    'hide_rate_limit_model_nudge = true',
  ].join('\n');
  fs.writeFileSync(path.join(home,'config.toml'),data);
} else {
  fs.writeFileSync(path.join(home,'.claude.json'),JSON.stringify({
    hasCompletedOnboarding:true,theme:'dark',hasSeenTasksHint:true,
    projects:{[work]:{hasTrustDialogAccepted:true}},
    customApiKeyResponses:{approved:['offline-lab-only'],rejected:[]}
  }));
}
const args = codex ? ['--no-alt-screen'] :
  ['--model','haiku','--effort','low','--permission-mode','default','--allowedTools','mcp__lab__send_report','--tools','','--setting-sources','','--strict-mcp-config','--no-chrome',
    '--mcp-config',JSON.stringify({mcpServers:{lab:{command:process.execPath,args:params,env:Object.fromEntries(['HC_SESSION','HC_TERMINAL_ID','USERNAME','USERDOMAIN','COMPUTERNAME'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))}}})];
const child = spawn(codex?config.codex:config.claude,args,{cwd:work,stdio:'inherit',env:{...process.env,TERM:'xterm-256color',COLORTERM:'truecolor'}});
child.on('exit',code=>process.exit(code??1));
