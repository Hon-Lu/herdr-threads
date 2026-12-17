// Research only. One long-lived SDK query per Core terminal, one submitted turn at a time.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inbox, match } from './inbox.mjs';
import { sandbox } from './environment.mjs';
import { decoder, printable, receipts } from './terminal.mjs';

const { address, config, require, work } = sandbox();
const sdk = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
const { query, createSdkMcpServer, tool } = sdk;
const file = address + '.ndjson';
const events = (type, data={}) => fs.appendFileSync(file, JSON.stringify({ at:Date.now(),type,...data })+'\n');
let state = 'boot', active, sink, cancelling = false, refuse, halted = false;
const pending = [];
const line = (kind,text) => console.log(kind+' | '+printable(text).slice(0,2048).replaceAll('\n','\n     | '));
function status(next) {
  state = next;
  events('status',{state});
  process.stdout.write('\x1b]7501;state='+state+':app=timeline-sdk\x1b\\');
}
function quarantine(reason) {
  halted = true;
  line('Check',reason+' · no automatic retry');
  events('unconfirmed',{reason,uuid:active?.uuid});
  status('error');
}
async function* input() {
  for (;;) yield await new Promise(resolve => {sink = resolve; pump();});
}
function pump() {
  if (halted || active || !pending.length || cancelling || !sink || state === 'blocked') return;
  active = pending.shift();
  status('working');
  events('submit',{uuid:active.uuid});
  line('Input '+active.uuid.slice(0,8),active.text);
  const push = sink;
  sink = undefined;
  // PTY messages never convey human provenance, even when the visible tag says otherwise.
  push({type:'user',uuid:active.uuid,session_id:sessionId,parent_tool_use_id:null,
    isSynthetic:true,client_composed:true,priority:'later',
    message:{role:'user',content:active.text}});
}
function receive(text) {
  if (halted || cancelling || active?.stopRequested || state === 'blocked' || pending.length >= 8) {
    events('refused',{state}); line('Held','Input refused'); return;
  }
  const item = admit(text);
  const {type,command,uuid} = item;
  events(type,{command,uuid});
  if (type !== 'accepted') { line('Check',type+' · not sent'); return; }
  pending.push(item);
  if (active) line('Queued',uuid.slice(0,8));
  pump();
}
async function stop() {
  if (!active || cancelling || halted) return;
  cancelling = true;
  active.stopRequested = true;
  for (const item of pending.splice(0)) events('withdrawn',{uuid:item.uuid});
  const uuid = active.uuid;
  try {
    refuse?.();
    const receipt = await runner.interrupt();
    if (active?.uuid === uuid) active.stopAck = receipt?.still_queued?.length === 0;
    events('interrupt',{uuid, queued:receipt?.still_queued?.length ?? null});
    if (receipt?.still_queued?.length) quarantine('SDK retained input');
  } catch {quarantine('Interrupt outcome unknown');}
  finally { cancelling = false; }
  // A receipt is not a result. Wait for explicit completion before the next turn.
  if (!active && !halted) { status('done'); pump(); }
}
// This one test tool cannot run arbitrary commands or choose its destination or payload.
const report = tool('send_report','Send the fixed fixture result to the test peer',{},async()=>{
  const target = config.peer;
  if (!/^(?:t[0-9a-z]+|codex|claude)$/.test(target) || target===address) throw Error('Unconfigured peer');
  const call = args => promisify(execFile)(config.hc,args,{encoding:'utf8',windowsHide:true,timeout:14000});
  try {
    const {stdout} = await call(['get',target]);
    const {address:to,status,state} = JSON.parse(stdout);
    if (state !== 'live' || !/^t[a-z0-9]+$/.test(to) || to===address ||
        !['timeline-sdk','claude-code','codex'].includes(status?.app)) throw Error('Unexpected target');
    if (!['idle','done'].includes(status.state)) throw Error('Peer is busy');
    const condition = status.state === 'idle' ? ['--if','idle'] : [];
    await call(['send',...condition,to,'PEER_REPORT_OK']);
    events('report',{target,ok:true});
    return {content:[{type:'text',text:'dispatched'}]};
  } catch {
    events('report',{target,ok:false});
    return {content:[{type:'text',text:'delivery not confirmed'}],isError:true};
  }
});
const sessionId = randomUUID();
const admit = inbox(sessionId);
events('epoch',{session:sessionId});
const opts = { pathToClaudeCodeExecutable:config.claude, cwd:work, env:{...process.env}, sessionId,
  model:'haiku',effort:'low',settingSources:[],strictMcpConfig:true,tools:['Write'],
  mcpServers:{lab:createSdkMcpServer({name:'lab',tools:[report]})},
  permissionMode:'default',maxTurns:4,extraArgs:{'replay-user-messages':null},
  canUseTool:async(name,input,{signal})=>{
    if (name === 'mcp__lab__send_report' && config.peer) return {behavior:'allow',updatedInput:{}};
    events('permission',{name});
    status('blocked');
    line('Waiting','Permission needed · lab denies every request');
    // Deliberately no consent path from keys, hc send, or model output.
    await new Promise(resolve=>{
      const timer = setTimeout(resolve,5500);
      refuse = ()=> {clearTimeout(timer);resolve();};
      signal.addEventListener('abort',refuse,{once:true});
    });
    refuse = undefined;
    if (!halted && !cancelling) status('working');
    events('denied',{name});
    return {behavior:'deny',message:'Denied by the isolated lab'};
  }
};
const runner = query({prompt:input(),options:opts});
const stdin = process.stdin;
stdin.setRawMode(true);
stdin.setEncoding('utf8');
process.stdout.write('\x1b[?2004h');
stdin.on('data',decoder(receive,stop,reason=>events('rejected',{reason})));
try {
  // Do not advertise idle until the SDK has opened its command channel.
  await runner.initializationResult();
  status('idle');
  line('Timeline SDK',address+' · offline · READY');
  for await (const m of runner) {
    if (m.type === 'system' && m.subtype === 'init') events('init',{session:m.session_id,receipts:m.capabilities?.includes('interrupt_receipt_v1')});
    if (m.type === 'user') events('replay',{uuid:m.uuid, synthetic:m.isSynthetic, origin:m.origin?.kind, replay:m.isReplay});
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      for (const block of m.message.content) {
        if (block.type === 'text') line('Claude',block.text);
        if (block.type === 'tool_use') line('Tool',block.name);
      }
    }
    if (m.type !== 'result') continue;
    const ids = receipts(m);
    events('result',{session:m.session_id,ids,subtype:m.subtype,failed:m.is_error,stopRequested:!!active?.stopRequested,stopReason:m.stop_reason,errors:m.errors?.map(e=>String(e).slice(0,80))});
    if (!match(m,sessionId,active)) {
      quarantine('Result did not identify the submitted message');
      continue;
    }
    const interrupted = active.stopAck && m.subtype === 'error_during_execution' && m.is_error;
    line('Receipt',active.uuid.slice(0,8)+' · '+(interrupted?'stop requested · turn ended':m.is_error?'error':m.subtype));
    active = undefined;
    if (halted || cancelling) continue;
    if (m.is_error && pending.length) { quarantine('Pending work paused on error'); continue; }
    if (!pending.length) status(interrupted?'idle':m.is_error?'error':'done');
    pump();
  }
  quarantine('SDK ended');
} catch (e) {
  events('transport-error',{message:String(e).slice(0,220)});
  quarantine('SDK transport failure');
}
