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
import {cliState} from './cli-state.mjs';
import {sandbox} from './environment.mjs';

export const pluginFiles=['.claude-plugin/plugin.json','hooks/hooks.json','hooks/register.js'];
const source=fileURLToPath(new URL('./claude-mod/',import.meta.url));

export function stagePlugin(home, session) {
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
  write(path.join(dir,'binding.json'),{session});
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
      return batch.events;
    },
    close() {
      // The directory is a fresh, private copy. Do not touch Claude's own files.
      if (path.dirname(plugin)!==root || !/^cli-[a-z0-9]{6}$/i.test(path.basename(plugin))) return;
      try { fs.rmSync(plugin,{recursive:true,force:true,maxRetries:2}); } catch { /* May be open during OS shutdown. */ }
    },
  };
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
  const owner=await claim(nativeId);
  if (args.resume) {
    const require=createRequire(path.join(config.sdkRoot,'package.json'));
    const {listSessions}=await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
    if (!(await nativeSessions(listSessions,cwd)).some(r=>r.id===nativeId)) {
      owner.close();
      throw Error('Claude session unavailable in this folder');
    }
  }
  const channel=publication(home,address,offline);
  const data=channel.data;
  Object.assign(data,{nativeId,cwd:cwd.replaceAll('\\','/'),remoteText:!!args.remote,remoteV2:!!args.remote});
  const decode=args.remote?(await import('./remote-inbox.mjs')).remoteInbox(data):null;
  const bridge=stagePlugin(home,data.session);
  const state=cliState(data,bridge.send);
  // Claude emits its own foreground identity. Never spoof it or take over a
  // normal CLI tab. Bind the projection to the original terminal and launch.
  const app='timeline-sdk'+(args.remote?'-remote':'');
  const markers={'timeline.harness':'cli','timeline.worker':app,'timeline.pid':process.pid,'timeline.session':data.session};
  function labels(set) {
    const flags=Object.entries(markers).map(([k,v])=>k+'='+(set?v:''));
    execFileSync(config.hc,['label',address,...flags],{windowsHide:true,timeout:3500,stdio:'ignore'});
  }
  let tagged=false,closed=false,last=Date.now(),heartbeat=last,interval,failed=false;
  function cleanup() {
    if (closed) return;
    closed=true;
    clearInterval(interval);
    if (tagged) try { labels(false); } catch { /* The terminal may have closed. */ }
    channel.close();
    bridge.close();
    owner.close();
  }
  function tick() {
    if (closed) return;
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
    try {
      for(let i=0;i<16;i++) {
        const events=bridge.read();
        if (!events) break;
        last=Date.now();
        for (const event of events) {
          state.event(event);
          if (event.type!=='heartbeat') changed=true;
        }
      }
      if (state.ready && Date.now()-last>12000) {
        state.hold('The Claude Mod stopped responding. Continue in the terminal.');
        changed=true;
      }
      if (!tagged && state.ready) {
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
    }
  }
  const flags=['--model','haiku','--effort','low','--permission-mode','default',
    args.resume?'--resume':'--session-id',nativeId,'--plugin-dir',bridge.plugin];
  if (offline) flags.push('--no-chrome','--strict-mcp-config','--tools','Write,AskUserQuestion,Skill,Read,Edit,Bash');
  const env=offline ? {...process.env,TERM:'xterm-256color',COLORTERM:'truecolor'} : process.env;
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
