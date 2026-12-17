import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { inspectShell } from './shell-scope.mjs';
import { inspectTool } from './scope.mjs';
import { printable } from './terminal.mjs';

const fileNames = ['Read','Write','Edit'];
const deny = message => ({behavior:'deny',message});
const limited = text => printable(String(text ?? '').replaceAll('\t','    ')).slice(0,2000);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id);

// All permission replies travel on the local App channel. Terminal bytes, model text
// and the input on a decision command can never replace the SDK's original arguments.
export function fileTools({cwd, data, active, state, publish, log, ttl=120000}) {
  const local = () => data.machine == null && !data.remoteText && !data.remote;
  const names = local() && data.files === true ? [...fileNames] : [];
  if (local() && data.shell === true) names.push('Bash');
  const shellRequests = new WeakMap();
  const queue = [];
  // IDs may repeat in later messages. Only the exact tool in the active turn
  // is single-use, and old approvals need not outlive their tool record.
  const issued = new WeakSet();
  const available = turn => local() && turn && turn === active() && !turn.stop && !data.locked &&
    turn.status === 'running' && turn.role === 'user';
  const find = id => active()?.tools?.find(item => item.id === id);

  function record(name,id) {
    const turn = active();
    if (!turn || !validId(id) || !names.includes(name)) return null;
    const tools = turn.tools ??= [];
    const old = find(id);
    if (old) return old.name === name ? old : null;
    if (tools.length >= 8) return null;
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
      item.resolve({behavior:'allow',updatedInput:card.input});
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
        unchanged = card.name === 'Bash'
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
          : 'Stopped after approval. Check the file before retrying.';
      } else tool.status = 'interrupted';
      tool.ended = Date.now();
    }
    data.approval = null;
  }

  function result(block) {
    const tool = find(block.tool_use_id);
    if (!tool || !['running','pending','unknown'].includes(tool.status)) return;
    if (tool.status === 'pending' && block.is_error && active()?.role === 'peer') {
      tool.status = 'denied';
      tool.output = tool.name === 'Bash' ? 'Shell commands require a local user request'
        : 'File tools require a local user request';
      tool.ended = Date.now();
      return;
    }
    const content = Array.isArray(block.content)
      ? block.content.map(b => b.type === 'text' ? b.text : '').join('\n') : block.content;
    tool.status = block.is_error || tool.status === 'pending' ? 'error' : 'ok';
    tool.output = limited(content);
    tool.ended = Date.now();
  }

  async function canUseTool(name,raw,{signal,toolUseID:id,agentID,mcpServer,blockedPath}) {
    const turn = active();
    if (!available(turn) || signal.aborted || agentID != null || mcpServer != null)
      return deny('No matching local user turn');
    const tool = record(name,id);
    if (!tool || issued.has(tool) || tool.status !== 'pending')
      return deny('No matching local user turn');
    issued.add(tool);
    const input = structuredClone(raw);
    let fingerprint;
    try {
      if (Buffer.byteLength(JSON.stringify(input)) > 24576) throw Error('Too large');
      if (name === 'Bash') {
        const hook = shellRequests.get(tool);
        fingerprint = inspectShell(cwd,input,cwd);
        if (data.shell !== true || blockedPath != null || fingerprint !== hook) throw Error('Unverified command');
      } else fingerprint = inspectTool(cwd,name,input).fingerprint;
    } catch {
      tool.status = 'denied';
      tool.output = name === 'Bash' ? 'Unsupported command or mismatched shell request'
        : 'Outside the permitted file scope or unsupported arguments';
      tool.ended = Date.now();
      publish();
      return deny(tool.output);
    }
    tool.input = input;
    const target = name === 'Bash' ? cwd : path.resolve(cwd,input.file_path);
    const card = {id:randomUUID(),toolId:id,turn:turn.uuid,name,input,path:target,expires:Date.now()+ttl};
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

  // Read is normally auto-approved. Require ask rules plus an explicit hook for all
  // advertised tools, also refusing peers, nested agents and unsupported tools here.
  async function before(input) {
    let ok = available(active()) && input.session_id === (data.nativeId ?? data.session) &&
      input.agent_id == null && input.agent_type == null && input.mcp_server == null &&
      names.includes(input.tool_name) && validId(input.tool_use_id) && !issued.has(find(input.tool_use_id));
    if (ok && input.tool_name === 'Bash') {
      const tool = record('Bash',input.tool_use_id);
      ok = !!tool && data.shell === true && tool.status === 'pending' && !shellRequests.has(tool);
      if (ok) {
        try { shellRequests.set(tool,inspectShell(cwd,input.tool_input,input.cwd)); }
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
      permissionDecisionReason:ok ? 'Review once in Timeline' : 'Unsupported or unverified local tool request'}};
  }

  return {record, result, cancel, decide, options:{
    tools:[...names], settings:{permissions:{ask:[...names]}},
    hooks:{PreToolUse:[{hooks:[before]}]}, canUseTool, maxTurns:8,
  }};
}
