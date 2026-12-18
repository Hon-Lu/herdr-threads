import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as sdk from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import { prependDraft } from '../../threads/mods/timeline-terminal-chat/sent.js';
import { waitKey } from '../../threads/mods/timeline-terminal-chat/native-panel.js';
import { pendingTurns } from './pending.mjs';

// Exercise the real controller and composer recovery with a deterministic App mailbox.
function load(file, host, result) {
  const src = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/' + file, import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace('export default class', 'class').replace(/^export /gm, '');
  return new Function(...Object.keys(host), src + '\nreturn ' + result)(...Object.values(host));
}
const Console = load('main.js', {View:class {}, waitKey, prependDraft}, 'TimelineTerminalChat');

function fixture(remoteError) {
  const data = {v:1, session:randomUUID(), address:'t3', pid:35, offline:true, revision:1, sequence:0,
    state:'idle', turns:[], receipt:null};
  const queue = pendingTurns(data);
  const writes = [], tasks = [];
  const read = async file => JSON.stringify(file.endsWith('.head')
    ? {session:data.session,revision:data.revision,at:Date.now()} : data);
  const write = async (_file,text) => writes.push(JSON.parse(text));
  const {stepSDK,dispatchSDK} = load('sdk-controller.js', {...sdk,readTextFile:read,writeTextFile:write,
    unlink:async()=>{},exec:async()=>{},readRemoteSDK:async()=>structuredClone(data),
    postRemoteSDK:async(io,dir,machine,address,source,wire,ready,starting)=>{
      assert.equal(source.remoteMachine,machine);
      starting();
      writes.push(wire);
      throw remoteError;
    }},
    '{stepSDK,dispatchSDK}');
  const view = Object.assign(new Console(), {
    sessionKey:data.session, sourceReady:()=>true, currentTarget:()=>()=>true,
    images:[], draft:'', focusInput(){}, text(){return this.draft;},
    setText(text,cx,images){this.draft=text; this.images=images;},
  });
  const cx = {notify(){},spawn(fn){tasks.push(fn(cx));}};
  return {
    data,queue,view,writes,read,write,
    bind(){view.sdkData=structuredClone(data);},
    submit(options){dispatchSDK(view,cx,'dir',options);},
    async flush(){await Promise.all(tasks);},
    async acknowledge(accepted){
      data.receipt={id:writes.at(-1).id,accepted};
      data.sequence++;
      await this.poll();
    },
    async poll(){
      data.revision++;
      await stepSDK(view,cx,'dir',view.addr ?? data.address,data.pid,()=>true);
    },
  };
}
function checkDraft(view) {
  assert.equal(view.text(),'earlier\nlater [Image 1]');
  assert.deepEqual(view.images,['image.png']);
  assert.equal(view.sending,false);
}

test('a replacement SDK process never inherits the previous conversation or draft during an outage', async()=>{
  for (const machine of [null,'office']) {
    const {view,data} = fixture();
    const address = machine ? machine + '/t3' : 't3';
    const unavailable = async()=>{throw Error('Missing snapshot');};
    const {stepSDK} = load('sdk-controller.js', {readTextFile: unavailable,readSDK: unavailable,readRemoteSDK: unavailable}, '{stepSDK}');
    const cx = {notify(){}};
    const cleared = [];
    view.machine=machine;
    view.sdkData={...data,remoteMachine:machine};
    view.bindSource=(addr,session,issue)=>cleared.push([addr,session,issue]);
    await stepSDK(view,cx,'dir',address,data.pid,()=>true);
    assert.equal(view.readError,'SDK worker unavailable');
    assert.equal(cleared.length,0);
    await stepSDK(view,cx,'dir',address,data.pid+1,()=>false);
    assert.equal(cleared.length,0);
    await stepSDK(view,cx,'dir',address,data.pid+1,()=>true);
    assert.equal(cleared.length,1);
    assert.deepEqual(cleared[0].slice(0,2),[address,null]);
    assert.ok(cleared[0][2]);
  }
});

test('only a local refusal restores the remote draft immediately. Lost delivery waits for a matching receipt',async()=>{
  for (const beforeCore of [true,false]) {
    const f=fixture(Object.assign(Error('unavailable'),{beforeCore}));
    const {view,data}=f;
    view.machine=data.remoteMachine='office';
    view.addr='office/'+data.address;
    f.bind();
    f.submit({text:'earlier'});
    view.setText('later [Image 1]',null,['image.png']);
    await f.flush();
    assert.equal(f.writes.length,1);
    if (beforeCore) {
      checkDraft(view);
      assert.match(view.note,/Not sent/);
    } else {
      assert.equal(view.sending,true);
      assert.equal(view.text(),'later [Image 1]');
      assert.match(view.note,/Checking remote/);
      data.receipts=[{id:f.writes[0].id,sequence:1,accepted:true}];
      data.sequence=1;
      await f.poll();
      assert.equal(view.sending,false);
      assert.equal(view.text(),'later [Image 1]');
      assert.equal(view.note,null);
    }
    assert.equal(f.writes.length,1);
  }
});

test('a queued message rejected as the active turn ends survives alongside newer input',async()=>{
  const f=fixture(), {data,view}=f;
  data.state='working';
  data.turns.push({uuid:randomUUID(),role:'user',text:'first',answer:'',at:0,status:'running'});
  f.bind();
  f.submit({text:'earlier'});
  view.setText('later [Image 1]',null,['image.png']);
  await f.flush();
  assert.equal(f.writes[0].type,'queue');
  data.turns[0].status=data.state='done';
  await f.acknowledge(false);
  checkDraft(view);
});

test('Escape before writing or losing the race to another sender preserves both drafts',async()=>{
  for(const cancel of [true,false]){
    const f=fixture(), {data,view}=f;
    f.bind();
    if(!cancel){data.revision++;data.sequence++;}
    f.submit({text:'earlier'});
    view.setText('later [Image 1]',null,['image.png']);
    if(cancel) f.submit({stop:true});
    await f.flush();
    assert.equal(f.writes.length,0);
    checkDraft(view);
  }
});

test('a locked worker permits recovering unsent items but never starts another turn',async()=>{
  const f=fixture(), {view,data}=f;
  const item={uuid:randomUUID(),at:1,text:'earlier'};
  data.queue.push(item);
  data.locked=data.queuePaused=true;
  data.state='error';
  f.bind();
  view.setText('later [Image 1]',null,['image.png']);
  f.submit({action:'resume',item});
  f.submit({text:'another'});
  f.submit({action:'restore',item});
  await f.flush();
  assert.deepEqual(f.writes.map(r=>r.type),['remove']);
  const request=f.writes[0];
  assert.equal(request.uuid,item.uuid);
  assert.equal(request.restore,undefined);
  for(const type of ['resume','queue','send','decide','stop']) {
    await assert.rejects(sdk.postSDK(f,'dir',view.sdkData,{...request,type},()=>true));
  }
  assert.equal(f.writes.length,1);
  data.receipt={accepted:false};
  assert.ok(f.queue.remove(request));
  await f.acknowledge(true);
  checkDraft(view);
  assert.equal(data.queue.length,0);
  assert.equal(f.queue.next(),null);
});

test('a later command in another window does not lose an earlier return-to-draft receipt',async()=>{
  const f=fixture(), {data,view}=f;
  const item={uuid:randomUUID(),at:1,text:'earlier'};
  data.queue.push(item);
  data.queuePaused=true;
  f.bind();
  view.setText('later [Image 1]',null,['image.png']);
  f.submit({action:'restore',item});
  await f.flush();
  const {id,sequence}=f.writes[0];
  data.queue.shift();
  data.queuePaused=false;
  data.sequence=sequence+1;
  data.receipt={id:'other-window',sequence:data.sequence,accepted:false};
  data.receipts=[{id,sequence,accepted:true},data.receipt];
  await f.poll();
  checkDraft(view);
});

test('an accepted receipt with the right ID at a different sequence cannot claim a message',async()=>{
  const f=fixture(), {data,view}=f;
  f.bind();
  f.submit({text:'earlier'});
  await f.flush();
  const {id,sequence}=f.writes[0];
  data.sequence=sequence+1;
  data.receipt={id,sequence:data.sequence,accepted:true};
  data.receipts=[{id:'other-window',sequence,accepted:true},data.receipt];
  await f.poll();
  assert.equal(view.text(),'earlier');
  assert.match(view.note,/No matching receipt/);
});

test('reopening an unchanged SDK session paints history even when binding invalidates the polling generation', async()=>{
  const {view,data}=fixture();
  let generation=1;
  data.turns=[{uuid:randomUUID(),role:'user',text:'before restart',answer:'still here',status:'done',at:1}];
  data.state='done';
  view.sdkData=null;
  view.bindSource=()=>{ generation++; };
  const {stepSDK}=load('sdk-controller.js',{...sdk,readTextFile:async()=>'',readSDK:async()=>data},'{stepSDK}');
  await stepSDK(view,{notify(){}},'dir',data.address,data.pid,()=>generation===1);
  assert.equal(generation,2);
  assert.deepEqual(view.rows.map(r=>r.text),['before restart','still here']);
});

test('a turn that ends before a queue write restores the input and reports an unsent action',async()=>{
  const f=fixture(), {data,view}=f;
  data.state='working';
  data.turns.push({uuid:randomUUID(),role:'user',text:'current',answer:'',at:0,status:'running'});
  f.bind();
  data.turns[0].status=data.state='done';
  data.revision++;
  f.submit({text:'earlier'});
  view.setText('later [Image 1]',null,['image.png']);
  await f.flush();
  assert.equal(f.writes.length,0);
  checkDraft(view);
  assert.match(view.note,/Not queued/);
  await f.poll();
  assert.equal(f.writes.length,0);
});
