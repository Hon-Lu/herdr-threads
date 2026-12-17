import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { publication, replaceView, validText } from './channel.mjs';
import { sdkProcess, command, validate, readSDK, postSDK, projection, earlierSDK } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import { ledger } from '../../threads/mods/timeline-terminal-chat/ledger.js';
import { match } from './inbox.mjs';

const pid = 123, address = 't3';
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'threads-channel-'));
  const dir = path.join(home, 'data/timeline-terminal-chat');
  const ch = publication(home,address,true,pid);
  const io = {
    read: file => fs.promises.readFile(file, 'utf8'),
    write: (file, text, expected) => {
      assert.equal(expected,null);
      return fs.promises.writeFile(file,text,{flag:'wx'});
    }
  };
  ch.data.state = 'idle';
  ch.publish();
  const view = old => readSDK(io.read,dir,address,pid,old);
  const send = (data,req,current=()=>true) => postSDK(io,dir,data,req,current);
  t.after(() => {
    ch.close();
    const sdk = path.join(dir,'sdk');
    for (const name of fs.readdirSync(sdk)) fs.unlinkSync(path.join(sdk,name));
    for (const p of [sdk,dir,path.join(home,'data'),home]) fs.rmdirSync(p);
  });
  return {home,dir,ch,io,view,send};
}
const done = (text='one', role='user') => ({uuid:randomUUID(), text, role, answer:'OK', at:Date.now(), status:'done'});

test('the worker belongs to one local terminal and foreground process',() => {
  const k = {address,state:'live',report:{app:'timeline-sdk'},foreground:{pid,name:'node.EXE'}};
  assert.ok(sdkProcess(k));
  for (const patch of [{address:'dev/t3'},{address:'../t3'},{machine:'dev'},{state:'dead'},
    {status:{app:'claude-code'}},{foreground:{pid,name:'claude.exe'}},{foreground:{name:'node'}}])
    assert.ok(!sdkProcess({...k,...patch}));
});

test('an unchanged view reads only a heartbeat and stale heartbeats fail closed',async t => {
  const {dir,view,io} = fixture(t);
  const d = await view();
  let reads=0;
  const read = async p => {reads++;return io.read(p);};
  assert.equal(await readSDK(read,dir,address,pid,d),d);
  assert.equal(reads,1);
  const old = () => JSON.stringify({session:d.session,at:Date.now()-17000,revision:d.revision});
  await assert.rejects(readSDK(old,dir,address,pid,d));
});

test('relaunch with the same PID cannot accept the previous session or write after switching tabs',async t => {
  const {ch,view,send,home} = fixture(t);
  const d = await view(), req = command(d,false,'hello');
  await assert.rejects(send(d,req,()=>false));
  const next = publication(home,address,true,pid);
  next.data.state = 'idle';
  next.publish();
  await assert.rejects(send(d,req));
  assert.equal(next.consume(),undefined);
  assert.equal(ch.consume(),undefined);
});

test('competing app windows have only one command slot and polling cannot cause a replay',async t => {
  const {ch,view,send} = fixture(t);
  const d = await view();
  const req = command(d,false,'exactly once');
  const both = await Promise.allSettled([send(d,req),send(d,command(d,false,'racing'))]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(ch.consume());
  ch.publish();
  assert.equal(ch.consume(),undefined);
  await assert.rejects(send(d,req));
  assert.equal(ch.consume(),undefined);
});

test('a stale or misaddressed command cannot run',async t => {
  const {ch,view,send,io} = fixture(t);
  const d = await view();
  const req = command(d,false,'one');
  req.at -= 30000;
  await send(d,req);
  assert.equal(ch.consume(),null);
  assert.equal(ch.data.receipt.accepted,false);
  assert.equal(ch.data.sequence,1);
  ch.publish();
  const fresh = await view();
  const write = io.write;
  io.write=(file,raw,x)=>write(file,JSON.stringify({...JSON.parse(raw),pid:999}),x);
  await send(fresh,command(fresh,false,'two'));
  assert.equal(ch.consume(),null);
});

test('interrupt only targets the exact in-flight message, never its successor',async t => {
  const {ch,view,send} = fixture(t);
  ch.data.state='working';
  const first={...done(),status:'running'};
  ch.data.turns.push(first);ch.publish();
  const d=await view(), stop=command(d,true);
  assert.equal(command(d,false,'too early'),null);
  assert.equal(stop.uuid,first.uuid);
  first.status='done';
  ch.data.turns.push({...done(),status:'running'});ch.publish();
  await assert.rejects(send(d,stop));
  assert.equal(ch.consume(),undefined);
});

test('projection uses explicit roles and stable IDs even with identical text and CLI-shaped fragments',() => {
  const user=done('<hc>hello</hc>'), second=done(user.text), report=done('/model','peer');
  const d={turns:[user,second,report]};
  const {rows,history}=projection(d);
  assert.deepEqual(history,[user.text,user.text]);
  assert.deepEqual(rows.map(r=>r.kind),['user','reply','user','reply','hc','reply']);
  assert.equal(ledger(rows).at(-1).turnKey,second.uuid);
  assert.equal(ledger(rows,{folded:new Set([second.uuid])}).length,3);
  assert.equal(new Set(rows.map(r=>r.key)).size,6);
  assert.ok(!match({session_id:'s',user_message_uuid:user.uuid},'s',second));
});

test('malformed views and contradictory statuses cannot be rendered',async t => {
  const {view} = fixture(t);
  const d=await view(), turn=done();
  for (const x of [{pid:0},{address:'r/t3'},{session:'../other'},{v:2},{state:'working'},
    {turns:[turn,turn]},{turns:[{...turn,role:'admin'}]},{turns:[{...turn,status:'running'}]}])
    assert.throws(()=>validate({...d,...x},address,pid));
});

test('long text and repeated reads stay bounded and never mutate an older snapshot',async t => {
  const {ch,view}=fixture(t);
  const d=await view();
  for(let i=0;i<150;i++) ch.data.turns.push(done('中'.repeat(8192)));
  ch.publish();
  const next=await view(d);
  assert.equal(d.turns.length,0);
  assert.equal(next.turns.length+next.omitted,150);
  assert.ok(Buffer.byteLength(JSON.stringify(next))<=800000);
  assert.ok(validText('a\nb'));
  for (const value of ['  ', 'a\0', '\x1b]7501;', 'x'.repeat(8193)]) assert.ok(!validText(value));
});

test('Windows sharing violations retry only the filesystem operation and stop after a short bound',()=>{
  const sleeps = [], locked = Object.assign(new Error('busy'),{code:'EPERM'});
  let writes = 0;
  replaceView(()=>{ if (++writes < 3) throw locked; },ms=>sleeps.push(ms),true);
  assert.deepEqual(sleeps,[1,2]);
  assert.equal(writes,3);
  let total = 0;
  assert.throws(()=>replaceView(()=>{throw locked;},ms=>total+=ms,true),locked);
  assert.equal(total,63);
  assert.throws(()=>replaceView(()=>{throw locked;},assert.fail,false),locked);
  assert.throws(()=>replaceView(()=>{throw new Error('no disk space');},assert.fail,true),/disk space/);
});

test('a transient open conflict can only retry a local read',async t=>{
  const {dir,io,view,send,ch}=fixture(t);
  let n=0;
  const flaky = file => {
    n++;
    if (n===1 || n===3) throw Error('EBUSY');
    return io.read(file);
  };
  const d=await readSDK(flaky,dir,address,pid);
  assert.equal(n,4);
  await send(d,command(d,false,'hello'));
  assert.equal(ch.consume().text,'hello');
  assert.equal(ch.consume(),undefined);
  let failed=0;
  await assert.rejects(readSDK(()=>{failed++;throw Error('blocked');},dir,address,pid));
  assert.equal(failed,3);
});

test('receipts retain the last 32 command outcomes without retaining prompts',async t=>{
  const {ch,view,send}=fixture(t);
  const expected=[];
  let d=await view();
  for(let i=1;i<=35;i++) {
    const req=command(d,false,'private prompt '+i);
    await send(d,req);
    assert.equal(ch.consume().id,req.id);
    const outcome=i%2 ? {accepted:true,uuid:randomUUID()} : {accepted:false};
    Object.assign(ch.data.receipt,outcome);
    expected.push({id:req.id,sequence:i,...outcome});
    ch.publish();
    d=await view(d);
  }
  assert.deepEqual(d.receipts,expected.slice(-32));
  assert.deepEqual(d.receipt,d.receipts.at(-1));
});

test('earlier Timeline pages preserve 1,042 complete local turns without resending or rereading unchanged rows',async t=>{
  const {ch,io,view,dir}=fixture(t);
  for(let i=0;i<1042;i++) {
    ch.data.turns.push(done('turn '+i));
    if (i%50===0) ch.publish();
  }
  ch.publish();
  const d=await view();
  assert.ok(d.turns.length<=120);
  const first=await earlierSDK(io.read,dir,d);
  const history=projection(d,first);
  assert.deepEqual(history.history,Array.from({length:1042},(_,i)=>'turn '+i));
  assert.equal(history.rows.length,2084);
  assert.equal(ch.data.sequence,0);
  let reads=0;
  const next=await earlierSDK(()=>{reads++;throw Error('unavailable');},dir,d,first.loaded);
  assert.equal(reads,0);
  assert.equal(next.omitted,0);
  const missing=await earlierSDK(()=>{throw Error('file removed');},dir,d);
  assert.equal(missing.omitted,d.omitted);
  assert.equal(projection(d,missing).history.at(-1),'turn 1041');
  assert.throws(()=>validate({...d,pages:[{...d.pages.at(-1),id:'../other'}]},address,pid));
  assert.throws(()=>validate({...d,remoteText:true},address,pid));
});

test('a read-only native resume pages all 1,042 turns once and cleans up on close',async t=>{
  const {ch,io,view,dir}=fixture(t);
  ch.data.nativeId=randomUUID();
  ch.data.turns=Array.from({length:1042},(_,i)=>done('turn '+i));
  ch.publish();
  const d=await view(), first=await earlierSDK(io.read,dir,d);
  assert.equal(first.omitted,0);
  assert.deepEqual(projection(d,first).history,Array.from({length:1042},(_,i)=>'turn '+i));
  assert.equal(d.sequence,0);
  assert.ok(d.pages.length>0);
  ch.close();
  assert.deepEqual(fs.readdirSync(path.join(dir,'sdk')),[]);
});

test('remote views stay bounded while 1,042 complete turns survive reopening on the worker host',async t=>{
  const {ch,io,view,dir}=fixture(t);
  Object.assign(ch.data,{remoteText:true,remoteV2:true,nativeId:randomUUID()});
  ch.data.turns=Array.from({length:1042},(_,i)=>done('turn '+i));
  ch.publish();
  const remote=await view();
  assert.equal(remote.pages,undefined);
  assert.ok(remote.turns.length<=120 && remote.turns.length+remote.omitted===1042);
  assert.ok(ch.data.pages.length>0);
  ch.retainPages();
  ch.close();
  const local={...ch.data,remoteText:false,remoteV2:undefined};
  const first=await earlierSDK(io.read,dir,validate(local,address,pid));
  assert.deepEqual(projection(local,first).history,Array.from({length:1042},(_,i)=>'turn '+i));
  assert.equal(local.sequence,0);
});

test('committing a saved view retains only its own pages',t=>{
  const {ch,dir}=fixture(t);
  ch.data.nativeId=randomUUID();
  ch.data.turns=Array.from({length:170},()=>done());
  ch.publish();
  const committed=ch.data.pages.map(p=>ch.data.nativeId+'-page-'+p.id+'.json');
  ch.retainPages();
  ch.data.turns.push(...Array.from({length:50},()=>done()));
  ch.publish();
  assert.ok(ch.data.pages.length>committed.length);
  ch.close();
  assert.deepEqual(fs.readdirSync(path.join(dir,'sdk')).sort(),committed.sort());
});
