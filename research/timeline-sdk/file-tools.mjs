import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { inspectShell } from './shell-scope.mjs';
import { inspectTool } from './scope.mjs';
import { printable } from './terminal.mjs';
import { inspectDevelopment, validAnswers, searchExclusions, planBlocked } from './development-scope.mjs';
import { developmentNames, developmentTool } from '../../threads/mods/timeline-terminal-chat/providers/sdk-tools.js';

const fileNames = ['Read','Write','Edit'];
const deny = message => ({behavior:'deny',message});
const limited = text => printable(String(text ?? '').replaceAll('\t','    ')).slice(0,2000);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id);

const sensitive = /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)|gh[pousr]_)|(?:password|(?:access|refresh)[_-]?token|api[_-]?key|authorization)["']?\s*[:=]\s*\S/i;

// The SDK result may contain the entire original file. Keep only confirmed
// changed lines, never surrounding file contents or an entire tool payload.
function confirmedDiff(cwd,tool,receipt) {
  if (!['Write','Edit'].includes(tool.name) || !receipt || receipt.staged ||
      typeof receipt.filePath !== 'string' || typeof tool.input.file_path !== 'string' ||
      path.resolve(cwd,receipt.filePath) !== path.resolve(cwd,tool.input.file_path)) return;
  let hunks = receipt.structuredPatch;
  if (!Array.isArray(hunks) || !hunks.length) {
    if (tool.name !== 'Write' || receipt.type !== 'create' || !receipt.content ||
        receipt.content !== tool.input.content) return;
    const created = receipt.content.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
    hunks = [{lines:created.map(s=>'+'+s)}];
  }
  const diff = {lines:[],total:0,add:0,del:0,shortened:0};
  let left = 8192;
  for (const hunk of hunks) {
    if (!Array.isArray(hunk?.lines)) return;
    for (const line of hunk.lines) {
      if (typeof line !== 'string') return;
      if (line[0] !== '-' && line[0] !== '+') continue;
      if (sensitive.test(line)) return;
      diff[line[0] === '+' ? 'add' : 'del']++;
      diff.total++;
      if (left <= 0 || diff.lines.length >= 240) continue;
      const kept = printable(line).replaceAll('\t','    ').replace(/\r$/,'');
      if (kept.length > 800) diff.shortened++;
      const value = kept.length > 800 ? kept.slice(0,800).replace(/[\uD800-\uDBFF]$/,'')+'…' : kept;
      left -= Buffer.byteLength(JSON.stringify(value))+1;
      if (left >= 0) diff.lines.push(value);
    }
  }
  return diff.lines.length ? diff : undefined;
}

// Permission replies come from the App channel. Terminal bytes, model text
// and the input on a decision command can never replace the SDK's original arguments.
export function fileTools({cwd, data, active, state, publish, log, ttl=120000}) {
  // The tool owner runs on the project host, never in the viewing App.
  // V2 decrypts and verifies scoped decisions on this worker before decide().
  const owner = () => data.machine == null && data.remoteMachine == null && !data.remote &&
    data.harness == null && (!data.remoteText || data.remoteV2 === true);
  const develop = owner() && data.develop === true;
  const names = develop ? developmentNames.filter(n=>n !== 'Skill' || data.projectSettings === true) : owner() && data.files === true ? [...fileNames] : [];
  if (!develop && owner() && data.shell === true) names.push('Bash');
  const supported = name => names.includes(name) ||
    (develop && data.mcpEnabled === true && developmentTool(name) && name.startsWith('mcp__'));
  const hooks = new WeakMap();
  const queue = [];
  // IDs may repeat in later messages. Only the exact tool in the active turn
  // is single-use, and old approvals need not outlive their tool record.
  const issued = new WeakSet();
  const available = turn => owner() && turn && turn === active() && !turn.stop && !data.locked &&
    turn.status === 'running' && turn.role === 'user';
  const find = id => active()?.tools?.find(item => item.id === id);

  function record(name,id) {
    const turn = active();
    if (!turn || !validId(id) || !supported(name)) return null;
    const tools = turn.tools ??= [];
    const old = find(id);
    if (old) return old.name === name ? old : null;
    if (tools.length >= (develop ? 32 : 8)) return null;
    const tool = {id,name,status:'pending',input:{},output:'',at:Date.now(),offset:turn.answer.length};
    tools.push(tool);
    return tool;
  }

  function show() {
    const next = queue[0];
    data.approval = next?.card ?? null;
    if (next) {
      state('blocked');
      log('Permission',next.card.name+' · open Timeline to review');
    } else if (active() && !data.locked) state('working');
  }

  function settle(item, action, reason) {
    const index = queue.indexOf(item);
    if (index < 0) return;
    queue.splice(index,1);
    clearTimeout(item.timer);
    item.signal.removeEventListener('abort',item.abort);
    const {tool,card} = item;
    if (action === 'allow') {
      tool.status = 'running';
      item.resolve({behavior:'allow',updatedInput:item.answers ? {...card.input,answers:item.answers} : card.input});
    } else {
      tool.status = action;
      tool.output = reason;
      tool.ended = Date.now();
      item.resolve(deny(reason));
    }
    if (index === 0) show();
    else publish();
  }

  function decide(r) {
    const item = queue[0];
    const turn = active();
    if (!item || !available(turn) || r.type !== 'decide' || r.uuid !== turn.uuid ||
        r.approval !== item.card.id || r.toolId !== item.tool.id || typeof r.allow !== 'boolean') return false;
    const {card} = item;
    if (item.signal.aborted || Date.now() >= card.expires) {
      settle(item,'denied','Permission expired');
      return false;
    }
    if (r.allow) {
      let unchanged = false;
      try {
        if (develop) {
          const check = inspectDevelopment({cwd,data,turn,name:card.name,input:card.input,
            actualCwd:cwd,agent:card.agent,server:card.server});
          unchanged = check.fingerprint === item.fingerprint && check.target === card.path &&
            check.previous === card.previous && card.name === item.tool.name;
        } else unchanged = card.name === 'Bash'
          ? data.shell === true && card.path === cwd && inspectShell(cwd,card.input,cwd) === item.fingerprint
          : inspectTool(cwd,card.name,card.input).fingerprint === item.fingerprint;
      }
      catch { /* A removed, replaced or newly inaccessible path is never approved. */ }
      if (!unchanged) {
        settle(item,'denied',card.name === 'Bash' ? 'Command or working directory changed during review.'
          : 'File changed while waiting. Request permission again.');
        return false;
      }
    }
    if (card.name === 'AskUserQuestion' && r.allow) {
      if (!validAnswers(card.input,r.answers)) return false;
      item.answers = structuredClone(r.answers);
    }
    data.receipt.accepted = true;
    settle(item,r.allow ? 'allow' : 'denied','Denied in Timeline');
    return true;
  }

  function cancel() {
    for (const item of [...queue].reverse()) settle(item,'interrupted','Permission cancelled');
    for (const tool of active()?.tools ?? []) {
      if (tool.status !== 'pending' && tool.status !== 'running') continue;
      if (tool.status === 'running') {
        // Once approved, stopping the turn does not undo a completed file change.
        tool.status = 'unknown';
        tool.output = tool.name === 'Bash' ? 'Stopped after approval. Command outcome unknown.'
          : tool.name === 'Read' ? 'Stopped after approval. Read outcome unknown.'
          : ['Edit','Write'].includes(tool.name) ? 'Stopped after approval. Check the file before retrying.'
          : 'Stopped after approval. Tool outcome unknown.';
      } else tool.status = 'interrupted';
      tool.ended = Date.now();
    }
    data.approval = null;
  }

  function result(block,receipt) {
    const tool = find(block.tool_use_id);
    if (!tool || !['running','pending','unknown'].includes(tool.status)) return;
    if (tool.status === 'pending' && block.is_error && active()?.role === 'peer') {
      tool.status = 'denied';
      tool.output = tool.name === 'Bash' ? 'Shell commands require a local user request'
        : 'File tools require a local user request';
      tool.ended = Date.now();
      return;
    }
    const result = tool.name === 'Agent' && Array.isArray(receipt?.content) && !block.is_error
      ? receipt.content : block.content;
    const content = Array.isArray(result)
      ? result.map(b => b.type === 'text' ? b.text : '').join('\n') : result;
    tool.status = block.is_error || tool.status === 'pending' ? 'error' : 'ok';
    // Do not persist obvious credentials or server-supplied tokens in the UI history.
    const output = limited(content);
    tool.output = develop && sensitive.test(output)
      ? 'Sensitive tool output hidden' : output;
    if (tool.status === 'ok' && ['Edit','Write'].includes(tool.name)) {
      if (receipt?.staged) {
        tool.status = 'unknown';
        tool.output = 'Pending machine approval. No change confirmed.';
      } else {
        const diff = confirmedDiff(cwd,tool,receipt);
        if (diff) tool.diff = diff;
      }
    }
    tool.ended = Date.now();
  }

  async function canUseTool(name,raw,{signal,toolUseID:id,agentID,mcpServer,blockedPath}) {
    const turn = active();
    if (!available(turn) || signal.aborted || (!develop && (agentID != null || mcpServer != null)))
      return deny('No matching local user turn');
    const tool = record(name,id);
    if (!tool || issued.has(tool) || (tool.status !== 'pending' && !(hooks.get(tool)?.native && tool.status === 'running')))
      return deny('No matching local user turn');
    issued.add(tool);
    const input = structuredClone(raw);
    let fingerprint, review;
    try {
      if (Buffer.byteLength(JSON.stringify(input)) > 24576) throw Error('Too large');
      if (develop) {
        const hook = hooks.get(tool);
        review = inspectDevelopment({cwd,data,turn,name,input,actualCwd:cwd,agent:agentID,server:mcpServer});
        fingerprint = review.fingerprint;
        if (!hook || fingerprint !== hook.fingerprint || (blockedPath != null && blockedPath !== review.target))
          throw Error('Mismatched request');
      } else if (name === 'Bash') {
        const hook = hooks.get(tool);
        fingerprint = inspectShell(cwd,input,cwd);
        if (data.shell !== true || blockedPath != null || fingerprint !== hook) throw Error('Unverified command');
      } else fingerprint = inspectTool(cwd,name,input).fingerprint;
    } catch {
      tool.status = 'denied';
      tool.output = develop ? 'Tool request could not be verified' : name === 'Bash' ? 'Unsupported command or mismatched shell request'
        : 'Outside the permitted file scope or unsupported arguments';
      tool.ended = Date.now();
      publish();
      return deny(tool.output);
    }
    tool.input = input;
    tool.status = 'pending';
    const target = review?.target ?? (name === 'Bash' ? cwd : path.resolve(cwd,input.file_path));
    const card = {id:randomUUID(),toolId:id,turn:turn.uuid,name,input,path:target,expires:Date.now()+ttl};
    if (review) {
      if (review.previous !== undefined) card.previous = review.previous;
      if (review.server) card.server = review.server;
      if (review.agent) card.agent = review.agent;
    }
    return new Promise(resolve => {
      const item = {card,tool,resolve,fingerprint,signal};
      item.abort = () => settle(item,'interrupted','Permission cancelled');
      signal.addEventListener('abort',item.abort,{once:true});
      item.timer = setTimeout(()=>settle(item,'denied','Permission expired'),ttl);
      queue.push(item);
      if (queue.length === 1) show();
      else publish();
    });
  }

  // A hook binds input and provenance before prompting, even for SDK tools that
  // usually need no permission. An untrusted peer never gets a tool capability.
  async function before(input) {
    const turn = active();
    let ok = available(turn) && input.session_id === (data.nativeId ?? data.session) &&
      (develop || (input.agent_id == null && input.agent_type == null && input.mcp_server == null)) &&
      supported(input.tool_name) && validId(input.tool_use_id) && !issued.has(find(input.tool_use_id));
    const plan = ok && develop && planBlocked(data,input.permission_mode,input.tool_name);
    const planReason = 'Plan mode is read-only in Timeline. Present your plan in the conversation.';
    if (ok && develop) {
      const {tool_name:name, tool_use_id:id, agent_id:agent, mcp_server:server} = input;
      const tool = record(name,id);
      ok = !!tool && tool.status === 'pending' && !hooks.has(tool);
      if (ok) {
        try {
          const raw = structuredClone(input.tool_input);
          if (plan) throw Error('Plan mode');
          const scope = inspectDevelopment({cwd,data,turn,name,input:raw,actualCwd:input.cwd,agent,server});
          if (Buffer.byteLength(JSON.stringify(turn.tools)) + Buffer.byteLength(JSON.stringify(raw)) > 155000)
            throw Error('Review budget');
          tool.input = raw;
          // In acceptEdits defer eligible changes to Claude's own policy. Never
          // override an SDK or organization deny rule by returning "allow".
          const native = !agent && data.controls?.mode === 'acceptEdits' && input.permission_mode === 'acceptEdits' &&
            (name === 'Edit' || (name === 'Write' && scope.previous === undefined));
          hooks.set(tool,{fingerprint:scope.fingerprint,native});
          if (native) {
            tool.status = 'running';
            publish();
            return {};
          }
        } catch {
          ok = false;
          tool.status = 'denied';
          tool.output = plan ? planReason : 'Outside permitted workspace, mode or tool parameters';
          tool.ended = Date.now();
          publish();
        }
      }
    } else if (ok && input.tool_name === 'Bash') {
      const tool = record('Bash',input.tool_use_id);
      ok = !!tool && data.shell === true && tool.status === 'pending' && !hooks.has(tool);
      if (ok) {
        try { hooks.set(tool,inspectShell(cwd,input.tool_input,input.cwd)); }
        catch {
          ok = false;
          tool.status = 'denied';
          tool.output = 'Only pwd, ls and ls -1 in the original workspace are supported';
          tool.ended = Date.now();
          publish();
        }
      }
    }
    return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:ok ? 'ask' : 'deny',
      permissionDecisionReason:ok ? 'Review once in Timeline' : plan ? planReason : 'Unsupported or unverified local tool request'}};
  }

  return {record, result, cancel, decide, options:{
    tools:[...names], settings:{permissions:develop
      ? {ask:names.filter(name=>!['Edit','Write'].includes(name)),deny:[...searchExclusions]}
      : {ask:[...names]}},
    hooks:{PreToolUse:[{hooks:[before]}]}, canUseTool, maxTurns:develop ? 32 : 8,
  }};
}
