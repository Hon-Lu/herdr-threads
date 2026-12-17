import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileTools } from './file-tools.mjs';

// No shell is launched. Invoke both SDK callbacks and check the exact return value.
function setup(t, options={}) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'sdk-shell-'));
  const turn={uuid:randomUUID(),role:'user',status:'running',answer:''};
  const data={files:false,shell:true,session:randomUUID(),state:'working',receipt:{accepted:false},...options};
  const gate=fileTools({cwd,data,active:()=>turn,state:s=>{data.state=s;},log(){},publish(){},ttl:1500});
  const abort=new AbortController();
  async function before(input,patch={}) {
    const event={hook_event_name:'PreToolUse',session_id:data.session,cwd,tool_name:'Bash',
      tool_input:input,tool_use_id:'shell_1',...patch};
    return (await gate.options.hooks.PreToolUse[0].hooks[0](event)).hookSpecificOutput.permissionDecision;
  }
  function ask(input,patch={}) {
    return gate.options.canUseTool('Bash',input,{signal:abort.signal,toolUseID:'shell_1',...patch});
  }
  const reply = () => ({type:'decide',uuid:turn.uuid,approval:data.approval.id,toolId:'shell_1',allow:true});
  t.after(()=>{
    abort.abort();
    gate.cancel();
    fs.rmdirSync(cwd);
  });
  return {cwd,turn,data,gate,before,ask,abort,reply};
}

test('shell and file grants are independent and shell requires explicit local opt in',async t=>{
  for (const flags of [{shell:false},{shell:undefined},{shell:'true'},{machine:'home'},{remote:true},{remoteText:true}]) {
    const {gate,before,ask}=setup(t,flags);
    assert.ok(!gate.options.tools.includes('Bash'));
    assert.equal(await before({command:'pwd'}),'deny');
    assert.equal((await ask({command:'pwd'})).behavior,'deny');
  }
  const {gate}=setup(t);
  assert.deepEqual(gate.options.tools,['Bash']);
  assert.deepEqual(gate.options.settings.permissions.ask,['Bash']);
  const both=setup(t,{files:true});
  assert.deepEqual(both.gate.options.tools,['Read','Write','Edit','Bash']);
});

test('exact shell requests require one matching unexpired Timeline decision per invocation',async t=>{
  for (const command of ['pwd','ls','ls -1']) {
    const {cwd,data,gate,before,ask,reply}=setup(t);
    const input={command,description:'Show current workspace',timeout:5000,run_in_background:false};
    assert.equal(await before(input),'ask');
    const pending=ask(input);
    assert.equal(data.approval.name,'Bash');
    assert.equal(data.approval.path,cwd);
    assert.deepEqual(data.approval.input,input);
    const yes=reply();
    assert.ok(!gate.decide({...yes,uuid:randomUUID()}));
    assert.ok(!gate.decide({...yes,toolId:'other'}));
    assert.ok(gate.decide({...yes,input:{command:'other'}}));
    assert.deepEqual(await pending,{behavior:'allow',updatedInput:input});
    assert.equal(gate.decide(yes),false);
    assert.equal(await before(input),'deny');
    assert.equal((await ask(input)).behavior,'deny');
    gate.result({tool_use_id:'shell_1',content:'ok'});
    assert.equal(data.state,'working');
  }
});

test('shell grant cannot be used by another session, cwd, peer, subagent or MCP server',async t=>{
  const input={command:'pwd'};
  for (const patch of [{session_id:randomUUID()},{cwd:os.tmpdir()},{cwd:null},{agent_id:'child'},
      {agent_type:'child'},{mcp_server:{source:'sdk'}},{tool_use_id:null}]) {
    const {before,ask,data}=setup(t);
    assert.equal(await before(input,patch),'deny');
    assert.equal((await ask(input)).behavior,'deny');
    assert.ok(!data.approval);
  }
  for (const patch of [{toolUseID:'other'},{agentID:'child'},{mcpServer:{}},{blockedPath:'outside'}]) {
    const {before,ask,data}=setup(t);
    assert.equal(await before(input),'ask');
    assert.equal((await ask(input,patch)).behavior,'deny');
    assert.ok(!data.approval);
  }
  const {before,ask,turn,data}=setup(t);
  turn.role='peer';
  assert.equal(await before(input),'deny');
  assert.equal((await ask(input)).behavior,'deny');
  assert.ok(!data.approval);
});

test('shell authorization cannot survive opt-out, session mismatch or interrupt',async t=>{
  for (const action of ['disabled','remote','stopped','aborted']) {
    const nativeId=randomUUID();
    const {data,gate,before,ask,reply,abort,turn}=setup(t,{nativeId});
    const input={command:'pwd'};
    assert.equal(await before(input),'deny');
    assert.equal(await before(input,{session_id:nativeId}),'ask');
    const pending=ask(input);
    const yes=reply();
    if (action==='disabled') data.shell=false;
    if (action==='remote') data.remoteText=true;
    if (action==='stopped') turn.stop=true;
    if (action==='aborted') abort.abort();
    assert.equal(gate.decide(yes),false);
    gate.cancel();
    assert.equal((await pending).behavior,'deny');
    assert.equal(data.approval,null);
    assert.equal(data.receipt.accepted,false);
  }
});

test('reject compound, redirected, background, altered or hidden commands before asking',async t=>{
  const invalid=['','pwd ',' pwd','PWD','pwd\n','pwd\r\nls','pwd && ls','pwd; ls','pwd | ls','pwd > a',
    'pwd&','pwd #test','pwd\t','pwd\u200b','pwd\u202e','ls -la','ls ../','cd .','git status --short',
    '$(pwd)','ls -1\n','ls --color','ls *',null,{},['pwd']];
  for (const input of [...invalid.map(command=>({command})),null,{}, {command:'pwd',timeout:0},
      {command:'pwd',timeout:30001},{command:'pwd',timeout:2.5},{command:'pwd',timeout:'100'},
      {command:'pwd',run_in_background:true},{command:'pwd',run_in_background:0},
      {command:'pwd',dangerouslyDisableSandbox:true},{command:'pwd',cwd:os.tmpdir()},
      {command:'pwd',description:'\u202e'},{command:'pwd',description:'x'.repeat(257)}]) {
    const {data,before,ask}=setup(t);
    assert.equal(await before(input),'deny');
    assert.equal((await ask(input)).behavior,'deny');
    assert.ok(!data.approval);
  }
});

test('shell rejects absent hooks and detects changes between the hook, the callback and Allow',async t=>{
  const input={command:'pwd'};
  const missing=setup(t);
  assert.equal((await missing.ask(input)).behavior,'deny');
  for (const changed of [{command:'ls'},{command:'pwd',timeout:1}]) {
    const {before,ask}=setup(t);
    assert.equal(await before(input),'ask');
    assert.equal((await ask(changed)).behavior,'deny');
  }
  for (const swap of [true,false]) {
    const {cwd,before,ask,gate,reply,data}=setup(t);
    assert.equal(await before(input),'ask');
    const pending=ask(input);
    if (swap) {
      const temp=path.join(cwd,'..','sdk-original-'+randomUUID());
      fs.renameSync(cwd,temp);
      fs.mkdirSync(cwd);
      t.after(()=>fs.rmdirSync(temp));
    } else data.approval.input.command='ls';
    assert.equal(gate.decide(reply()),false);
    assert.equal((await pending).behavior,'deny');
    assert.equal(data.receipt.accepted,false);
  }
});
