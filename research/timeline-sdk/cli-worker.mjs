// Keep one real, interactive Claude Code in the original Herdr PTY. Timeline
// publishes a projection and sends explicit commands to the per-launch mod.
// Losing the projection can never kill Claude, manufacture input, or approve.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {publication} from './channel.mjs';
import {claim,nativeSessions} from './saved.mjs';
import {projectHistory} from './native-history.mjs';
import {cliState} from './cli-state.mjs';
import {cliPictures,incomingPictures} from './cli-pictures.mjs';
import {sandbox} from './environment.mjs';

export const pluginFiles=['.claude-plugin/plugin.json','hooks/hooks.json','hooks/register.js'];
const source=fileURLToPath(new URL('./claude-mod/',import.meta.url));

export function stagePlugin(home, session, hasHistory=false) {
  if (!path.isAbsolute(home) || !/^[0-9a-f-]{36}$/.test(session)) throw Error('Invalid Claude Mod staging path');
  const root=path.join(home,'data','timeline-terminal-chat','native');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const plugin=fs.mkdtempSync(path.join(root,'cli-'));
  for (const name of pluginFiles) {
    const file=path.join(plugin,name);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    fs.copyFileSync(path.join(source,name),file,fs.constants.COPYFILE_EXCL);
  }
  const dir=path.join(plugin,'bridge');
  fs.mkdirSync(dir,{mode:0o700});
  const write=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj),{mode:0o600,flag:'wx'});
  write(path.join(dir,'binding.json'),{session,hasHistory});
  const initial=fs.lstatSync(dir,{bigint:true});
  function verifyBridge() {
    const now=fs.lstatSync(dir,{bigint:true});
    if (!now.isDirectory() || initial.ino!==now.ino || initial.dev!==now.dev)
      throw Error('Claude Mod directory changed');
  }
  let incoming=0,outgoing=0;
  return {
    plugin,
    send(command) {
      verifyBridge();
      const seq=outgoing+1;
      const dest=path.join(dir,'c'+seq);
      write(dest+'.tmp',{...command,session,seq});
      // Exclusive publication. An already consumed command is never retried.
      fs.linkSync(dest+'.tmp',dest+'.json');
      outgoing=seq;
      try {fs.unlinkSync(dest+'.tmp');} catch { /* Remove with the private copy. */ }
    },
    read() {
      verifyBridge();
      const seq=incoming+1, file=path.join(dir,'e'+seq+'.json');
      const stat=fs.lstatSync(file,{throwIfNoEntry:false});
      if (!stat) return;
      if (!stat.isFile() || stat.size>3000000) throw Error('Invalid Claude Mod event');
      const batch=JSON.parse(fs.readFileSync(file,'utf8'));
      if (batch?.session!==session || batch.seq!==seq || !Array.isArray(batch.events) || batch.events.length>512)
        throw Error('Invalid Claude Mod stream');
      incoming=seq;
      try {fs.unlinkSync(file);} catch { /* Never replay a processed batch. */ }
      for (const e of batch.events) if (e?.type==='prompt.submit') e.previews=incomingPictures(dir,e);
      return batch.events;
    },
    close() {
      // The directory is a fresh, private copy. Do not touch Claude's own files.
      if (path.dirname(plugin)!==root || !/^cli-[a-z0-9]{6}$/i.test(path.basename(plugin))) return;
      try { fs.rmSync(plugin,{recursive:true,force:true,maxRetries:2}); } catch { /* May be open during OS shutdown. */ }
    },
  };
}

// Take one read-only snapshot before launching the writer. The Mod sends
// only new turns when this succeeds. Never reconcile by text (a repeated
// question is a distinct turn) or let a history read prevent native use.
export async function cliHistory(sdk, cwd, id, media, through) {
  if (!(await nativeSessions(sdk.listSessions,cwd)).some(r=>r.id===id))
    throw Error('Claude session unavailable in this folder');
  try {
    let messages=await sdk.getSessionMessages(id,{dir:cwd,includeSystemMessages:true});
    // During an in-place resume a mobile client can already be typing the next
    // prompt. Import only the prefix verified by the Mod's load snapshot.
    if (through!==undefined) {
      const at=messages.findIndex(m=>m.uuid===through && m.session_id===id);
      if (at<0) return [];
      messages=messages.slice(0,at+1);
    }
    const turns=projectHistory(messages,id);
    media?.restoreInline(turns,messages);
    return turns;
  } catch {
    // The original Mod snapshot is still available on older or incomplete sessions.
    return [];
  }
}

export async function runCLI(config, args) {
  const {home,fixture:offline}=config;
  const address=process.env.HC_TERMINAL_ID;
  if (!process.stdin.isTTY || !process.stdout.isTTY || !/^t[a-z0-9]+$/.test(address) ||
      !path.isAbsolute(config.hc) || (!offline && /^tslab/.test(process.env.HC_SESSION||'')))
    throw Error('Start Timeline in the configured Herdr terminal');
  const lab=offline?sandbox(true):null;
  const cwd=lab?.work ?? process.cwd();
  const nativeId=args.resume ?? randomUUID();
  const remote=args.remote?(await import('./remote-inbox.mjs')).remoteInbox:null;
  const binding={cwd:cwd.replaceAll('\\','/'),remoteText:!!remote,remoteV2:!!remote};
  let owner=await claim(nativeId);
  let channel=publication(home,address,offline);
  let data=Object.assign(channel.data,{nativeId},binding);
  let media=cliPictures(home,data);
  async function loadHistory(id,through) {
    const require=createRequire(path.join(config.sdkRoot,'package.json'));
    const sdk=await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
    return cliHistory(sdk,cwd,id,media,through);
  }
  let history=[];
  if (args.resume) {
    try {
      history=await loadHistory(nativeId);
    } catch (error) {
      media?.close();
      channel.close();
      owner.close();
      throw error;
    }
  }
  if (args.resume && !history.length) data.notice='Full history unavailable. Showing recent Claude messages.';
  const bridge=stagePlugin(home,data.session,history.length>0);
  // The private plugin pipe survives /clear. A mailbox and its command rights
  // belong to just one generation, even after a rewind to the same Claude ID.
  const connect=(d,generation)=>cliState(d,cmd=>bridge.send({...cmd,nativeId:d.nativeId,generation}),Date.now,media);
  let generation=0, state=connect(data,generation), decode=remote?.(data);
  // Claude emits its own foreground identity. Never spoof it or take over a
  // normal CLI tab. Bind the projection to the original terminal and launch.
  const app='timeline-sdk'+(args.remote?'-remote':'');
  const markers={'timeline.harness':'cli','timeline.worker':app,'timeline.pid':process.pid,'timeline.session':data.session};
  function labels(set) {
    const flags=Object.entries(markers).map(([k,v])=>k+'='+(set?v:''));
    execFileSync(config.hc,['label',address,...flags],{windowsHide:true,timeout:3500,stdio:'ignore'});
  }
  const startedAt=Date.now();
  let tagged=false,closed=false,last=startedAt,heartbeat=last,interval,failed=false;
  function cleanup() {
    if (closed) return;
    closed=true;
    clearInterval(interval);
    if (tagged) try { labels(false); } catch { /* The terminal may have closed. */ }
    media?.close();
    channel.close();
    bridge.close();
    owner.close();
  }
  async function switchSession(event) {
    if (!state.ready || state.lost || event.previousId!==data.nativeId || event.generation!==generation+1 ||
        !Array.isArray(event.rows)) throw Error('Unverified Claude session change');
    const next=event.nativeId===data.nativeId ? owner : await claim(event.nativeId);
    if (closed) {
      if (next!==owner) next.close();
      return;
    }
    const held=data.queue.length || data.steering;
    if (next!==owner) owner.close();
    owner=next;
    media?.close();
    // Publishers for one PID share the hot view path. Retire the old one
    // first, including its queued slot. Never forward commands across loads.
    channel.close();
    channel=publication(home,address,offline);
    data=Object.assign(channel.data,{nativeId:event.nativeId},binding);
    if (held) data.notice='Claude changed conversations. Previous queued messages were not carried over.';
    media=cliPictures(home,data);
    decode=remote?.(data);
    state=connect(data,++generation);
    const lastMessage=event.rows.at(-1)?.uuid;
    if (event.resumed && typeof lastMessage==='string' && lastMessage) {
      try { data.turns=await loadHistory(event.nativeId,lastMessage); }
      catch { /* Prefer Claude's verified recent window to an unscoped import. */ }
      if (closed) return;
      if (!data.turns.length) data.notice??='Showing recent Claude messages only.';
    }
    state.event({...event,type:'session.start'});
    markers['timeline.session']=data.session;
    tagged=false;
  }
  let reading=false;
  async function tick() {
    if (closed || reading) return;
    if (failed) {
      // Keep the original terminal reachable and allow unsent queue entries
      // to be reclaimed. Never execute a new command after losing the stream.
      if (!tagged || Date.now()-heartbeat<1200) return;
      heartbeat=Date.now();
      try {
        const request=channel.consume();
        if (request!==undefined) {
          state.request(decode ? decode(request) : request);
          channel.publish();
        } else channel.heartbeat();
      } catch { /* An expired heartbeat also disables new submissions. */ }
      return;
    }
    let changed=false;
    reading=true;
    try {
      for(let i=0;i<16;i++) {
        const events=bridge.read();
        if (!events) break;
        last=Date.now();
        for (const event of events) {
          if (event.type==='session.start' && event.nativeId===data.nativeId && !state.ready) {
            // A slow trust prompt must never display unverified saved history.
            data.turns=history;
            history=[];
          }
          if (event.type==='session.switch') {
            await switchSession(event);
            if (closed) return;
          } else state.event(event);
          if (event.type!=='heartbeat') changed=true;
        }
      }
      if (state.ready && Date.now()-last>12000) {
        state.hold('The Claude Mod stopped responding. Continue in the terminal.');
        changed=true;
      }
      // Project trust and onboarding may precede session.start. A locked
      // snapshot can display the original terminal, but cannot send to it.
      if (data.starting && (state.ready || state.lost)) { delete data.starting; changed=true; }
      if (!tagged && (state.ready || (!state.lost && Date.now()-startedAt>2600))) {
        if (!state.ready) data.starting=true;
        channel.publish();
        labels(true);
        tagged=true;
      }
      if (tagged) {
        const request=channel.consume();
        if (request!==undefined) {
          changed=true;
          state.request(decode ? decode(request) : request);
        }
        const before=data.queue.length, status=data.state;
        state.check();
        if (changed || before!==data.queue.length || status!==data.state || state.lost) channel.publish();
        else if (Date.now()-heartbeat>=1200) channel.heartbeat();
        if (changed || Date.now()-heartbeat>=1200) heartbeat=Date.now();
      }
      if (state.lost) failed=true;
    } catch {
      failed=true;
      state.hold('Timeline disconnected. Check the terminal before sending again.');
      try { channel.publish(); } catch { /* A stale heartbeat disables the view. */ }
    } finally { reading=false; }
  }
  const flags=['--model','haiku','--effort','low','--permission-mode','default',
    args.resume?'--resume':'--session-id',nativeId,'--plugin-dir',bridge.plugin];
  if (offline) flags.push('--no-chrome','--strict-mcp-config','--tools','Write,AskUserQuestion,Skill,Read,Edit,Bash,Agent,TaskStop');
  const env=offline ? {...process.env,TERM:'xterm-256color',COLORTERM:'truecolor'} : process.env;
  if (offline) delete env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
  const child=spawn(config.claude,flags,{cwd,env,stdio:'inherit',shell:false});
  process.once('exit',cleanup);
  // The child owns stdin, resize and interrupt. The host never reads keystrokes.
  process.on('SIGINT',()=>{});
  interval=setInterval(tick,100);
  try {
    const code=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',code=>resolve(code??1));
    });
    process.exitCode=code;
  } finally { cleanup(); }
}
