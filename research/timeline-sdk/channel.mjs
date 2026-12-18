// One local worker, one immutable command slot per sequence. The PTY is never this channel.
// The mailbox is private to the trusted OS account. Remote commands must
// be opened by the worker before processing, including any scoped decision.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// On Windows an open reader can temporarily deny FILE_SHARE_DELETE. Retain the old
// complete file and retry only the same rename. Never replay a request or provider call.
export function replaceView(rename, pause, windows = process.platform === 'win32') {
  for (let delay = 1;; delay *= 2) {
    try { return rename(); }
    catch (error) {
      if (!windows || delay > 32 || !['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
      pause(delay);
    }
  }
}
const wait = new Int32Array(new SharedArrayBuffer(4));
const pause = ms => Atomics.wait(wait, 0, 0, ms);

export const maxInput = 8192;
export const validText = text => typeof text === 'string' && text.length <= maxInput && text.trim() &&
  !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text);

export function publication(home, address, offline, pid = process.pid) {
  if (!path.isAbsolute(home) || !/^t[a-z0-9]+$/.test(address) || !Number.isSafeInteger(pid) || pid <= 0)
    throw Error('Invalid local target');
  const dir = path.join(home, 'data', 'timeline-terminal-chat', 'sdk');
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  const stem = path.join(dir, address + '-' + pid);
  const session = randomUUID();
  const data = { v:1, address, pid, session, offline, revision:0, sequence:0,
    state:'boot', turns:[], omitted:0, receipt:null, receipts:[] };
  const slot = () => stem + '-' + session + '-' + (data.sequence + 1) + '.request';
  function write(suffix, text) {
    const temp = stem + '.' + randomUUID();
    fs.writeFileSync(temp, text, {flag:'wx', mode:0o600});
    try { replaceView(() => fs.renameSync(temp, stem + suffix), pause); }
    catch (error) { fs.unlinkSync(temp); throw error; }
  }
  function heartbeat() {
    write('.head', JSON.stringify({session, revision:data.revision, at:Date.now()}));
  }
  const temporary = new Set();
  function archive(turns, omitted) {
    // Keep saved SDK pages on the worker for a later local reopen. Never
    // ask a remote client to read the unbounded archive during a reconnect.
    if (data.remoteText && (!data.remoteV2 || !data.nativeId)) return;
    const owner=data.nativeId ?? session;
    const files=data.pages ??= [];
    // Every immutable page fits in one Herdr read, including when a long
    // Unicode message accounts for most of the budget. Never archive live work.
    let cursor=0;
    while (cursor<turns.length) {
      const batch=[];
      let bytes=0;
      while (cursor<turns.length && batch.length<32) {
        const next=Buffer.byteLength(JSON.stringify(turns[cursor]))+1;
        if (batch.length && bytes+next>450000) break;
        bytes+=next;
        batch.push(turns[cursor++]);
      }
      const id=randomUUID();
      const file=path.join(dir,owner+'-page-'+id+'.json');
      const body=JSON.stringify({owner,id,offset:omitted,turns:batch});
      if (Buffer.byteLength(body)>950000) throw Error('Oversized history page');
      fs.writeFileSync(file,body,{flag:'wx',mode:0o600});
      temporary.add(file);
      files.push({id,offset:omitted,count:batch.length,bytes:Buffer.byteLength(body)});
      if (files.length>256) files.shift();
      omitted+=batch.length;
    }
  }
  // Only pages referenced by a successfully written cache should outlive this
  // worker. Merely opening a native CLI session must not leave a second copy.
  function retainPages() {
    if (!data.nativeId) return;
    for (const page of data.pages ?? [])
      temporary.delete(path.join(dir,data.nativeId+'-page-'+page.id+'.json'));
  }
  // Share only a bounded page index. Native Timeline fetches these immutable
  // files separately, so reopening a long chat never inflates the hot window.
  const snapshot = () => JSON.stringify(data.remoteText && data.pages && data.harness!=='cli'
    ? {...data,pages:undefined} : data);
  function publish() {
    data.revision++;
    function trim(count) {
      archive(data.turns.splice(0,count),data.omitted);
      data.omitted+=count;
    }
    // A native resume may bring thousands of turns at once. Move the older
    // turns out before serializing the hot view, then bound the remaining bytes.
    if (data.turns.length>120) trim(Math.ceil((data.turns.length-120)/24)*24);
    let body = snapshot();
    while (data.turns.length > 1 && Buffer.byteLength(body) > 800000) {
      trim(Math.min(24,data.turns.length-1));
      body = snapshot();
    }
    if (Buffer.byteLength(body) > 900000) throw Error('Oversized view');
    write('.json', body);
    heartbeat();
  }
  function consume() {
    const file = slot();
    if (!fs.existsSync(file)) return;
    let request;
    try {
      const st = fs.lstatSync(file);
      if (st.isFile() && st.size <= (data.remoteV2 && data.pictures ? 7600000 : 65536)) request = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* Incomplete or malformed requests fail closed. */ }
    replaceView(() => fs.unlinkSync(file), pause);
    data.sequence++;
    const ok = request && request.session === session && request.sequence === data.sequence &&
      request.pid === pid && request.address === address && Number.isSafeInteger(request.at) &&
      Math.abs(Date.now() - request.at) <= 15000 && typeof request.id === 'string' && /^[a-z0-9-]{12,100}$/.test(request.id);
    // A hidden window can miss several commands. Retain only their outcomes.
    // The handler fills this same object before publishing the next snapshot.
    data.receipt = { id:ok ? request.id : null, sequence:data.sequence, accepted:false };
    data.receipts.push(data.receipt);
    if (data.receipts.length > 32) data.receipts.shift();
    return ok ? request : null;
  }
  function close() {
    for (const file of [stem+'.head', stem+'.json', slot(), ...temporary]) {
      try { fs.unlinkSync(file); } catch { /* May already be gone. */ }
    }
  }
  return { data, publish, heartbeat, consume, retainPages, close };
}
