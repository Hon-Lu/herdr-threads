// Claude owns the durable conversation. This file only remembers Timeline's
// rendering and turn identities (synthetic peer input can be absent in SDK history).
// No prompts are replayed to reconstruct context.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { replaceView } from './channel.mjs';
import { validate, validatePages } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const base = home => path.join(home,'data','timeline-terminal-chat','sdk-history');
const pause = new Int32Array(new SharedArrayBuffer(4));

function check(condition, message) {
  if (!condition) throw Error(message);
}

function load(file, id, cwd, offline, remoteText) {
  const st = fs.lstatSync(file);
  check(st.isFile() && st.size <= 1000000, 'Invalid saved view');
  const row = JSON.parse(fs.readFileSync(file,'utf8'));
  check(row.version === 1 && row.id === id && row.cwd === cwd && row.offline === offline &&
    (row.remoteText ?? false) === remoteText &&
    Number.isSafeInteger(row.at) && Number.isSafeInteger(row.omitted) && row.omitted >= 0 &&
    Array.isArray(row.turns) && row.turns.length <= 120, 'Different project, transport, environment or snapshot version');
  return row;
}

// One writer per SDK ID, across terminal and App restarts. The OS releases
// the pipe on process loss, so a stale on-disk lock never needs to be stolen.
export async function claim(id) {
  check(typeof id === 'string' && idPattern.test(id), 'Use the complete session ID');
  const server = net.createServer(socket=>socket.destroy());
  const name = process.platform === 'win32' ? '\\\\.\\pipe\\herdr-timeline-'+id : '\0herdr-timeline-'+id;
  await new Promise((resolve,reject)=>{
    server.once('error',()=>reject(Error('This session is already open or unavailable')));
    server.listen({path:name,exclusive:true},resolve);
  });
  server.unref();
  return server;
}

export function listRemoteSaved(home,cwd,offline) {
  const folder = base(home);
  if (!fs.existsSync(folder)) return [];
  const result=[];
  for (const name of fs.readdirSync(folder)) {
    if (!name.endsWith('.json') || !idPattern.test(name.slice(0,-5))) continue;
    try {
      const row = load(path.join(folder,name),name.slice(0,-5),cwd,offline,true);
      result.push({id:row.id,at:row.at,turns:row.omitted+row.turns.length,phase:row.phase});
    } catch { /* Do not enumerate another project or malformed snapshots. */ }
  }
  return result.sort((a,b)=>b.at-a.at);
}

// The SDK scopes enumeration to the selected folder, including both CLI and
// programmatic conversations. No per-session transcript reads in the picker.
export async function nativeSessions(listSessions, cwd) {
  const rows = await listSessions({dir:cwd,includeWorktrees:false,includeProgrammatic:true});
  const result = new Map();
  for (const info of rows) {
    const id = info?.sessionId, at = info?.lastModified;
    if (info?.archived || typeof id !== 'string' || !idPattern.test(id) ||
        !Number.isSafeInteger(at) || at <= 0 || at >= 8640000000000000) continue;
    // Claude can encode different project paths into the same directory name.
    if (typeof info.cwd === 'string' && info.cwd && path.relative(cwd,info.cwd) !== '') continue;
    if (result.has(id) && result.get(id).at >= at) continue;
    const name = [info.customTitle,info.firstPrompt,info.summary].find(s => typeof s === 'string' && s.trim());
    const title = Array.from((name ?? '').slice(0,512).replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim()).slice(0,96).join('');
    result.set(id,{id,at,title,ready:true});
  }
  return [...result.values()].sort((a,b)=>b.at-a.at);
}

// Timeline can retain richer presentation details than the native history.
// Only reuse them when the latest assistant UUID still matches. The remote
// text-only transport continues to require its own confirmed, text-only view.
function cachedView(home,file,id,cwd,data,remoteText,history) {
  const row = load(file,id,cwd,data.offline,remoteText);
  check(row.phase === 'complete' && row.turns.length, 'Unconfirmed last turn. Automatic resume blocked.');
  const turns = row.turns.map(turn=>({...turn,restored:true}));
  check(turns.every(r=>['done','interrupted'].includes(r.status) &&
    !r.tools?.some(op=>['pending','running'].includes(op.status))), 'Unconfirmed saved operation');
  if (remoteText) check(turns.every(r=>r.tools == null && r.images == null),'Expected a text-only history');
  const end = history.findLast(m=>m.type==='user'||m.type==='assistant');
  const last = turns.at(-1);
  check(last.status === 'done' && idPattern.test(last.finalId) && end &&
    end.session_id === id && end.uuid === last.finalId && end.type === 'assistant',
    'Claude history changed or is incomplete. Automatic resume blocked.');
  const view = {turns,omitted:row.omitted};
  validate({...data,...view,nativeId:id,state:'idle'},data.address,data.pid);
  // The host retains immutable pages across remote saves. Only the current
  // window of turns is sent over SSH. A local reopen reads all saved pages.
  if (row.pages && !remoteText) {
    view.pages=row.pages;
    validatePages(view);
  }
  const imageDir = path.join(home,'data','timeline-terminal-chat','sdk').replaceAll('\\','/');
  for (const turn of turns) for (const image of turn.images ?? [])
    check(image.startsWith(imageDir+'/'+id+'-') && path.dirname(image).replaceAll('\\','/') === imageDir,'Untrusted picture path');
  for (const page of view.pages ?? [])
    check(fs.existsSync(path.join(imageDir,id+'-page-'+page.id+'.json')),'Missing cached page');
  return view;
}

export async function savedConversation({home,cwd,data,resume,getSessionMessages,listSessions}) {
  // V2 shares Claude's native project history with CLI and local SDK sessions
  // on the worker machine. Only the legacy text preview needs a strict cache.
  const remoteText = data.remoteText === true && !data.remoteV2;
  const id = resume ?? randomUUID();
  check(typeof id === 'string' && idPattern.test(id), 'Use the complete saved session ID');
  const folder = base(home);
  const file = path.join(folder,id+'.json');
  const owner = await claim(id);
  const close = () => owner.close();
  try {
    if (resume != null) {
      // Some SDK versions search other folders on an ID lookup. Recheck the
      // current project's native catalog, even for a direct --resume invocation.
      if (!remoteText) {
        const rows = await nativeSessions(listSessions,cwd);
        check(rows.some(r=>r.id===id),'Session unavailable in this folder');
      }
      const history = await getSessionMessages(id,{dir:cwd,includeSystemMessages:true});
      check(history.length && history.every(m => m.session_id === id), 'Missing or mismatched Claude history');
      try {
        Object.assign(data,cachedView(home,file,id,cwd,data,remoteText,history));
      } catch (error) {
        if (remoteText) throw error;
        const {projectHistory} = await import('./native-history.mjs');
        const turns = projectHistory(history,id);
        check(turns.length,'No readable Claude conversation');
        data.turns = turns;
        data.omitted = 0;
      }
    }
    data.nativeId=id;
    function write(phase) {
      fs.mkdirSync(folder,{recursive:true,mode:0o700});
      const row = {version:1,id,cwd,offline:data.offline,remoteText,at:Date.now(),phase,
        omitted:data.omitted,pages:data.pages,turns:data.turns};
      const body = JSON.stringify(row);
      check(Buffer.byteLength(body)<=1000000,'Saved view exceeds its limit');
      const tmp=file+'.'+randomUUID();
      try {
        fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600,flush:true});
        replaceView(()=>fs.renameSync(tmp,file),ms=>Atomics.wait(pause,0,0,ms));
      } catch (error) {
        try { fs.unlinkSync(tmp); } catch { /* no partial file */ }
        throw error;
      }
    }
    function finish() {
      const last = data.turns.at(-1);
      // A cancelled exchange can end with no assistant message. Never pass
      // it off as a checkpoint for the previous completed exchange.
      const complete = last?.status === 'done' && idPattern.test(last.finalId);
      if (remoteText) write(complete ? 'complete' : 'unconfirmed');
      else if (complete) {
        // A missing or unwritable view cache must never stop a native session.
        try { write('complete'); return true; } catch { /* the SDK owns persistence */ }
      }
    }
    return {id,close,start:()=>{ if (remoteText) write('active'); },finish};
  } catch (error) {
    close();
    throw error;
  }
}
