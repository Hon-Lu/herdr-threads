import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileTools } from './file-tools.mjs';
import { developmentTool } from '../../threads/mods/timeline-terminal-chat/providers/sdk-tools.js';
import { validate, projection } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

const shell = {command:'node --test',description:'Run tests',run_in_background:true,timeout:120000};
function harness(t, options={}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'tl-development-'));
  const file = path.join(cwd,'demo.js');
  fs.writeFileSync(file,'draft');
  const turn = {uuid:randomUUID(),text:'start',role:'user',answer:'',at:Date.now(),status:'running'};
  const controls = {mode:'default',model:'haiku',effort:'low',modes:[],models:[],commands:[],tasks:[],mcp:[]};
  const data = {v:1, address:'t1', pid:7, session:randomUUID(), state:'working', offline:true,
    revision:1,sequence:0,receipt:{accepted:false},turns:[turn],controls,develop:true,...options};
  const abort = new AbortController();
  const gate = fileTools({cwd,data,active:()=>turn,ttl:5000,state:s=>{data.state=s;},publish(){},log(){}});
  const hook = gate.options.hooks.PreToolUse[0].hooks[0];
  const before = async (name,input,id='one',patch={}) => {
    const x = await hook({session_id:data.session,cwd,permission_mode:controls.mode,
      tool_name:name,tool_input:input,tool_use_id:id,...patch});
    return x.hookSpecificOutput?.permissionDecision;
  };
  const ask = (name,input,id='one',patch={}) =>
    gate.options.canUseTool(name,input,{signal:abort.signal,toolUseID:id,...patch});
  const approve = (patch={}) => gate.decide({type:'decide',allow:true,uuid:turn.uuid,
    approval:data.approval?.id,toolId:data.approval?.toolId,...patch});
  t.after(()=>{
    abort.abort();
    gate.cancel();
    fs.unlinkSync(file);
    fs.rmdirSync(cwd);
  });
  return {cwd,file,turn,data,gate,before,ask,approve};
}

test('only an explicitly enabled dedicated local worker advertises project tools',async t=>{
  for (const flags of [{develop:false},{develop:'true'},{remote:true},{remoteMachine:'home'},{machine:'home'},{remoteText:true}]) {
    const h=harness(t,flags);
    assert.deepEqual(h.gate.options.tools,[]);
    assert.equal(await h.before('Bash',shell),'deny');
    assert.equal((await h.ask('Bash',shell)).behavior,'deny');
  }
  const h=harness(t);
  assert.equal(await h.before('Skill',{skill:'example'}),'deny');
  h.turn.role='peer';
  for (const name of h.gate.options.tools) {
    assert.equal(await h.before(name,{}),'deny');
    assert.equal((await h.ask(name,{})).behavior,'deny');
  }
  assert.equal(h.data.approval,undefined);
});

test('local tool approvals are bound to exact events, visible in the ledger only after a decision',async t=>{
  for (const [name,input] of [
    ['Bash',shell],['Bash',{command:'npm run build\nnpm test'}],
    ['Grep',{pattern:'class ',output_mode:'content',glob:'**/*.ts','-i':true,'-n':true,context:5}],
    ['Glob',{pattern:'**/*.{ts,mjs}',path:'.'}],['Skill',{skill:'project:review',args:'src'}],
    ['EnterPlanMode',{}],['ExitPlanMode',{plan:'Update the file',allowedPrompts:[{tool:'Bash',prompt:'Run tests'}]}],
    ['Agent',{prompt:'Check the code',description:'Review changes',subagent_type:'Explore'}],
  ]) {
    const h=harness(t,{projectSettings:true});
    assert.ok(developmentTool(name));
    assert.equal(await h.before(name,input),'ask');
    const approval=h.ask(name,input);
    assert.equal(h.data.state,'blocked');
    assert.deepEqual(h.data.approval.input,input);
    validate(h.data,'t1',7);
    assert.ok(!projection(h.data).rows.some(r=>r.items?.some(s=>s.tool)));
    assert.equal(h.approve({input:{command:'other'}}),true);
    assert.deepEqual(await approval,{behavior:'allow',updatedInput:input});
    assert.equal(h.approve(),false);
    h.gate.result({tool_use_id:'one',content:'result'});
    assert.equal(h.turn.tools[0].status,'ok');
    assert.ok(projection(h.data).rows.some(r=>r.items?.some(s=>s.tool?.name===name)));
  }
});

test('unknown parameters, permission escalation, hidden controls and off-project paths fail closed',async t=>{
  const h=harness(t);
  for (const [name,input] of [
    ['Other',{}],['Bash',{command:'test',dangerouslyDisableSandbox:true}],['Bash',{command:'ex\u202eample'}],
    ['Glob',{pattern:'../../*'}],['Glob',{pattern:'*',path:'..'}],['Grep',{pattern:'x',glob:'../*.env'}],
    ['Grep',{pattern:'x','-i':'true'}],['Grep',{pattern:'x',path:os.tmpdir()}],
    ['Read',{file_path:'.env'}],['Write',{file_path:'.git/config',content:'test'}],
    ['Agent',{description:'review',prompt:'go',mode:'bypassPermissions'}],
    ['EnterPlanMode',{hidden:true}],['ExitPlanMode',{allowedPrompts:[{tool:'Other',prompt:'try'}]}],
    ['AskUserQuestion',{questions:[],answers:{x:'y'}}],
  ]) {
    assert.equal(await h.before(name,input,randomUUID()),'deny',name);
    assert.ok(!h.data.approval);
  }
});

test('acceptEdits defers to the SDK only for checked workspace edits or creation by a local user',async t=>{
  const h=harness(t);
  h.data.controls.mode='acceptEdits';
  const edit={file_path:h.file,old_string:'draft',new_string:'next'};
  assert.equal(await h.before('Edit',edit),undefined);
  assert.equal(h.turn.tools[0].status,'running');
  assert.deepEqual(h.turn.tools[0].input,edit);
  // An SDK prompt still wins over the local policy.
  const approval=h.ask('Edit',edit);
  assert.equal(h.data.state,'blocked');
  assert.ok(h.approve({allow:false}));
  assert.equal((await approval).behavior,'deny');
  const write={file_path:'new.md',content:'new'};
  assert.equal(await h.before('Write',write,'two'),undefined);
  h.gate.result({tool_use_id:'two',content:'created'});
  assert.equal(h.turn.tools[1].status,'ok');
  assert.equal(await h.before('Write',{...write,file_path:h.file},'three'),'ask');
  assert.equal(await h.before('Write',{...write,file_path:'.env'},'four'),'deny');
  assert.equal(await h.before('Edit',edit,'five',{permission_mode:'default'}),'ask');
  assert.equal(await h.before('Edit',edit,'six',{permission_mode:'plan'}),'deny');
  assert.equal(await h.before('Bash',shell,'seven'),'ask');
});

test('reviewing a replacement requires the full previous file and rechecks it before approval',async t=>{
  const h=harness(t);
  const input={file_path:h.file,content:'new'};
  assert.equal(await h.before('Write',input),'ask');
  const approval=h.ask('Write',input);
  assert.equal(h.data.approval.previous,'draft');
  fs.writeFileSync(h.file,'updated');
  assert.equal(h.approve(),false);
  assert.equal((await approval).behavior,'deny');
  assert.equal(h.turn.tools[0].status,'denied');
  assert.equal(fs.readFileSync(h.file,'utf8'),'updated');
});

test('plan mode refuses changes, shell, agents and tool grants on old requests',async t=>{
  const h=harness(t);
  assert.equal(await h.before('Bash',shell),'ask');
  const approval=h.ask('Bash',shell);
  h.data.controls.mode='plan';
  assert.equal(h.approve(),false);
  assert.equal((await approval).behavior,'deny');
  for(const [name,input] of [['Bash',shell],['Write',{file_path:'new',content:'x'}],
      ['Agent',{description:'demo',prompt:'go'}],['EnterPlanMode',{}]])
    assert.equal(await h.before(name,input,randomUUID()),'deny');
  assert.equal(await h.before('Read',{file_path:h.file},'two'),'ask');
  assert.equal(await h.before('ExitPlanMode',{plan:'Resume edits'},'three'),'ask');
});

test('an MCP operation needs an opt-in, the same SDK provenance and a separate local decision',async t=>{
  const name='mcp__demo__ping', input={id:1}, server={name:'demo',source:'project'};
  const h=harness(t,{projectSettings:true});
  assert.equal(await h.before(name,input,'one',{mcp_server:server}),'deny');
  h.data.mcpEnabled=true;
  assert.equal(await h.before(name,input,'two'),'deny');
  assert.equal(await h.before('Bash',shell,'three',{mcp_server:server}),'deny');
  assert.equal(await h.before(name,{password:'secret'},'four',{mcp_server:server}),'deny');
  assert.equal(await h.before(name,input,'five',{mcp_server:server}),'ask');
  assert.equal((await h.ask(name,input,'five',{mcpServer:{...server,source:'plugin'}})).behavior,'deny');
  assert.equal(await h.before(name,input,'six',{mcp_server:server}),'ask');
  const approval=h.ask(name,input,'six',{mcpServer:server});
  assert.deepEqual(h.data.approval.server,server);
  h.data.mcpEnabled=false;
  assert.equal(h.approve(),false);
  assert.equal((await approval).behavior,'deny');
});

test('hook mismatches or nesting without an approved Agent cannot open an approval',async t=>{
  const h=harness(t);
  assert.equal((await h.ask('Bash',shell)).behavior,'deny');
  assert.equal(await h.before('Bash',shell,'two'),'ask');
  assert.equal((await h.ask('Bash',{command:'other'},'two')).behavior,'deny');
  assert.equal(await h.before('Bash',shell,'three',{session_id:randomUUID()}),'deny');
  assert.equal(await h.before('Bash',shell,'four',{cwd:os.tmpdir()}),'deny');
  assert.equal(await h.before('Bash',shell,'five',{agent_id:'child'}),'deny');
  const agent={description:'Review code',prompt:'Read tests'};
  assert.equal(await h.before('Agent',agent,'six'),'ask');
  const request=h.ask('Agent',agent,'six');
  assert.ok(h.approve());
  assert.equal((await request).behavior,'allow');
  const read={file_path:h.file};
  assert.equal(await h.before('Read',read,'seven',{agent_id:'child'}),'ask');
  const nested=h.ask('Read',read,'seven',{agentID:'child'});
  assert.equal(h.data.approval.agent,'child');
  assert.ok(h.approve());
  assert.equal((await nested).behavior,'allow');
});

test('answers must map each prompt to displayed choices instead of a model-supplied payload',async t=>{
  const h=harness(t);
  const options = [{label:'One',description:'first'},{label:'Two',description:'second'}];
  const input={questions:[{header:'Pick one',question:'Which?',multiSelect:false,options},
    {header:'Pick features',question:'What?',multiSelect:true,options}]};
  assert.equal(await h.before('AskUserQuestion',input),'ask');
  const approval=h.ask('AskUserQuestion',input);
  for(const answers of [undefined,{}, {'Which?':'One','What?':'Unknown'}, {'Which?':'One, Two','What?':'One'}]) {
    assert.equal(h.approve({answers}),false);
    assert.equal(h.data.state,'blocked');
  }
  const answers={'Which?':'Two','What?':'One, Two'};
  assert.equal(h.approve({answers}),true);
  assert.deepEqual(await approval,{behavior:'allow',updatedInput:{...input,answers}});
});

test('only successful, applied SDK patches for the reviewed file reach the ledger', async t=>{
  const h=harness(t);
  const input={file_path:h.file,old_string:'before',new_string:'after'};
  const native={filePath:h.file,originalFile:'DO_NOT_SAVE',structuredPatch:[
    { lines:[' private context','-before','+after',' unchanged'] },
    { lines:['-old','+new'] },
  ]};
  async function run(receipt, allow=true, is_error=false) {
    const id=randomUUID();
    assert.equal(await h.before('Edit',input,id),'ask');
    const approval=h.ask('Edit',input,id);
    assert.ok(h.approve({allow}));
    await approval;
    h.gate.result({tool_use_id:id,content:'result',is_error},receipt);
    return h.turn.tools.at(-1);
  }
  const ok=await run(native);
  assert.deepEqual(ok.diff,{lines:['-before','+after','-old','+new'],add:2,del:2,total:4,shortened:0});
  const rows=projection(h.data).rows;
  assert.ok(rows.some(r=>r.items?.some(s=>s.tool?.diff===ok.diff)));
  assert.equal((await run(native,false)).diff,undefined);
  assert.equal((await run(native,true,true)).diff,undefined);
  const staged=await run({...native,staged:true});
  assert.equal(staged.status,'unknown');
  assert.equal(staged.diff,undefined);
  assert.equal((await run({...native,filePath:'other.js'})).diff,undefined);
  assert.equal((await run({...native,structuredPatch:[]})).diff,undefined);
  assert.equal((await run({...native,structuredPatch:[{lines:['-api_key=secret']}]})).diff,undefined);
  assert.ok(!/DO_NOT_SAVE|private context|api_key/.test(JSON.stringify(h.data)));
});

test('confirmed file diffs retain true counts but bound lines and bytes in the worker snapshot',async t=>{
  const h=harness(t);
  const request={file_path:h.file,old_string:'a',new_string:'b',replace_all:true};
  assert.equal(await h.before('Edit',request),'ask');
  const pending=h.ask('Edit',request);
  assert.ok(h.approve());
  await pending;
  const lines=Array.from({length:300},()=>['-'+'a'.repeat(1000),'+'+'b'.repeat(1000)]).flat();
  h.gate.result({tool_use_id:'one',content:'applied'},{filePath:h.file,structuredPatch:[{lines}]});
  const {diff}=h.turn.tools[0];
  assert.equal(diff.total,600);
  assert.equal(diff.add,300);
  assert.equal(diff.del,300);
  assert.ok(diff.lines.length<600 && diff.shortened>0);
  assert.ok(Buffer.byteLength(JSON.stringify(diff.lines))<8250);
});
