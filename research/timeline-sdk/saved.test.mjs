import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listRemoteSaved, nativeSessions, savedConversation } from './saved.mjs';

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
  return {data,home,cwd,turn,open,fresh,folder};
}

const catalog = id => async () => [{sessionId:id,lastModified:5}];
const message = (id,type,text,uuid=randomUUID()) => ({
  type,uuid,session_id:id,message:{role:type,content:text}
});

test('native picker includes CLI and SDK entries directly in this folder, with stable labels',async()=>{
  const id = randomUUID(), other = randomUUID(), invisible = randomUUID();
  const rows = await nativeSessions(async opts=>{
    assert.deepEqual(opts,{dir:'proj',includeWorktrees:false,includeProgrammatic:true});
    return [
      {sessionId:id,cwd:path.resolve('proj'),firstPrompt:'first',summary:'changed',lastModified:9},
      {sessionId:randomUUID(),cwd:path.resolve('another'),lastModified:17},
      {sessionId:other,firstPrompt:'draft',customTitle:' A\x00test\u202e ',lastModified:10},
      {sessionId:invisible,lastModified:11,archived:true},
      {sessionId:other,lastModified:4},{sessionId:'--bad',lastModified:7},
      {sessionId:randomUUID(),lastModified:-5},
    ];
  },'proj');
  assert.deepEqual(rows,[{id:other,at:10,title:'A test',ready:true},{id,at:9,title:'first',ready:true}]);
});

test('resume a native session without a Timeline cache and reject a second writer',async t=>{
  const {open,fresh,cwd,data} = lab(t);
  const resume=randomUUID(),history=[message(resume,'user','first'), message(resume,'assistant','OK')];
  const options = {resume,listSessions:catalog(resume),getSessionMessages:async(id,opts)=>{
    assert.equal(id,resume);
    assert.deepEqual(opts,{dir:cwd,includeSystemMessages:true});
    return history;
  }};
  const owner=await open(options);
  assert.equal(owner.id,resume);
  assert.equal(data.turns[0].answer,'OK');
  assert.equal(data.turns[0].restored,true);
  await assert.rejects(open({...options,data:fresh()}),/already open/);
  owner.close();
  await assert.rejects(open({...options,data:fresh(),listSessions:async()=>[]}),/unavailable/);
  for (const list of [[], [message(randomUUID(),'user','different')]]) {
    await assert.rejects(open({...options,data:fresh(),getSessionMessages:async()=>list}),/mismatched/);
  }
  await assert.rejects(open({resume:'../'+resume}),/complete saved/);
});

test('a matching cache can decorate native history but a stale or corrupt cache never gates it',async t=>{
  const {open,fresh,turn,data,folder} = lab(t);
  const owner=await open();
  const resume = owner.id;
  owner.start();
  assert.equal(fs.existsSync(folder),false);
  data.turns.push(turn);
  owner.finish();
  owner.close();
  const history=[message(resume,'user','first',turn.uuid),message(resume,'assistant','OK',turn.finalId)];
  const options = {resume,listSessions:catalog(resume),getSessionMessages:async()=>history};
  const same=fresh();
  (await open({...options,data:same})).close();
  assert.deepEqual(same.turns,[{...turn,restored:true}]);
  assert.notEqual(same.session,data.session);
  history.push(message(resume,'user','from CLI'),message(resume,'assistant','recent'));
  for (const corrupt of [false,true]) {
    if (corrupt) fs.writeFileSync(path.join(folder,resume+'.json'),'{');
    const current = fresh();
    (await open({...options,data:current})).close();
    assert.deepEqual(current.turns.map(t=>t.answer),['OK','recent']);
    assert.equal(current.approval,undefined);
    assert.deepEqual(current.queue,[]);
  }
});

test('a remote save retains local archive pages and rejects malformed page or image paths',async t=>{
  const {open,fresh,turn,data,folder,home}=lab(t);
  const history=path.join(home,'data','timeline-terminal-chat','sdk');
  const page={id:randomUUID(),offset:0,count:2,bytes:10};
  fs.mkdirSync(history,{recursive:true});
  const owner=await open();
  const resume=owner.id;
  const file=path.join(history,resume+'-page-'+page.id+'.json');
  const snapshot=path.join(folder,resume+'.json');
  try {
    fs.writeFileSync(file,'{}');
    Object.assign(data,{pages:[page],omitted:2,turns:[turn]});
    assert.ok(owner.finish());
    owner.close();
    const opts={resume,listSessions:catalog(resume),getSessionMessages:async()=>[
      message(resume,'user','native history',turn.uuid),message(resume,'assistant','OK',turn.finalId)
    ]};
    const remote={...fresh(),remoteText:true,remoteV2:true,pictures:true};
    const next=await open({...opts,data:remote});
    assert.deepEqual(remote.pages,[page]);
    assert.ok(next.finish());
    next.close();
    const local=fresh();
    (await open({...opts,data:local})).close();
    assert.deepEqual(local.pages,[page]);
    assert.equal(local.turns[0].text,turn.text);
    const row=JSON.parse(fs.readFileSync(snapshot,'utf8'));
    const image=history.replaceAll('\\','/')+'/'+resume+'-file/../../sdk/'+resume+'-'+randomUUID()+'-0.png';
    for (const bad of [{pages:[{...page,id:'../wrong'}]},{turns:[{...turn,text:'[Image 1]',images:[image]}]}]) {
      fs.writeFileSync(snapshot,JSON.stringify({...row,...bad}));
      const safe={...fresh(),remoteText:true,remoteV2:true,pictures:true};
      (await open({...opts,data:safe})).close();
      assert.equal(safe.turns[0].text,'native history');
      assert.equal(safe.pages,undefined);
    }
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(history);
  }
});

test('a local interrupted session is historical only, remote text still needs a checkpoint',async t=>{
  const {open,fresh,turn,data,home,cwd} = lab(t);
  const resume=randomUUID();
  const history=[message(resume,'user','pending')];
  const owner = await open({resume,listSessions:catalog(resume),getSessionMessages:async()=>history});
  assert.equal(data.turns[0].status,'unknown');
  assert.equal(data.turns[0].restored,true);
  owner.close();
  const remote={...fresh(),remoteText:true};
  const other=await open({data:remote});
  other.start();
  assert.equal(listRemoteSaved(home,cwd,true)[0].phase,'active');
  remote.turns.push({...turn,status:'interrupted'});
  other.finish();
  other.close();
  assert.equal(listRemoteSaved(home,cwd,true)[0].phase,'unconfirmed');
  await assert.rejects(open({resume:other.id,data:{...fresh(),remoteText:true},
    getSessionMessages:async()=>[message(other.id,'assistant','previous')]}),/Unconfirmed/);
});

test('a remote text worker cannot inherit an old public key or reopen a local-only view',async t=>{
  const {open,fresh,home,cwd,turn} = lab(t);
  for (const remoteText of [true,false]) {
    const data = {...fresh(),remoteText,remoteKey:'old'};
    const first=await open({data});
    first.start();
    data.turns.push(turn);
    first.finish();
    first.close();
    const resume=first.id;
    assert.equal(listRemoteSaved(home,cwd,true).some(row=>row.id===resume),remoteText);
    if (!remoteText) await assert.rejects(open({resume,data:{...fresh(),remoteText:true},
      getSessionMessages:async()=>[message(resume,'assistant','OK',turn.finalId)]}),/transport/);
    const next={...fresh(),remoteText,remoteKey:'new'};
    const owner=await open({resume,data:next,listSessions:catalog(resume),getSessionMessages:async()=>[
      {type:'assistant',session_id:resume,uuid:turn.finalId}]});
    assert.equal(next.remoteKey,'new');
    assert.equal(next.turns[0].uuid,turn.uuid);
    owner.close();
  }
});
