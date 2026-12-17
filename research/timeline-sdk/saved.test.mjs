import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listSaved, savedConversation } from './saved.mjs';

function lab(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'threads-checkpoint-'));
  const cwd = path.join(home,'project');
  const folder = path.join(home,'data','timeline-terminal-chat','sdk-history');
  const fresh = () => ({v:1,session:randomUUID(),pid:444,address:'t1',offline:true,
    revision:0,sequence:0,omitted:0,turns:[],queue:[],queuePaused:false});
  const data = fresh();
  const turn = {role:'user',at:Date.now(),status:'done',text:'first',answer:'OK',uuid:randomUUID(),finalId:randomUUID()};
  const handles = new Set();
  async function open(opts={}) {
    const owner = await savedConversation({home,cwd,data,...opts});
    handles.add(owner);
    return {...owner,close:()=>{handles.delete(owner);owner.close();}};
  }
  t.after(()=>{
    for (const handle of handles) handle.close();
    if (fs.existsSync(folder)) {
      for (const name of fs.readdirSync(folder)) fs.unlinkSync(path.join(folder,name));
      for (const dir of [folder,path.dirname(folder),path.join(home,'data')]) fs.rmdirSync(dir);
    }
    fs.rmdirSync(home);
  });
  return {data,home,cwd,turn,open,fresh,list:()=>listSaved(home,cwd,true)};
}

test('only the project that owns the saved view can enumerate it, without prompts',async t=>{
  const {open,home,cwd,turn,list,data} = lab(t);
  const first = await open();
  assert.deepEqual(list(),[]);
  first.start();
  assert.equal(list()[0].phase,'active');
  data.turns.push(turn);
  first.finish();
  const [row] = list();
  assert.deepEqual(row,{id:first.id,turns:1,phase:'complete',at:row.at});
  assert.deepEqual(listSaved(home,cwd,false),[]);
  assert.deepEqual(listSaved(home,cwd+'2',true),[]);
  await assert.rejects(open({resume:first.id}),/already open/);
  first.close();
  await assert.rejects(open({resume:first.id,cwd:cwd+'2'}),/Different project/);
  await assert.rejects(open({resume:'../'+first.id}),/complete saved/);
});

test('reopening after an interruption cannot silently recover a preceding turn or an incomplete result',async t=>{
  const {open,fresh,turn,list,data} = lab(t);
  const check = () => {throw Error('unexpected provider call');};
  const owner = await open();
  owner.start();
  data.turns.push({...turn,status:'interrupted'});
  owner.finish();
  assert.equal(list()[0].phase,'unconfirmed');
  owner.close();
  await assert.rejects(open({resume:owner.id,data:fresh(),getSessionMessages:check}),/Unconfirmed/);
  const newer = await open();
  data.turns.push({...turn,uuid:randomUUID(),finalId:undefined});
  newer.finish();
  newer.close();
  await assert.rejects(open({resume:newer.id,data:fresh(),getSessionMessages:check}),/Unconfirmed/);
});

test('only a matching final assistant entry can reopen a view, under a fresh command identity',async t=>{
  const {open,fresh,turn,data,cwd} = lab(t);
  const first = await open();
  first.start();
  data.turns.push(turn);
  first.finish();
  first.close();
  const resume = first.id;
  const tail = {type:'assistant',uuid:turn.finalId,session_id:resume};
  for (const wrong of [[],[{...tail,uuid:randomUUID()}],[{...tail,session_id:randomUUID()}],[tail,{...tail,type:'user'}]]) {
    const current = fresh();
    await assert.rejects(open({resume,data:current,getSessionMessages:async()=>wrong}),/history changed/);
    assert.deepEqual(current.turns,[]);
  }
  const current = fresh();
  const second = await open({resume,data:current,getSessionMessages:async(id,options)=>{
    assert.equal(id,resume);
    assert.equal(options.dir,cwd);
    return [tail];
  }});
  assert.equal(second.id,resume);
  assert.notEqual(current.session,data.session);
  assert.deepEqual(current.turns,[{...turn,restored:true}]);
  assert.deepEqual(current.queue,[]);
  assert.equal(current.approval,undefined);
  second.start();
  second.close();
  await assert.rejects(open({resume,data:fresh()}),/Unconfirmed/);
});

test('local and remote histories in the same project stay separate and cannot inherit a public key',async t=>{
  const {open,fresh,home,cwd,turn} = lab(t);
  for (const remoteText of [true,false]) {
    const data = {...fresh(),remoteText,remoteKey:'old'};
    const first=await open({data});
    first.start();
    data.turns.push(turn);
    first.finish();
    first.close();
    const resume=first.id;
    assert.ok(listSaved(home,cwd,true,remoteText).some(row=>row.id===resume));
    assert.ok(!listSaved(home,cwd,true,!remoteText).some(row=>row.id===resume));
    await assert.rejects(open({resume,data:{...fresh(),remoteText:!remoteText}}),/transport/);
    const next={...fresh(),remoteText,remoteKey:'new'};
    const owner=await open({resume,data:next,getSessionMessages:async()=>[
      {type:'assistant',session_id:resume,uuid:turn.finalId}]});
    assert.equal(next.remoteKey,'new');
    assert.equal(next.turns[0].uuid,turn.uuid);
    owner.close();
  }
});
