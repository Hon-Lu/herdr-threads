import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileTools } from './file-tools.mjs';
import { command, projection, validate } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

function setup(t, ttl=2000) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-review-'));
  const file=path.join(cwd,'sample.md');
  fs.writeFileSync(file,'Draft');
  const turn={uuid:randomUUID(),role:'user',at:Date.now(),text:'start',status:'running',answer:''};
  const data={address:'t3',pid:33,session:randomUUID(),files:true,v:1,offline:true,revision:1,sequence:0,
    state:'working',turns:[turn],receipt:{accepted:false}};
  const abort=new AbortController();
  let current=turn;
  const gate=fileTools({cwd,data,active:()=>current,ttl,state:s=>{data.state=s;},log(){},publish(){}});
  function nextTurn(){
    current.status='done';
    current={uuid:randomUUID(),role:'user',at:Date.now(),text:'again',status:'running',answer:''};
    data.turns.push(current);
    return current;
  }
  function ask(id='toolu_1',name='Read',input={file_path:file}){
    return gate.options.canUseTool(name,input,{signal:abort.signal,toolUseID:id});
  }
  function reply(allow=true) {return command(data,false,null,data.approval,allow);}
  t.after(()=>{
    gate.cancel();
    fs.unlinkSync(file);
    fs.rmdirSync(cwd);
  });
  return {gate,turn,data,file,abort,ask,reply,nextTurn};
}
test('same file, fresh approval. A decision cannot substitute other arguments or carry over',async t=>{
  const {gate,turn,data,file,ask,reply}=setup(t);
  const pending=ask();
  validate(data,'t3',33);
  assert.equal(data.state,'blocked');
  assert.equal(command(data,false,'yes'),null);
  assert.equal(command(data,true).uuid,turn.uuid);
  const req=reply();
  for(const changed of [{approval:'old'},{toolId:'toolu_X'},{uuid:'other'},{allow:'yes'},{type:'send'}]){
    assert.equal(gate.decide({...req,...changed}),false);
    assert.equal(data.state,'blocked');
  }
  assert.ok(gate.decide({...req,input:{file_path:'different'}}));
  assert.deepEqual(await pending,{behavior:'allow',updatedInput:{file_path:file}});
  assert.equal(gate.decide(req),false);
  assert.equal((await ask()).behavior,'deny');
  const next=ask('toolu_2');
  assert.equal(gate.decide(req),false);
  assert.ok(gate.decide(reply(false)));
  assert.equal((await next).behavior,'deny');
  assert.equal(data.state,'working');
  assert.equal(data.approval,null);
});
test('reused SDK call IDs require a new local approval on each turn',async t=>{
  const {gate,ask,reply,nextTurn,data}=setup(t);
  const before=gate.options.hooks.PreToolUse[0].hooks[0];
  const event={session_id:data.session,tool_name:'Read',tool_use_id:'read_1'};
  const first=ask('read_1');
  const original=reply();
  assert.equal((await ask('read_1')).behavior,'deny');
  assert.equal((await before(event)).hookSpecificOutput.permissionDecision,'deny');
  assert.ok(gate.decide(original));
  assert.equal((await first).behavior,'allow');
  gate.result({tool_use_id:'read_1',content:'Draft'});
  const next=nextTurn();
  assert.equal((await before(event)).hookSpecificOutput.permissionDecision,'ask');
  const second=ask('read_1');
  assert.equal(data.approval.turn,next.uuid);
  assert.notEqual(data.approval.id,original.approval);
  assert.equal(gate.decide(original),false);
  assert.ok(gate.decide(reply(false)));
  assert.equal((await second).behavior,'deny');
});
test('final callback refuses other agents and MCP even without a hook',async t=>{
  const {gate,data,turn,file,abort}=setup(t);
  for(const extra of [{agentID:'nested'},{agentID:''},{mcpServer:{name:'local',source:'sdk'}}]){
    const permission=gate.options.canUseTool('Read',{file_path:file},
      {signal:abort.signal,toolUseID:'read',...extra});
    assert.equal(data.approval,undefined);
    assert.equal((await permission).behavior,'deny');
    assert.equal(turn.tools,undefined);
  }
});
test('stopping after approval leaves the outcome unknown until a tool result arrives',async t=>{
  const {gate,turn,file,ask,reply}=setup(t);
  const edit=ask('edit','Edit',{file_path:file,old_string:'Draft',new_string:'Revised'});
  assert.ok(gate.decide(reply()));
  assert.equal((await edit).behavior,'allow');
  const pending=ask('pending');
  gate.cancel();
  assert.equal((await pending).behavior,'deny');
  assert.equal(turn.tools[0].status,'unknown');
  assert.match(turn.tools[0].output,/Check the file/);
  assert.equal(turn.tools[1].status,'interrupted');
  gate.result({tool_use_id:'edit',content:'Edited'});
  assert.equal(turn.tools[0].status,'ok');
  assert.equal(turn.tools[0].output,'Edited');
  gate.cancel();
  assert.equal(turn.tools[0].status,'ok');
});
test('TOCTOU recheck refuses changed files and newly occupied Write destinations',async t=>{
  const {gate,data,file,ask,reply}=setup(t);
  const edit=ask('edit','Edit',{file_path:file,old_string:'Draft',new_string:'Revised'});
  fs.writeFileSync(file,'Updated');
  assert.equal(gate.decide(reply()),false);
  assert.equal((await edit).behavior,'deny');
  assert.equal(data.receipt.accepted,false);
  fs.unlinkSync(file);
  const create=ask('create','Write',{file_path:file,content:'Hello'});
  fs.writeFileSync(file,'Busy');
  assert.equal(gate.decide(reply()),false);
  assert.equal((await create).behavior,'deny');
  assert.equal(fs.readFileSync(file,'utf8'),'Busy');
});
test('parallel requests never share a decision, abort resolves every waiter',async t=>{
  const {gate,ask,data,abort,reply}=setup(t);
  const a=ask('one'), b=ask('two'), c=ask('three');
  const r=reply();
  assert.equal(data.approval.toolId,'one');
  assert.ok(gate.decide(r));
  assert.equal((await a).behavior,'allow');
  assert.equal(data.approval.toolId,'two');
  assert.equal(gate.decide(r),false);
  abort.abort();
  assert.equal((await b).behavior,'deny');
  assert.equal((await c).behavior,'deny');
  assert.equal(data.approval,null);
});
test('timeout, stop, nested agents, unknown tools and non-user turns are denied',async t=>{
  const {gate,ask,data,turn}=setup(t,12);
  const before=gate.options.hooks.PreToolUse[0].hooks[0];
  const event={session_id:data.session,tool_name:'Read',tool_use_id:'read'};
  for(const patch of [{agent_id:'child'},{tool_name:'Bash'},{session_id:'other'}])
    assert.equal((await before({...event,...patch})).hookSpecificOutput.permissionDecision,'deny');
  assert.equal((await before(event)).hookSpecificOutput.permissionDecision,'ask');
  assert.equal((await ask()).behavior,'deny');
  assert.equal(data.approval,null);
  turn.role='peer';
  assert.equal((await before(event)).hookSpecificOutput.permissionDecision,'deny');
  assert.equal((await ask('peer')).behavior,'deny');
  assert.equal((await ask('bad','Bash')).behavior,'deny');
  turn.role='user';
  const waiting=ask('stop');
  turn.stop=true;
  gate.cancel();
  assert.equal((await waiting).behavior,'deny');
  assert.equal(data.approval,null);
});
test('prose, operation, result and final Markdown keep their order without a pending echo',async t=>{
  const {gate,turn,data,ask,reply}=setup(t);
  turn.answer='First';
  const p=ask();
  assert.deepEqual(projection(data).rows.map(x=>x.kind),['user','reply']);
  gate.decide(reply());
  await p;
  gate.result({tool_use_id:'toolu_1',content:'OK',is_error:false});
  turn.answer+='\n\n**Final**';
  const rows=projection(data).rows;
  assert.deepEqual(rows.map(x=>x.kind),['user','reply','turn','reply']);
  assert.equal(rows[1].text,'First');
  assert.equal(rows[2].items[0].tool.status,'ok');
  assert.equal(rows[3].text.trim(),'**Final**');
});

test('a peer request rejected by policy shows the reason without displaying SDK internals',t=>{
  const {gate,data,turn}=setup(t);
  turn.role='peer';
  gate.record('Write','peer_write');
  gate.result({tool_use_id:'peer_write',is_error:true,content:'PreToolUse hook error'});
  const tool=projection(data).rows.find(r=>r.kind==='turn').items[0].tool;
  assert.equal(tool.status,'denied');
  assert.equal(tool.target,'File tools require a local user request');
  assert.ok(!data.approval);
});
