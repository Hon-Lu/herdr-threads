import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {publication} from './channel.mjs';
import {cliState} from './cli-state.mjs';
import {cliHistory} from './cli-worker.mjs';
import * as adapter from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import {readRemoteSDK} from '../../threads/mods/timeline-terminal-chat/providers/sdk-remote.js';

const cwd=path.resolve('fixture-project');
const address='t23', pid=142;
const sdk=(id,messages)=>({
  listSessions:async args=>{
    assert.deepEqual(args,{dir:cwd,includeWorktrees:false,includeProgrammatic:true});
    return [{sessionId:id,cwd,lastModified:1}];
  },
  getSessionMessages:async (key,opts)=>{
    assert.equal(key,id);
    assert.deepEqual(opts,{dir:cwd,includeSystemMessages:true});
    return messages;
  },
});

async function fixture(t,remote=false) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'timeline-native-history-')).replaceAll('\\','/');
  const ch=publication(home,address,true,pid);
  t.after(()=>{ch.close();fs.rmSync(home,{recursive:true,force:true});});
  const id=randomUUID();
  const messages=[];
  const prompts=[];
  for(let i=0;i<1042;i++) {
    const prompt=i>1039?'same text':'turn '+i;
    prompts.push(prompt);
    messages.push({type:'user',uuid:randomUUID(),session_id:id,message:{content:prompt}},
      {type:'assistant',uuid:randomUUID(),session_id:id,message:{content:'answer '+i}});
  }
  Object.assign(ch.data,{nativeId:id,turns:await cliHistory(sdk(id,messages),cwd,id)});
  if (remote) Object.assign(ch.data,{remoteText:true,remoteV2:true,remoteKey:'A'.repeat(392)});
  const state=cliState(ch.data,()=>assert.fail('history cannot send a request'));
  state.event({type:'session.start',nativeId:id,rows:[{role:'user',text:'same text'},{role:'assistant',text:'answer 1041'}]});
  ch.publish();
  return {ch,home,id,state,prompts,dir:home+'/data/timeline-terminal-chat'};
}

test('one SDK snapshot gives the Mod all 1042 turns, including repeated text, without replaying its live tail',async t=>{
  const {ch,dir,id,prompts,state}=await fixture(t);
  const read=file=>fs.promises.readFile(file,'utf8');
  const d=await adapter.readSDK(read,dir,address,pid);
  const archive=await adapter.earlierSDK(read,dir,d);
  assert.equal(archive.omitted,0);
  assert.deepEqual(adapter.projection(d,archive).history,prompts);
  state.event({type:'turn.start',turnId:'live',text:'same text'});
  state.event({type:'turn.complete',turnId:'live',answer:'new answer'});
  ch.publish();
  const next=await adapter.readSDK(read,dir,address,pid,d);
  const {history,rows}=adapter.projection(next,await adapter.earlierSDK(read,dir,next,archive.loaded));
  assert.deepEqual(history,[...prompts,'same text']);
  assert.equal(new Set(rows.map(r=>r.key)).size,rows.length);
  assert.equal(rows.at(-1).text,'new answer');
  ch.close();
  assert.equal(fs.readdirSync(dir+'/sdk').filter(f=>f.startsWith(id)).length,0);
});

test('wrong project cannot be read and failed, foreign or malformed previews fall back to Mod history only',async()=>{
  const id=randomUUID();
  const api=sdk(id,[]);
  api.getSessionMessages=()=>assert.fail('must not be called');
  await assert.rejects(cliHistory(api,cwd,randomUUID()),/unavailable/);
  for(const messages of [null,[],[{type:'user',session_id:randomUUID(),uuid:randomUUID(),message:{content:'wrong'}}]]){
    const turns=await cliHistory(sdk(id,messages),cwd,id);
    assert.deepEqual(turns,[]);
    const state=cliState({nativeId:id,turns},()=>assert.fail());
    state.event({type:'session.start',nativeId:id,rows:[{role:'user',text:'native'},{role:'assistant',text:'answer'}]});
    assert.equal(turns.length,1);
    assert.equal(turns[0].answer,'answer');
  }
});

test('restored refusals retain Declined while a normal tool error stays an error',async()=>{
  const id=randomUUID();
  const messages=['a','b'].flatMap(tool=>[
    {type:'user',session_id:id,uuid:randomUUID(),message:{content:tool}},
    {type:'assistant',session_id:id,uuid:randomUUID(),message:{content:[{type:'tool_use',name:'Write',id:tool}]}},
    {type:'user',session_id:id,uuid:randomUUID(),message:{content:[{type:'tool_result',tool_use_id:tool,is_error:true}]}},
    {type:'user',session_id:id,uuid:randomUUID(),message:{content:tool==='a'
      ? '[Request interrupted by user for tool use]' : '[Request interrupted by user]'}},
  ]);
  const turns=await cliHistory(sdk(id,messages),cwd,id);
  assert.deepEqual(turns.map(r=>r.tools[0].status),['denied','error']);
});

test('native skill rows retain their badge when the SDK hides the body; ordinary slash text is unmarked',async()=>{
  const id=randomUUID();
  const records=['<command-message>lab-ship</command-message>\n<command-name>/lab-ship</command-name>',
    '<command-message>Something else</command-message>\n<command-name>/other</command-name>',
    '/literal'].flatMap(content=>[
    {type:'user',uuid:randomUUID(),session_id:id,message:{content}},
    {type:'assistant',uuid:randomUUID(),session_id:id,message:{content:'ok'}},
  ]);
  const turns=await cliHistory(sdk(id,records),cwd,id);
  const rows=adapter.projection({turns}).rows.filter(r=>r.kind==='user');
  assert.deepEqual(rows.map(r=>r.skillMarks?.[0].end),[9,undefined,undefined]);
});

const source=fs.readFileSync(new URL('../../threads/mods/timeline-terminal-chat/sdk-controller.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'');
async function remoteClient(t) {
  const {home,dir,ch,state,prompts}=await fixture(t,true);
  const local='C:/client/data/timeline-terminal-chat';
  const route={home,node:'C:/node.exe',receiver:'C:/test/ssh-deliver.mjs'};
  const reads=[];
  let load, release, broken=false;
  const delayed=new Promise(resolve=>{release=resolve;});
  const readTextFile=async(file,opts)=>{
    if (!opts) {
      assert.equal(file,local+'/sdk-remotes.json');
      return JSON.stringify({myhost:route});
    }
    assert.equal(opts.on,'myhost');
    assert.ok(file.startsWith(dir+'/sdk/'));
    if (file.includes('-page-')) {
      reads.push(file);
      await delayed;
      if (broken) throw Error('paused SSH');
    }
    return fs.promises.readFile(file,'utf8');
  };
  const io={...adapter,readRemoteSDK,readTextFile};
  const controller=new Function(...Object.keys(io),source+'\nreturn stepSDK;')(...Object.values(io));
  const view={machine:'myhost',bindSource(address,sess,error){assert.equal(error,null);this.sess=sess;this.sessionKey=sess.id;}};
  const cx={spawn(fn){load=fn(cx);},notify(){}};
  const step=()=>controller(view,cx,local,'myhost/'+address,pid,()=>true,{session:ch.data.session,pid});
  const flush=async failure=>{broken=failure;release();await load;};
  return {view,ch,prompts,reads,step,flush,state};
}

test('native SSH loads pages on the pinned machine without blocking live messages or rereading cached history',async t=>{
  const {view,step,ch,flush,reads,prompts,state}=await remoteClient(t);
  await step();
  assert.ok(view.rows.length>0 && view.tl.history.length<=120);
  assert.equal(reads.length,1);
  state.event({type:'turn.start',turnId:'live',text:'new message'});
  ch.publish();
  await step();
  assert.equal(view.tl.history.at(-1),'new message');
  await flush();
  assert.deepEqual(view.tl.history,[...prompts,'new message']);
  assert.equal(reads.length,ch.data.pages.length);
  ch.publish();
  await step();
  assert.equal(reads.length,ch.data.pages.length);
  assert.equal(view.tl.history.length,prompts.length+1);
  state.event({type:'turn.complete',turnId:'live',answer:'finished'});
  for (let i=0;i<23;i++) {
    state.event({type:'turn.start',turnId:'turn-'+i,text:'added '+i});
    state.event({type:'turn.complete',turnId:'turn-'+i,answer:'finished'});
  }
  ch.publish();
  await step();
  await flush();
  assert.equal(reads.length,ch.data.pages.length);
  assert.equal(view.tl.history.length,prompts.length+24);
  const invalid=structuredClone(ch.data);
  invalid.pages.at(-1).id='../elsewhere';
  assert.throws(()=>adapter.validate(invalid,address,pid));
  assert.throws(()=>adapter.validate({...ch.data,harness:undefined},address,pid));
});

test('an SSH archive failure leaves the hot window intact and a late completion cannot change another tab',async t=>{
  const {view,step,flush,reads}=await remoteClient(t);
  await step();
  const visible=view.tl.history;
  await flush(true);
  assert.equal(view.tl.history,visible);
  const failedReads=reads.length;
  await step();
  assert.equal(reads.length,failedReads);
  view.sdkHistoryJob.retry=0;
  await step();
  view.sdkData={session:randomUUID()};
  await flush();
  assert.equal(view.tl.history,visible);
});

test('a live resume can import only through the last message verified by the Mod',async()=>{
  const id=randomUUID();
  const rows=['one','reply','already live'].map((text,i)=>({type:i===1?'assistant':'user',
      uuid:randomUUID(),session_id:id,message:{content:text}}));
  const history=await cliHistory(sdk(id,rows),cwd,id,null,rows[1].uuid);
  assert.equal(history.length,1);
  assert.equal(history[0].answer,'reply');
  assert.deepEqual(await cliHistory(sdk(id,rows),cwd,id,null,randomUUID()),[]);
});
