import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {cliState} from './cli-state.mjs';
import {stagePlugin} from './cli-worker.mjs';

function setup(rows) {
  const data={turns:[],nativeId:randomUUID()};
  const posted=[];
  let time=100;
  const state=cliState(data,cmd=>posted.push(cmd),()=>time);
  const event=(type,props)=>state.event({type,...props});
  const send=(type,props={})=>{
    data.receipt={accepted:false};
    state.request({type,id:randomUUID(),...props});
    return data.receipt;
  };
  const advance=ms=>{time+=ms;state.check();};
  event('session.start',{nativeId:data.nativeId,rows});
  return {send,posted,data,event,advance,state};
}

test('native panels do not stage a message or answer an approval, even when held open',()=>{
  const {send,posted,event,advance,data}=setup();
  for (const fields of [{panel:'exit'},{panel:'model',args:'change'},{panel:'model',text:'change'}])
    assert.equal(send('panel',fields).accepted,false);
  assert.equal(send('panel',{panel:'model'}).accepted,true);
  assert.equal(posted.length,1);
  assert.equal(posted[0].panel,'model');
  assert.equal(posted[0].text,undefined);
  assert.equal(data.nativePanel,'model');
  assert.equal(data.turns.length,0);
  assert.equal(send('send',{text:'race'}).accepted,false);
  event('session.state',{status:'waiting',waitingFor:'dialog open'});
  const first=data.nativeWaitId;
  assert.ok(first>0);
  event('heartbeat');
  advance(40000);
  assert.equal(data.nativeWaitId,first);
  assert.equal(data.locked,false);
  event('receipt',{id:posted[0].id,ok:true});
  event('session.state',{status:'idle'});
  assert.equal(data.nativePanel,undefined);
  assert.equal(data.nativeWait,undefined);
  event('session.state',{status:'waiting',waitingFor:'permission prompt'});
  assert.ok(data.nativeWaitId>first);
  const second=data.nativeWaitId;
  assert.equal(send('panel',{panel:'permissions'}).accepted,false);
  event('session.state',{status:'busy'});
  event('session.state',{status:'waiting',waitingFor:'permission prompt'});
  assert.ok(data.nativeWaitId>second);
  event('session.state',{status:'idle'});
  assert.equal(send('panel',{panel:'tasks'}).accepted,true);
  event('receipt',{id:posted[1].id,ok:false,reason:'Unavailable'});
  assert.equal(data.notice,'Unavailable');
  assert.equal(data.nativePanel,undefined);
  assert.equal(data.locked,false);
  assert.equal(data.turns.length,0);
});

test('session metadata can change without discarding the original skill catalog',()=>{
  const {data,event}=setup();
  event('session.metadata',{model:'claude-haiku-5-5[1m]',panels:['exit','tasks','model','tasks'],commands:[
    ...Array.from({length:200},(_,i)=>({name:'cmd'+i})),{name:'model'},{name:'mcp'},{name:'skills'}]});
  event('session.metadata',{permissionMode:'acceptEdits',mcp:[{name:'a',status:'connected'}]});
  assert.equal(data.controls.model,'claude-haiku-5-5[1m]');
  assert.deepEqual(data.controls.panels,['tasks','model']);
  assert.equal(data.controls.commands.at(-1).name,'cmd199');
  assert.equal(data.controls.mode,'acceptEdits');
  assert.equal(data.controls.mcp[0].status,'connected');
});

test('a completed task and a resumed run sharing an id never exchange their status',()=>{
  const {data,event}=setup();
  event('task.start',{id:'worker',run:'first',kind:'agent',description:'first'});
  event('task.start',{id:'worker',run:'next',kind:'agent',description:'second'});
  event('task.status',{id:'worker',run:'first',status:'completed'});
  assert.equal(data.controls.tasks.length,1);
  assert.equal(data.controls.tasks[0].status,'running');
  event('task.status',{id:'worker',run:'next',status:'failed'});
  event('task.status',{id:'worker',run:'next',status:'running'});
  assert.equal(data.controls.tasks[0].status,'failed');
  const text='<task-notification>Example</task-notification>';
  for (const origin of ['composer','task-notification']) {
    event('prompt.submit',{origin,text});
    event('turn.start',{turnId:origin,text});
    event('turn.complete',{turnId:origin,answer:'done'});
  }
  assert.deepEqual(data.turns.map(row=>row.text),[text,'Background task update']);
  assert.deepEqual(data.turns.map(row=>row.role),['user','note']);
});

test('a late terminal event does not steal a matched desktop turn or delete earlier replies',()=>{
  const {data,posted,event,send}=setup();
  send('send',{text:'same'});
  for (const turnId of ['one','two']) {
    event('prompt.submit',{origin:'composer',text:turnId});
    event('turn.start',{turnId,text:turnId});
    event('turn.complete',{turnId,answer:turnId+' done'});
  }
  event('prompt.submit',{origin:'composer',text:'dropped by a hook'});
  event('turn.start',{turnId:'desktop',id:posted[0].id,text:'same'});
  event('turn.complete',{turnId:'desktop',answer:'received'});
  event('receipt',{id:posted[0].id,ok:true});
  assert.deepEqual(data.turns.map(r=>r.text),['one','two','same']);
  assert.deepEqual(data.turns.map(r=>r.answer),['one done','two done','received']);
  assert.equal(data.state,'done');
});

test('busy background agents do not hide a free main turn or strand the FIFO',()=>{
  const {posted,event,send,data,advance}=setup();
  event('session.state',{status:'busy'});
  const {uuid}=send('send',{text:'first'});
  event('turn.start',{text:'first',turnId:'one',id:posted[0].id});
  send('queue',{uuid,text:'next'});
  event('receipt',{id:posted[0].id,ok:true});
  event('turn.complete',{turnId:'one',answer:'A'});
  advance(1);
  assert.deepEqual(posted.map(m=>m.text),['first','next']);
  assert.equal(data.queue.length,0);
});

test('a command without a model turn releases the composer, late skill events keep their own turn',()=>{
  const {posted,event,send,data,advance}=setup();
  event('session.metadata',{commands:[{name:'my:panel'},{name:'my:review'},{name:'resume'}]});
  for(const text of ['/resume','/unknown','!echo']) assert.equal(send('send',{text}).accepted,false);
  send('send',{text:'/my:panel'});
  event('receipt',{id:posted[0].id,ok:true});
  advance(4500);
  assert.equal(data.state,'done');
  assert.equal(data.turns[0].role,'note');
  send('send',{text:'/my:review file'});
  event('receipt',{id:posted[1].id,ok:true});
  advance(500);
  event('skill.prompt',{name:'my:review'});
  event('turn.start',{id:posted[1].id,text:'/my:review file',turnId:'two'});
  event('turn.complete',{turnId:'two',answer:'reviewed'});
  assert.equal(data.turns[1].skill,'my:review');
  assert.equal(data.turns[1].answer,'reviewed');
  assert.equal(data.locked,false);
});

test('expired events fail closed and an unsent queue entry can still be reclaimed',()=>{
  const {send,event,posted,data,advance}=setup();
  const {uuid}=send('send',{text:'first'});
  send('queue',{uuid,text:'never run'});
  advance(30001);
  assert.equal(data.locked,true);
  assert.equal(data.turns[0].status,'unknown');
  event('turn.start',{text:'first',turnId:'too late'});
  assert.equal(send('send',{text:'duplicate'}).accepted,false);
  assert.equal(send('remove',{uuid:data.queue[0].uuid}).accepted,true);
  assert.deepEqual(data.queue,[]);
  assert.equal(posted.length,1);
});

test('native approval denial and tool interruption stay with their turn on resume',()=>{
  const {data}=setup([{role:'user',text:'save'},
    {role:'assistant',toolUses:[{tool:'Write',tool_use_id:'test',input:{file_path:'abc'}}]},
    {role:'user',text:'[Request interrupted by user for tool use]'},
    {role:'user',text:'[Attachment]'},{role:'assistant',text:'image'}]);
  assert.deepEqual(data.turns.map(r=>r.status),['interrupted','done']);
  assert.equal(data.turns[0].tools[0].name,'Write');
  assert.equal(data.turns[1].answer,'image');
});

test('native usage uses separate context counts and UTC limit reset times',()=>{
  const {data,event}=setup();
  event('session.usage',{context:{tokens:10,window:100},
    rateLimits:[{kind:'five_hour',percentUsed:23.5,resetsAt:'2026-02-01T00:00:00Z'}]});
  event('turn.start',{text:'how',turnId:'t'});
  event('turn.complete',{turnId:'t',usage:{input_tokens:3,output_tokens:5}});
  assert.equal(data.controls.usage.context,10);
  assert.equal(data.controls.usage.output,5);
  assert.equal(data.controls.limits[0].utilization,0.235);
  assert.equal(data.controls.limits[0].resetsAt,Date.UTC(2026,1,1)/1000);
});

test('private launch files are never shared, replayed or accepted across sessions',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cli-channel-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const session=randomUUID(), a=stagePlugin(root,session), b=stagePlugin(root,randomUUID());
  const file=(channel,n)=>path.join(channel.plugin,'bridge',n+'.json');
  a.send({id:randomUUID(),type:'stop'});
  assert.equal(JSON.parse(fs.readFileSync(file(a,'c1'))).session,session);
  assert.equal(fs.existsSync(file(b,'c1')),false);
  const batch=JSON.stringify({session,seq:1,events:[{type:'test'}]});
  for (const c of [a,b]) fs.writeFileSync(file(c,'e1'),batch);
  assert.equal(a.read()[0].type,'test');
  assert.equal(a.read(),undefined);
  assert.throws(()=>b.read(),/stream/);
  const original=path.join(a.plugin,'bridge');
  fs.renameSync(original,original+'-old');
  fs.mkdirSync(original);
  assert.throws(()=>a.read(),/changed/);
  assert.throws(()=>a.send({type:'send',text:'never'}),/changed/);
  a.close();
  assert.equal(fs.existsSync(a.plugin),false);
  assert.equal(fs.existsSync(b.plugin),true);
  b.close();
});

test('a slow tool and a competing terminal prompt do not expire a held prompt while the Mod is live',()=>{
  const {event,data,advance,send,posted}=setup();
  send('send',{text:'desk'});
  event('turn.start',{text:'phone',turnId:'a'});
  event('session.state',{status:'waiting',waitingFor:'permission prompt'});
  advance(70000);
  assert.equal(send('stop',{uuid:data.turns[0].uuid}).accepted,false);
  assert.ok(!data.locked);
  event('session.state',{status:'busy'});
  advance(70000);
  event('turn.complete',{turnId:'a',answer:'file written'});
  event('turn.start',{text:'desk',id:posted[0].id,turnId:'b'});
  event('receipt',{id:posted[0].id,ok:true});
  event('tool.call',{id:'old',turnId:'a',tool:'Write'});
  assert.equal(data.turns[1].tools,undefined);
  send('steer',{text:'check again',uuid:data.turns[1].uuid});
  advance(65000);
  assert.equal(data.locked,false);
  event('turn.complete',{turnId:'b',answer:'checked'});
  event('receipt',{id:posted[1].id,ok:true,turnId:'b'});
  assert.equal(data.turns[1].followups.length,1);
  assert.equal(data.turns[1].followups[0].text,'check again');
});

test('a steer acknowledged before a new turn does not duplicate the user text',()=>{
  const {event,data,posted,send}=setup();
  event('turn.start',{text:'start',turnId:'a'});
  send('steer',{text:'next',uuid:data.turns[0].uuid});
  event('turn.complete',{turnId:'a',answer:'done'});
  event('receipt',{id:posted[0].id,ok:true});
  event('turn.start',{turnId:'b',id:posted[0].id,text:'next'});
  assert.deepEqual(data.turns.map(t=>t.text),['start','next']);
  assert.equal(data.turns[0].followups,undefined);
  assert.equal(data.steering,undefined);
});
