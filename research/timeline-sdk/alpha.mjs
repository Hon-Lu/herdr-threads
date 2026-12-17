// Opt-in Herdr adapter. Keep an SDK query open as long as this Herdr terminal lives.
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { sandbox } from './environment.mjs';
import { match } from './inbox.mjs';
import { decoder, printable, receipts } from './terminal.mjs';
import { publication, validText } from './channel.mjs';
import { fileTools } from './file-tools.mjs';
import { pictures } from './pictures.mjs';
import { listRemoteSaved, nativeSessions, savedConversation } from './saved.mjs';
import { localControls } from './controls.mjs';
import { pendingTurns } from './pending.mjs';

const {values:args} = parseArgs({options:{
  develop:{type:'boolean'}, 'project-settings':{type:'boolean'}, mcp:{type:'boolean'},
  save:{type:'boolean'}, resume:{type:'string'}, list:{type:'boolean'}, remote:{type:'boolean'}, 'remote-text':{type:'boolean'},
  shell:{type:'boolean'}, files:{type:'boolean'}, offline:{type:'boolean'}, live:{type:'boolean'}, 'app-home':{type:'string'},
  'allow-peers':{type:'boolean'}, claude:{type:'string'}, 'sdk-root':{type:'string'},
}});
const offline = !!args.offline;
const address = process.env.HC_TERMINAL_ID;
const remember = Boolean(args.save || args.resume !== undefined);
if ((args.mcp && !args['project-settings']) || (args['project-settings'] && !args.develop))
  throw Error('MCP requires --project-settings, which requires --develop');
if (args['remote-text'] && (args.remote || args.files || args.shell || args.develop))
  throw Error('Remote transport requires a separate text-only worker');
if (args.save && args.resume !== undefined) throw Error('Use --save or --resume');
const home = args['app-home'] || process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
if (args.list) {
  if (remember || args.live || args.develop || args.files || args.shell || args['allow-peers']) throw Error('List saved sessions separately');
  const preview = offline ? sandbox(true) : null;
  const cwd = preview?.work ?? process.cwd();
  if (args['remote-text']) {
    for (const row of listRemoteSaved(home,cwd,offline))
      console.log(row.id+'  '+new Date(row.at).toISOString()+'  '+row.turns+' turns  '+row.phase);
  } else {
    const source = preview?.require ?? (args['sdk-root'] ?
      createRequire(path.join(args['sdk-root'],'package.json')) : createRequire(import.meta.url));
    const {listSessions} = await import(pathToFileURL(source.resolve('@anthropic-ai/claude-agent-sdk')).href);
    for (const row of await nativeSessions(listSessions,cwd))
      console.log(row.id+'  '+new Date(row.at).toISOString()+'  native');
  }
  process.exit(0);
}
if (offline === !!args.live || !process.stdin.isTTY || !/^t[a-z0-9]+$/.test(address))
  throw Error('Requires a Herdr terminal on the worker host and exactly one of --offline or --live');
if (!offline && (!path.isAbsolute(args.claude ?? '') || !path.isAbsolute(args['sdk-root'] ?? '') || /^tslab/.test(process.env.HC_SESSION ?? '')))
  throw Error('Live mode requires absolute paths for --claude and --sdk-root outside the test sandbox');
const lab = offline ? sandbox(remember) : null;
if (offline && path.resolve(home) !== path.join(lab.root, 'HERDR_APP_HOME')) throw Error('Wrong lab home');
const resolve = lab?.require ?? createRequire(path.join(args['sdk-root'],'package.json'));
const {query,getSessionMessages,listSessions} = await import(pathToFileURL(resolve.resolve('@anthropic-ai/claude-agent-sdk')).href);
const channel = publication(home, address, offline);
const {data} = channel;
const pending = pendingTurns(data);
const media = pictures(home,data.session);
const queuedMedia = new WeakMap();
// Preserve the legacy, opt-in text preview. Only --remote advertises the
// extended command policy, and only --develop/--files/--shell grant tools.
data.remoteText = Boolean(args.remote || args['remote-text']);
if (args.remote) data.remoteV2 = true;
const decodeRemote = data.remoteText ? (await import('./remote-inbox.mjs')).remoteInbox(data) : null;
data.pictures = !args['remote-text'];
const cwd = lab?.work ?? process.cwd();
data.develop = Boolean(args.develop);
if (data.develop) data.cwd=cwd.replaceAll('\\','/');
data.projectSettings = Boolean(args['project-settings']);
data.mcpEnabled = Boolean(args.mcp);
data.files = data.develop || Boolean(args.files);
data.shell = data.develop || Boolean(args.shell);
const controls = args['remote-text'] ? null : localControls(data);
const saved = remember ? await savedConversation({home,cwd,data,resume:args.resume,getSessionMessages,listSessions}) : null;
const nativeId = saved?.id ?? data.session;
const files = data.files || data.shell ? fileTools({cwd,data,active:()=>active,state,publish:channel.publish,log:(...args)=>log(...args)}) : null;
let active, deliver, stopped = false, runner, aborting = false, deferred, timer, lastWrite = 0;
const log = (label,text) => console.log(label+' | '+printable(text).slice(0,4096).replaceAll('\n','\n     | '));
function state(next) {
  clearTimeout(timer);
  timer = null;
  data.state = next;
  channel.publish();
  process.stdout.write('\x1b]7501;state='+next+':app=timeline-sdk'+(data.remoteText?'-remote':'')+'\x1b\\');
}
function hold(reason) {
  if (stopped) return;
  stopped = true;
  if (active) active.status = 'unknown';
  data.locked = true;
  pending.pause();
  files?.cancel();
  data.reason = reason;
  state('error');
  log('Check',reason+' · Timeline will not resubmit');
}
async function* input() {
  for (;;) yield await new Promise(resolve => {
    deliver = resolve;
    pump();
  });
}

function pump() {
  const head = pending.next();
  return head && !active && !aborting && deliver && submit(head.text,head.role,head,queuedMedia.get(head));
}
function submit(text, role, queued, picture) {
  if (reports.size || data.configuring || !validText(text) || stopped || active || aborting || !deliver || data.state === 'boot') return false;
  if (data.queue.length && (!queued || queued !== pending.next())) return false;
  if (queued?.images && !picture) return hold('Missing queued picture');
  let images;
  try {
    if (picture && saved) {
      images = media.preserve(picture, nativeId, () => saved.start());
      picture.discard();
    }
    else {
      images = picture?.images;
      saved?.start();
    }
  } catch {
    hold('Could not save the turn. Nothing was sent.');
    return false;
  }
  if (queued) data.queue.shift();
  const turn = active = {uuid:queued?.uuid ?? randomUUID(), role, text, at:Date.now(), answer:'', status:'running'};
  complete = '';
  if (picture) turn.images = images;
  data.turns.push(turn);
  if (role === 'user' && !queued) Object.assign(data.receipt,{accepted:true,uuid:turn.uuid});
  state('working');
  log(role === 'peer' ? 'HC' : 'You', text);
  const send = deliver;
  deliver = null;
  send({type:'user',uuid:turn.uuid,session_id:nativeId,parent_tool_use_id:null,
    // Quoted text and ordinary @paths are literal. An SDK mention expansion could
    // otherwise attach a file before the user has even seen the permission card.
    ...(picture || !controls?.native(text,role) ? {client_composed:true} : {}), ...(role === 'peer' ? {isSynthetic:true} : {}),
    priority:'later',message:{role:'user',content:picture?.blocks ?? text}});
  return true;
}

function peer(text) {
  // Lifecycle notices, wire retries and ordinary keystrokes are never user turns.
  if (/^\s*<hc>/.test(text) || /\bTL1(?:\s|$)/.test(text)) return log('Notice',text);
  if ((data.remoteText || !offline) && !args['allow-peers']) return log('HC','Not sent · peer input disabled');
  if (submit(text,'peer')) return;
  if (!pending.enqueuePeer(text,active)) return log('HC','Not sent · worker unavailable or queue full');
  channel.publish();
  log('HC','Queued · '+text);
}
async function interrupt(turn) {
  aborting = true;
  turn.stop = true;
  pending.pause();
  files?.cancel();
  channel.publish();
  const expiry = setTimeout(() => {
    if (active === turn && !stopped) hold('No interrupt result');
  },15000);
  expiry.unref();
  try {
    const ack = await runner.interrupt();
    if (ack?.still_queued?.length) hold('SDK retained input');
    turn.confirmed = ack?.still_queued?.length === 0;
  } catch { hold('Interrupt outcome unknown'); }
  finally { aborting = false; }
  if (deferred) {
    const result = deferred;
    deferred = null;
    finish(result);
  }
}
// 'now' is a second native message. It can stop the previous SDK turn or
// be folded into it. Do not infer delivery from screen text or arrival order.
function steer(r) {
  if (reports.size || !controls || !validText(r.text) || /^[!/]/.test(r.text.trimStart()) || data.queuePaused || r.formats || !deliver || aborting || stopped || data.steering ||
      data.state!=='working' || !active || active.role!=='user' || active.stop || active.uuid!==r.uuid) return false;
  const next = data.steering = {uuid:randomUUID(),role:'user',text:r.text,at:Date.now(),answer:'',status:'running'};
  Object.assign(data.receipt,{accepted:true,uuid:next.uuid});
  const send=deliver;
  deliver=null;
  channel.publish();
  log('Steer',r.text);
  send({type:'user',uuid:next.uuid,session_id:nativeId,parent_tool_use_id:null,priority:'now',
    client_composed:true,message:{role:'user',content:r.text}});
  return true;
}
function advance() {
  const next=data.steering;
  if (!next) return;
  files?.cancel();
  active.status='interrupted';
  active.ended=Date.now();
  active=next;
  delete data.steering;
  complete='';
  data.turns.push(active);
  state('working');
  if (next.stop) void interrupt(next);
}
async function configure(change) {
  data.configuring=true;
  data.controlError=null;
  data.receipt.accepted=true;
  channel.publish();
  try {
    if (!await controls.apply(runner,change)) data.controlError='This setting is unavailable for the current turn.';
  } catch { data.controlError='Claude did not accept the change. Check the current model, permissions or task.'; }
  finally { data.configuring=false; channel.publish(); }
}
function poll() {
  let r = channel.consume();
  if (r && (data.remoteText || r.type === 'remote')) r = decodeRemote?.(r) ?? null;
  if (r === undefined) return;
  if (r?.type==='configure' && controls && !stopped && !data.configuring) {
    void configure(r.change);
    return;
  }
  if (r?.type==='steer' && steer(r)) return;
  let picture;
  if (r && Object.hasOwn(r,'formats')) {
    if (!data.pictures || Boolean(data.remoteV2) !== Object.hasOwn(r,'media') || !['send','queue'].includes(r.type)) { channel.publish(); return; }
    try { picture = media.receive(r); }
    catch { channel.publish(); return; }
  }
  if (r?.type === 'queue' && pending.enqueue(r,active) && picture) {
    const entry = data.queue.at(-1);
    entry.images = picture.images;
    queuedMedia.set(entry,picture);
  }
  if (r?.type === 'remove') {
    const item = data.queue.find(q => q.uuid === r.uuid);
    if (item && pending.remove(r)) queuedMedia.get(item)?.discard();
  }
  if (r?.type === 'resume' && !active && pending.resume(r) && pump()) return;
  if (r?.type === 'send' && submit(r.text,'user',null,picture)) return;
  if (picture && !data.receipt.accepted) picture.discard();
  if (r?.type === 'decide' && files?.decide(r)) return;
  if (r?.type === 'stop' && active && !active.stop && !stopped && r.uuid === active.uuid) {
    data.receipt.accepted = true;
    if (data.steering) {
      data.steering.stop=true;
      pending.pause();
      channel.publish();
    } else void interrupt(active);
    return;
  }
  channel.publish();
}
let checkingServers=false;
async function refreshServers() {
  if (!data.mcpEnabled || checkingServers || stopped) return;
  checkingServers=true;
  try {
    controls.servers(await runner.mcpServerStatus());
    if (!stopped) channel.publish();
  } catch { /* An unavailable server does not invalidate the turn. */ }
  finally { checkingServers=false; }
}
// Native background completions can trigger a separate assistant turn without
// a user UUID. Only a task started by an observed local tool can create one.
const taskOwners=new Map();
const reports=new Map();
function background(m) {
  if (!data.develop || m.type!=='system' || m.session_id!==nativeId) return;
  if (active) for (const entry of reports.values()) entry.idleSince=null;
  if (m.subtype==='init' && active?.role==='user' && data.projectSettings && !active.images &&
      /^\/[\w.:-]+(?:\s|$)/.test(active.text) && controls.native(active.text,'user')) {
    const name=active.text.slice(1).split(/\s/,1)[0];
    if (m.skills?.includes(name)) active.skill=name;
  }
  if (m.subtype==='task_started' && m.task_id && m.tool_use_id && active?.role==='user' &&
      active.tools?.some(t=>t.id===m.tool_use_id && ['Agent','Bash'].includes(t.name) && t.status==='running')) {
    const name=active.tools.find(t=>t.id===m.tool_use_id).name;
    taskOwners.set(m.task_id,{origin:active.uuid,tool:m.tool_use_id,run:m.run_id,name});
    if (taskOwners.size>128) taskOwners.delete(taskOwners.keys().next().value);
  }
  // A notification delivered while a tool waits for permission can be folded
  // into the next model request for that same turn, with no separate result.
  if (m.subtype==='status' && m.status==='requesting' && !m.parent_tool_use_id &&
      active?.role==='user' && receipts(m).includes(active.uuid)) {
    for (const [run,entry] of reports) if (entry.during===active.uuid) reports.delete(run);
  }
  if (m.subtype==='task_notification') {
    const task=taskOwners.get(m.task_id);
    if (!task || task.tool!==m.tool_use_id || task.run!==m.run_id) return;
    taskOwners.delete(m.task_id);
    if (m.ambient || m.skip_transcript || (task.name==='Bash' && m.status==='stopped')) return;
    const entry=data.controls.tasks.find(t=>t.id===m.task_id);
    if (!entry?.background) return;
    if (task.run) {
      const update={during:active?.uuid,origin:task.origin,run:task.run,text:entry.description,at:Date.now()};
      reports.set(task.run,update);
      // Do not pump queued input into the SDK ahead of its notification
      // callback. Missing events never release an old queue automatically.
      function expire() {
        if (reports.get(task.run)!==update || stopped) return;
        // The foreground turn can itself be waiting minutes for consent.
        // Only time spent idle can indicate a missing SDK notification.
        if (active || !update.idleSince) {
          update.idleSince=active ? null : Date.now();
          setTimeout(expire,active ? 1000 : 30000).unref();
          return;
        }
        reports.delete(task.run);
        pending.pause();
        channel.publish();
      }
      expire();
    }
  }
  if (m.subtype!=='init' || m.parent_tool_use_id || !reports.size || receipts(m).length) return;
  const now=Date.now();
  const batch=[...reports.values()];
  if (active || !batch.length) return;
  try { saved?.start(); } catch { return hold('Could not checkpoint task update'); }
  active={uuid:randomUUID(),role:'task',runs:batch.map(x=>x.run),origins:batch.map(x=>x.origin),text:batch.length===1 ? batch[0].text : 'Waiting for task result',
    at:now,status:'running',answer:''};
  data.turns.push(active);
  complete='';
  state('working');
}
function finish(m) {
  if (stopped) return;
  if (active && data.steering && m.session_id===nativeId) {
    const ids=receipts(m);
    if (ids.length===2 && ids[0]===active.uuid && ids[1]===data.steering.uuid) {
      advance();
      m={...m,user_message_uuids:[active.uuid],user_message_uuid:active.uuid};
    } else if (match(m,nativeId,active)) {
      const previous=active;
      advance();
      if (!m.is_error && m.subtype==='success') previous.status='done';
      return;
    }
  }
  const update = active?.role==='task' && m.session_id===nativeId && !m.parent_tool_use_id && !receipts(m).length &&
    m.origin?.kind==='task-notification' && active.runs.includes(m.origin.runId);
  if (!update && !match(m, nativeId, active)) return hold('Unmatched completion');
  if (aborting) { deferred = m; return; }
  if (update) {
    const origin=reports.get(m.origin.runId);
    if (!origin) return hold('Unknown background task');
    // Notifications are separate even when they arrive in one SDK stream
    // batch. The final result identifies which task this message belongs to.
    active.origins=[origin.origin];
    active.runs=[origin.run];
    active.text=origin.text;
    reports.delete(origin.run);
  }
  const interrupted = active.stop && active.confirmed && m.subtype === 'error_during_execution' && m.is_error;
  files?.cancel();
  active.status = interrupted ? 'interrupted' : m.is_error || m.subtype !== 'success' ? 'error' : 'done';
  active.ended = Date.now();
  // Result.usage is per main-agent turn. Never sum cumulative modelUsage snapshots.
  active.usage = Object.fromEntries(['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']
    .filter(key => Number.isSafeInteger(m.usage?.[key])).map(key => [key,m.usage[key]]));
  controls?.usage(m);
  if (data.mcpEnabled) void refreshServers();
  if (!active.answer && !m.is_error && typeof m.result==='string') active.answer=limit(printable(m.result));
  if (!offline) log('Main turn',JSON.stringify(active.usage));
  log('Receipt',active.uuid.slice(0,8)+' · '+active.status);
  if (active.stop || active.tools?.some(tool=>tool.status !== 'ok')) pending.pause();
  const next = interrupted ? 'idle' : active.status;
  active = null;
  // After a provider error the SDK may merge the failed input into a later user turn.
  // Do not permit an unrelated follow-up to reintroduce an unfulfilled instruction.
  if (next === 'error') return hold('Failed request · start a new session');
  try {
    if (saved?.finish()) {
      channel.retainPages();
      media.retain();
    }
  } catch { return hold('Could not checkpoint the completed turn'); }
  if (!pump()) state(next);
}

// Only deltas are provisional. A completed text block replaces its draft once.
const limit = text => text.length > 120000 ? text.slice(0,120000)+'\n\n[View truncated]' : text;
let complete = '';
function partial(event) {
  if (event?.type !== 'content_block_delta' || event.delta?.type !== 'text_delta') return;
  if (active.answer.length >= 120000) return;
  active.answer = limit(active.answer + printable(event.delta.text));
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    lastWrite = Date.now();
    channel.publish();
  }, Math.max(0, 250 - (Date.now() - lastWrite)));
}

const childEnv={...process.env};
if (!data.projectSettings) childEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY='1';
// Exercise native memory in the synthetic profile, while respecting real host policy.
else if (offline) delete childEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
if (data.shell && !data.develop) childEnv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS='1';
if (offline && data.develop) delete childEnv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
runner = query({prompt:input(),options:{
  pathToClaudeCodeExecutable:offline ? lab.config.claude : args.claude, cwd,
  env:childEnv,
  ...(args.resume ? {resume:nativeId} : {sessionId:nativeId}),
  model:'haiku',effort:'low',systemPrompt:{type:'preset',preset:'claude_code'},
  settingSources:data.projectSettings ? ['user','project','local'] : [],
  strictMcpConfig:!data.mcpEnabled, tools:[], persistSession:remember, maxTurns:1, includePartialMessages:true,
  permissionMode:'default', canUseTool:async()=>({behavior:'deny',message:'File tools are disabled'}),
  ...(data.projectSettings ? {} : {extraArgs:{'disable-slash-commands':null}}),
  ...files?.options,
}});
process.on('exit',channel.close);
process.on('exit',media.close);
for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,()=>{runner.close();process.exit(0);});
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdout.write('\x1b[?2004h');
process.stdin.on('data',decoder(peer,()=>log('Control','Use Stop in Timeline'),reason=>log('Rejected',reason)));
try {
  const initial=await runner.initializationResult();
  controls?.init(initial);
  if (data.mcpEnabled) {
    void refreshServers();
    const pollServers=setInterval(()=>{
      if (data.controls.mcp.some(s=>s.status==='pending')) void refreshServers();
      else clearInterval(pollServers);
    },3500);
    pollServers.unref();
  }
  state('idle');
  if (saved) log('Saved session',nativeId);
  log('Timeline SDK',address+' · '+(offline?'offline':'live')+(data.files?' · file review':'')+(data.shell?' · shell review':'')+(data.remoteV2?' · remote':data.remoteText?' · remote text':'')+' · READY');
  setInterval(poll,150);
  setInterval(channel.heartbeat,4000);
  for await (const m of runner) {
    if (stopped) continue;
    background(m);
    if (m.session_id===nativeId && controls?.event(m)) channel.publish();
    if (m.session_id===nativeId && m.type==='system' && m.subtype==='local_command_output' && active) {
      active.answer=limit(printable(m.content));
      channel.publish();
    }
    if (m.type === 'stream_event' && !m.parent_tool_use_id && active && m.session_id === nativeId)
      partial(m.event);
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      if (!active || m.session_id !== nativeId) { hold('Unexpected assistant'); continue; }
      if (saved) active.finalId = m.uuid;
      for (const b of m.message.content) {
        if (b.type === 'tool_use') files?.record(b.name,b.id,b.input);
        if (b.type !== 'text') continue;
        const text = printable(b.text);
        log('Claude',text);
        complete = limit(complete ? complete+'\n\n'+text : text);
        active.answer = complete;
      }
      channel.publish();
    }
    if (files && m.type === 'user' && (!m.parent_tool_use_id || data.develop) && m.session_id === nativeId &&
        Array.isArray(m.message?.content)) {
      for (const b of m.message.content) if (b.type === 'tool_result') files.result(b,m.tool_use_result);
      channel.publish();
    }
    if (m.type === 'result') finish(m);
  }
  hold('SDK ended');
} catch (e) {
  if (offline) log('Test error',String(e).slice(0,256));
  hold('SDK transport failure');
}
