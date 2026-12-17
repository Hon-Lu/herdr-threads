// Run only via compare.py. The fixture returns fixed text without requesting any tools.
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { sandbox } from '../environment.mjs';

const {config, require, work, home} = sandbox();
const mode = process.argv[2];
const prompts = ['LAB_COST_ONE', 'LAB_COST_TWO'];
const sessionId = randomUUID();
const tools = process.argv.includes('--read-only') ? ['Read', 'Glob', 'Grep'] : undefined;
const args = ['--model', 'haiku', '--effort', 'low', '--permission-mode', 'default',
  '--strict-mcp-config', '--setting-sources', '', '--no-chrome'];
if (tools) args.push('--tools', tools.join(','));
const launch = {cwd:work, env:{...process.env, TERM:'xterm-256color', COLORTERM:'truecolor'}};
fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
  hasCompletedOnboarding:true, theme:'dark', hasSeenTasksHint:true,
  projects:{[work]:{hasTrustDialogAccepted:true}},
  customApiKeyResponses:{approved:['offline-lab-only'], rejected:[]}
}));

async function printMode() {
  for (const [index, text] of prompts.entries()) {
    const cli = ['-p', text, index ? '--resume' : '--session-id', sessionId, '--output-format', 'json', ...args];
    const {stdout} = await promisify(execFile)(config.claude, cli, {...launch, windowsHide:true, timeout:23000});
    const reply = JSON.parse(stdout);
    if (reply.session_id !== sessionId || reply.result !== 'ACK_' + text) throw Error('Invalid CLI reply');
  }
}

async function sdkMode() {
  const {query} = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
  let begin, release, finish;
  const ready = new Promise(resolve => { begin = resolve; });
  const closed = new Promise(resolve => { finish = resolve; });
  const firstResult = new Promise(resolve => { release = resolve; });
  async function* input() {
    await ready;
    for (const [index, text] of prompts.entries()) {
      if (index) await firstResult;
      yield {type:'user', uuid:randomUUID(), session_id:sessionId, parent_tool_use_id:null,
        message:{role:'user', content:text}};
    }
    // Keep the SDK session open while a final result and any background requests arrive.
    await closed;
  }
  const options = {
    pathToClaudeCodeExecutable:config.claude, ...launch, sessionId,
    model:'haiku', effort:'low', permissionMode:'default', settingSources:[],
    strictMcpConfig:true, tools, extraArgs:{'no-chrome':null},
    canUseTool:async() => ({behavior:'deny', message:'No tools in this test'})
  };
  if (mode === 'preset-no-ask') options.disallowedTools = ['AskUserQuestion'];
  if (mode === 'preset' || mode === 'preset-no-ask') options.systemPrompt = {type:'preset', preset:'claude_code'};
  const runner = query({prompt:input(), options});
  let count = 0;
  try {
    await runner.initializationResult();
    await delay(2000);
    begin();
    for await (const event of runner) {
      if (event.type !== 'result') continue;
      if (event.session_id !== sessionId || event.result !== 'ACK_' + prompts[count]) throw Error('Invalid SDK reply');
      if (++count === prompts.length) {
        await delay(2000);
        break;
      }
      release();
    }
  } finally {
    finish();
    runner.close();
  }
  if (count !== prompts.length) throw Error('Incomplete SDK session');
}

if (mode === 'interactive') {
  const cli = spawn(config.claude, args, {...launch, stdio:'inherit'});
  cli.on('exit', code => process.exit(code ?? 1));
} else {
  if (mode === 'print') await printMode();
  else if (mode === 'preset' || mode === 'default' || mode === 'preset-no-ask') await sdkMode();
  else throw Error('Unknown mode');
  console.log('COST_PASS');
}
