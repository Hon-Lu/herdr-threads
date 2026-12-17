// Claude owns the durable conversation. This file only remembers Timeline's
// rendering and turn identities (synthetic peer input can be absent in SDK history).
// No prompts are replayed to reconstruct context.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { replaceView } from './channel.mjs';
import { validate } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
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
async function claim(id) {
  const server = net.createServer(socket=>socket.destroy());
  const name = process.platform === 'win32' ? '\\\\.\\pipe\\herdr-timeline-'+id : '\0herdr-timeline-'+id;
  await new Promise((resolve,reject)=>{
    server.once('error',()=>reject(Error('This session is already open or unavailable')));
    server.listen({path:name,exclusive:true},resolve);
  });
  server.unref();
  return server;
}

export function listSaved(home,cwd,offline,remoteText=false) {
  const folder = base(home);
  if (!fs.existsSync(folder)) return [];
  const result=[];
  for (const name of fs.readdirSync(folder)) {
    if (!name.endsWith('.json') || !idPattern.test(name.slice(0,-5))) continue;
    try {
      const row = load(path.join(folder,name),name.slice(0,-5),cwd,offline,remoteText);
      result.push({id:row.id,at:row.at,turns:row.omitted+row.turns.length,phase:row.phase});
    } catch { /* Do not enumerate another project or malformed snapshots. */ }
  }
  return result.sort((a,b)=>b.at-a.at);
}

export async function savedConversation({home,cwd,data,resume,getSessionMessages}) {
  const remoteText = data.remoteText === true;
  const id = resume ?? randomUUID();
  check(typeof id === 'string' && idPattern.test(id), 'Use the complete saved session ID');
  const folder = base(home);
  const file = path.join(folder,id+'.json');
  const owner = await claim(id);
  const close = () => owner.close();
  try {
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    if (resume != null) {
      const row = load(file,id,cwd,data.offline,remoteText);
      check(row.phase === 'complete' && row.turns.length, 'Unconfirmed last turn. Automatic resume blocked.');
      const turns = row.turns.map(turn=>({...turn,restored:true}));
      check(turns.every(r=>['done','interrupted'].includes(r.status) &&
        !r.tools?.some(op=>['pending','running'].includes(op.status))), 'Unconfirmed saved operation');
      if (remoteText) check(turns.every(r=>r.tools == null && r.images == null),'Expected a text-only history');
      validate({...data,nativeId:id,turns,state:'idle'},data.address,data.pid);
      const imageDir = path.join(home,'data','timeline-terminal-chat','sdk').replaceAll('\\','/');
      for (const turn of turns) for (const image of turn.images ?? [])
        check(image.startsWith(imageDir+'/'+id+'-') && path.dirname(image).replaceAll('\\','/') === imageDir,'Untrusted picture path');
      const history = await getSessionMessages(id,{dir:cwd,includeSystemMessages:true});
      const messages = history.filter(m=>m.type==='user'||m.type==='assistant');
      const end = messages.at(-1);
      const last = turns.at(-1);
      check(last.status === 'done' && idPattern.test(last.finalId) && end &&
        end.session_id === id && end.uuid === last.finalId && end.type === 'assistant',
        'Claude history changed or is incomplete. Automatic resume blocked.');
      data.turns = turns;
      data.omitted = row.omitted;
      if (!remoteText && row.pages) {
        validate({...data,turns,nativeId:id,pages:row.pages,state:'idle'},data.address,data.pid);
        data.pages = row.pages;
      }
    }
    data.nativeId=id;
    function write(phase) {
      // Mark busy before handing input to Claude. A power loss cannot make a
      // partially executed operation look like a safely finished conversation.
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
      write(last?.status === 'done' && idPattern.test(last.finalId) ? 'complete' : 'unconfirmed');
    }
    return {id,close,start:()=>write('active'),finish};
  } catch (error) {
    close();
    throw error;
  }
}
