import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { remoteInbox } from './remote-inbox.mjs';
import { command, queueCommand } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import { remoteTarget, remoteRoute, remoteCommand, readRemoteSDK, postRemoteSDK } from '../../threads/mods/timeline-terminal-chat/providers/sdk-remote.js';
import { accessLocal, sealCommand } from '../../threads/mods/timeline-terminal-chat/providers/sdk-relay.mjs';

const local = 'C:/test/app/data/timeline-terminal-chat';
const route = {home:'D:/SDK profile',receiver:'C:/work/research/timeline-sdk/ssh-deliver.mjs',node:'C:/Program Files/nodejs/node.exe'};
const machine = 'lab-win', address = 'lab-win/t12', pid = 202;
const draft = '只給這個工作階段。\nDo not print me. 🛰';
function newWorker() {
  const state = {v:1,pid,address:'t12',session:randomUUID(),sequence:0,revision:1,offline:true,
    state:'idle',pictures:false,files:false,shell:false,remoteText:true,queue:[],queuePaused:false,turns:[]};
  const decode = remoteInbox(state);
  return {state,decode};
}
const worker = newWorker();

function client() {
  const state = structuredClone(worker.state);
  const config = {[machine]:{...route}};
  const calls = [], tickets = new Map();
  let active = true;
  const io = {
    async read(file, options) {
      if (file===local+'/sdk-remotes.json') {
        assert.equal(options,undefined);
        return JSON.stringify(config);
      }
      assert.deepEqual(options,{on:machine});
      calls.push(file);
      const stem = route.home+'/data/timeline-terminal-chat/sdk/t12-'+state.pid;
      if (file===stem+'.head') return JSON.stringify({at:Date.now(),revision:state.revision,session:state.session});
      if (file===stem+'.json') return JSON.stringify(state);
      throw Error('Wrong host path');
    },
    async write(file, body, expected) {
      assert.equal(expected,null);
      assert.ok(!tickets.has(file));
      calls.push('ticket');
      tickets.set(file,JSON.parse(body));
    },
    async unlink(file) { assert.ok(tickets.delete(file)); },
    async exec(program, args, options) {
      calls.push('exec');
      assert.equal(program,'node');
      assert.equal(args[0],'C:/test/app/mods/timeline-terminal-chat/providers/sdk-relay.mjs');
      assert.equal(args.length,2);
      assert.equal(options.on,undefined);
      const ticket = tickets.get(local+'/sdk-out-'+args[1]+'.json');
      assert.equal(ticket.machine,machine);
      assert.deepEqual(ticket.route,route);
      assert.equal(ticket.key,state.remoteKey);
      assert.equal(ticket.req.text,draft);
      return {code:0,stdout:'staged\r\n'};
    },
  };
  return {state,config,io,calls,tickets,
    read:(prev,processId=pid)=>readRemoteSDK(io,local,machine,address,processId,prev),
    post:(data,req)=>postRemoteSDK(io,local,machine,address,data,req,()=>active,()=>calls.push('writing')),
    cancel(){active=false;}};
}

test('only an operator-pinned route can open a machine-qualified SDK address', async ()=>{
  assert.equal(remoteTarget(machine,address),'t12');
  for (const key of [null,'','other','lab-win/t12','--on','/','..']) assert.equal(remoteTarget(key,address),null);
  for (const key of ['t12','other/t12','lab-win/../t12','lab-win/t12/extra','lab-win/','lab-win/t12\n'])
    assert.equal(remoteTarget(machine,key),null);
  assert.deepEqual(remoteRoute('\uFEFF'+JSON.stringify({[machine]:route}),machine),route);
  for (const diff of [{home:'../elsewhere'},{home:'//host/share'},{home:'D:/root/../other'},
    {receiver:'C:/some-script.mjs'},{receiver:'D:/a.js --arg'},{node:'node'},{node:'C:/evil.cmd'}])
    assert.throws(()=>remoteRoute(JSON.stringify({[machine]:{...route,...diff}}),machine));
  const f=client();
  delete f.config[machine];
  await assert.rejects(f.read());
  assert.deepEqual(f.calls,[]);
});

test('remote reads require explicit text-only mode and never fall back to local snapshots',async()=>{
  for (const diff of [{remoteText:false},{pictures:true},{files:true},{shell:true},{address:'t22'},
                      {pid:pid+1},{remoteKey:'unknown'}]) {
    const f=client();
    Object.assign(f.state,diff);
    await assert.rejects(f.read());
  }
  const f=client();
  f.state.offline=false; // Validate the opt-in projection only. No provider access.
  const data=await f.read();
  assert.equal(data.remoteMachine,machine);
  assert.equal(data.address,'t12');
  assert.equal(await f.read(data),data);
  f.state.revision++;
  f.state.remoteKey='a'.repeat(392);
  await assert.rejects(f.read(data));
});

function restoredClient() {
  const f=client();
  f.state.nativeId=randomUUID();
  f.state.turns=[{uuid:randomUUID(),role:'user',text:'old message',answer:'old answer',at:1,
    status:'done',restored:true,finalId:randomUUID()}];
  return f;
}

test('opening a restored conversation reads only its remote projection without replaying turns',async()=>{
  const f=restoredClient();
  const old=await f.read();
  assert.deepEqual(old.turns,f.state.turns);
  assert.equal(old.nativeId,f.state.nativeId);
  assert.equal(await f.read(Object.freeze(old)),old);
  assert.ok(f.calls.every(path=>path.endsWith('.head') || path.endsWith('.json')));
  assert.equal(f.tickets.size,0);
});

test('remote text history rejects tool, attachment and permission records in both turns and queue',async()=>{
  const tool={id:'old-tool',name:'Read',status:'ok',offset:0,input:{},output:'old contents'};
  for (const queue of [false,true]) for (const patch of [{tools:[tool]},{images:['file.png']},{approval:{id:randomUUID()}}]) {
    const f=restoredClient();
    if (queue) f.state.queue.push({uuid:randomUUID(),at:2,text:'queued',...patch});
    else Object.assign(f.state.turns[0],patch);
    await assert.rejects(f.read());
    assert.ok(!f.calls.includes('ticket'));
  }
  const f=restoredClient();
  f.state.approval={id:randomUUID()};
  await assert.rejects(f.read());
});

test('an SDK resume uses a new worker even if its address, saved ID and PID are reused',async()=>{
  const replacement=newWorker().state;
  for (const currentPid of [pid,pid+1]) {
    const f=restoredClient();
    const old=await f.read(),req=command(old,false,draft);
    Object.assign(f.state,{session:replacement.session,remoteKey:replacement.remoteKey,pid:currentPid});
    const resumed=await f.read(old,currentPid);
    assert.equal(resumed.nativeId,old.nativeId);
    assert.notEqual(resumed.session,old.session);
    assert.notEqual(resumed.remoteKey,old.remoteKey);
    await assert.rejects(f.post(old,req));
    await assert.rejects(f.post(resumed,req));
    assert.ok(!f.calls.includes('ticket'));
    await f.post(resumed,command(resumed,false,draft));
    assert.equal(f.calls.filter(x=>x==='exec').length,1);
  }
});

test('an owner cannot swap durable conversations, keys or model mode inside a live transport session',async()=>{
  for (const patch of [{nativeId:randomUUID()},{nativeId:undefined},{remoteKey:'a'.repeat(392)},{offline:false}]) {
    const f=restoredClient();
    const old=await f.read();
    Object.assign(f.state,patch);
    f.state.revision++;
    await assert.rejects(f.read(old));
    await assert.rejects(f.post(old,command(old,false,draft)));
    assert.ok(!f.calls.includes('ticket'));
  }
});

test('a restart or identity change while staging discards the ticket without starting Core',async()=>{
  for (const patch of [{session:randomUUID()},{pid:pid+1},{remoteKey:'a'.repeat(392)},{nativeId:randomUUID()},{sequence:1}]) {
    const f=restoredClient();
    const old=await f.read(),write=f.io.write;
    f.io.write=async(...args)=>{
      await write(...args);
      Object.assign(f.state,patch);
      f.state.revision++;
    };
    await assert.rejects(f.post(old,command(old,false,draft)));
    assert.ok(f.calls.includes('ticket'));
    assert.ok(!f.calls.includes('writing'));
    assert.ok(!f.calls.includes('exec'));
    assert.equal(f.tickets.size,0);
  }
});

test('an active view stages a unique ticket and hands off only its ID. Disconnect cannot cause a second attempt',async()=>{
  for (const fail of [false,true]) {
    const f=client();
    const data=await f.read();
    const req=command(data,false,draft);
    if (fail) f.io.exec=async()=>{throw Error('Disconnected');};
    const attempt=f.post(data,req);
    if (fail) await assert.rejects(attempt);
    else await attempt;
    assert.equal(f.calls.filter(x=>x==='writing').length,1);
    assert.equal(f.tickets.size,0);
  }
});

test('a busy local handoff is retried without repeating the transport',async()=>{
  let n=0;
  const transient=()=>{ if (++n < 3) throw Object.assign(Error(),{code:'EBUSY'}); return 'ok'; };
  assert.equal(await accessLocal(transient,true),'ok');
  assert.equal(n,3);
  n=0;
  await assert.rejects(accessLocal(transient,false));
  assert.equal(n,1);
  n=0;
  await assert.rejects(accessLocal(()=>{n++;throw Object.assign(Error(),{code:'ENOENT'});},true));
  assert.equal(n,1);
});

test('only a confirmed preflight rejection can immediately release the draft',async()=>{
  for (const [code,stdout,early] of [[2,'not-started\r\n',true],[1,'not-started',false],[2,'',false],[0,'',false]]) {
    const f=client();
    const data=await f.read();
    f.io.exec=async()=>({code,stdout});
    await assert.rejects(f.post(data,command(data,false,draft)),e=>!!e.beforeCore===early);
    assert.equal(f.tickets.size,0);
    assert.equal(f.calls.filter(x=>x==='writing').length,1);
  }
});

test('changed owner, route, queue or view cannot dispatch to the old worker',async()=>{
  for (const action of ['target','session','route','hidden','competition','key']) {
    const f=client();
    const data=await f.read(),req=command(data,false,draft);
    if (action==='target') data.remoteMachine='other';
    if (action==='session') f.state.session=randomUUID();
    if (action==='route') {
      f.config[machine].node='D:/tools/node.exe';
      await assert.rejects(f.read(data));
    }
    if (action==='key') f.state.remoteKey='a'.repeat(392);
    if (action==='competition') f.state.sequence++;
    if (action==='hidden') {
      const original=f.io.write;
      f.io.write=async(...args)=>{await original(...args);f.cancel();};
    }
    f.state.revision++;
    await assert.rejects(f.post(data,req));
    assert.equal(f.tickets.size,0);
    assert.ok(!f.calls.includes('writing'));
  }
});

test('remote permissions, images, foreign addresses and expired commands are rejected before staging',async()=>{
  const f=client(),data=await f.read();
  const req=command(data,false,draft);
  for (const change of [{type:'decide'},{allow:true},{images:['some-file.png']},{formats:['png']},{at:1},
                        {address:'t13'},{pid:42},{session:randomUUID()},{text:'\u0001'},{text:'\ud800'},
                        {text:'x'.repeat(8193)},{id:'../../elsewhere'}]) {
    await assert.rejects(f.post(data,{...req,...change}));
  }
  assert.equal(f.tickets.size,0);
  assert.ok(!f.calls.includes('writing'));
});

test('the worker accepts only intact packets encrypted for this session and command',()=>{
  const {state,decode}=newWorker();
  const req=command(state,false,draft);
  const packet=sealCommand(req,state.remoteKey);
  assert.ok(!JSON.stringify(packet).includes('Do not print me'));
  assert.notEqual(packet.box,sealCommand(req,state.remoteKey).box);
  state.sequence=req.sequence;
  assert.deepEqual(decode(packet),req);
  for (const patch of [{id:randomUUID()},{op:'stop'},{address:'t999'},{pid:1},{at:0},{sequence:10},{type:'send'},
                        {uuid:randomUUID()},{box:'bad'},{box:packet.box+'='},{box:packet.box+'a'},{session:randomUUID()}])
    assert.equal(decode({...packet,...patch}),null);
  for (let i=0;i<5;i++) {
    const parts=packet.box.split('.');
    parts[i]=(parts[i][0]==='a'?'b':'a')+parts[i].slice(1);
    assert.equal(decode({...packet,box:parts.join('.')}),null);
  }
  const other=sealCommand(req,worker.state.remoteKey);
  assert.equal(decode(other),null);
  state.sequence++;
  assert.equal(decode(packet),null);
});

test('V2 pins mode and capabilities. A stale route or profile cannot move an attachment',async()=>{
  for (const patch of [{remoteV2:false},{pictures:false},{develop:false},{files:false},{shell:false},{harness:'cli'},
                       {harness:'unknown'},{cwd:'D:/other'},{projectSettings:true},{mcpEnabled:true}]) {
    const f=client();
    Object.assign(f.state,{remoteV2:true,pictures:true,develop:true,files:true,shell:true});
    const data=await f.read();
    const request={...command(data,false,'[Image 1]'),formats:['png']};
    Object.assign(f.state,patch);
    f.state.revision++;
    await assert.rejects(f.read(data));
    await assert.rejects(f.post(data,request));
    assert.ok(!f.calls.includes('ticket'));
  }
});

test('V2 protects the complete attachment bundle and rejects manifests on text and native workers',()=>{
  const {state,decode}=newWorker();
  Object.assign(state,{remoteV2:true,pictures:true});
  const media=[Buffer.from('private picture bundle').toString('base64')];
  const req={...command(state,false,'[Image 1]'),formats:['png']};
  for (const profile of [{},{remoteV2:true},{...state,harness:'cli'}])
    assert.throws(()=>remoteCommand(req,profile));
  for (const patch of [{type:['send']},{text:'[Image 2]'},{formats:['webp']},{formats:['png','png']},
    {formats:'png'},{images:['file.png']},{paths:['file.png']},{media}])
    assert.throws(()=>remoteCommand({...req,...patch},state));
  for (const files of [undefined,[],[...media,...media]]) assert.throws(()=>sealCommand(req,state.remoteKey,state,files));
  const packet=sealCommand(req,state.remoteKey,state,media);
  assert.ok(!JSON.stringify(packet).includes(media[0]));
  state.sequence=req.sequence;
  assert.deepEqual(decode(packet),{...req,media});
  state.pictures=false;
  assert.equal(decode(packet),null);
});

test('V2 encrypts pending decisions and limits native CLI commands to native capabilities',()=>{
  const {state,decode}=newWorker();
  const turn={uuid:randomUUID()};
  Object.assign(state,{remoteV2:true,develop:true,turns:[turn],state:'blocked',
    approval:{turn:turn.uuid,id:randomUUID(),toolId:'toolu_123',expires:Date.now()+60000}});
  const req={...command(state,false,undefined,state.approval,true),answers:{question:'delivery'}};
  const {toolId,approval,allow,answers,...base}=req;
  const config={...base,type:'configure',change:{mode:'plan'}};
  delete config.uuid;
  const cli={...state,harness:'cli'};
  for (const op of [req,config]) {
    assert.throws(()=>remoteCommand(op,cli));
    assert.throws(()=>remoteCommand(op,{}));
    const packet=sealCommand(op,state.remoteKey,state);
    assert.ok(!JSON.stringify(packet).includes(approval) && !JSON.stringify(packet).includes('delivery'));
    state.sequence=op.sequence;
    assert.deepEqual(decode(packet),op);
    state.harness='cli';
    assert.equal(decode(packet),null);
    delete state.harness;
  }
  for (const patch of [{allow:'yes'},{allow:false},{toolId:''},{answers:['value']},{answers:{q:55}},{answers:{q:'x'.repeat(8193)}}])
    assert.throws(()=>remoteCommand({...req,...patch},state));
  for (const change of [{},{mode:'plan',effort:'low'},{no:'unknown'},{model:5}])
    assert.throws(()=>remoteCommand({...config,change},state));
  remoteCommand({...base,type:'steer',text:draft},cli);
  assert.throws(()=>remoteCommand({...base,type:'steer',text:draft},{}));
});

test('V2 restores remote tool output and media only under the pinned home',async()=>{
  const f=restoredClient();
  Object.assign(f.state,{remoteV2:true,pictures:true});
  const file=route.home+'/data/timeline-terminal-chat/sdk/'+f.state.nativeId+'-'+randomUUID()+'-0.png';
  Object.assign(f.state.turns[0],{text:'[Image 1]',images:[file],
    tools:[{id:'old-tool',name:'Read',status:'ok',offset:0,input:{},output:'old contents'}]});
  const data=await f.read();
  assert.equal(data.turns[0].tools[0].output,'old contents');
  for (const path of [file.replace(route.home,'D:/elsewhere'),file.replace(f.state.nativeId,randomUUID()),
          file.replace('/sdk/','/sdk/../sdk/')]) {
    f.state.turns[0].images=[path];
    f.state.revision++;
    await assert.rejects(f.read(data));
  }
});

test('queue targets and stop UUIDs are part of each protected command',()=>{
  const {state,decode}=newWorker();
  const active={uuid:randomUUID()};
  state.turns=[active];
  state.state='working';
  for (const req of [queueCommand(state,'queue',active.uuid,draft),command(state,true)]) {
    const packet=sealCommand(req,state.remoteKey);
    state.sequence=req.sequence;
    assert.equal(decode({...packet,uuid:randomUUID()}),null);
    assert.deepEqual(decode(packet),req);
  }
});
