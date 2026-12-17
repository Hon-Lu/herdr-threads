import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localControls} from './controls.mjs';
import {localCommand, projection} from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

function create(){
  const data={develop:true,state:'idle',projectSettings:true,mcpEnabled:true,queue:[]};
  const controls=localControls(data);
  controls.init({commands:[{name:'acme:check'},{name:'clear'},{name:'tty-only'}],
    models:[{value:'haiku',supportedEffortLevels:['low','medium']},{value:'sonnet',supportedEffortLevels:['medium']}]});
  return {data,controls,c:data.controls};
}

test('control changes require an available model, effort and explicit supported mode',async()=>{
  const {data,controls,c}=create();
  const changed=[];
  const host={setModel:v=>changed.push(v),applyFlagSettings:o=>changed.push(o.effortLevel),setPermissionMode:m=>changed.push(m)};
  for (const patch of [{mode:'bypassPermissions'},{model:'unknown'},{model:'sonnet'},{effort:'max'},
    {model:'haiku',mode:'plan'},{allow:true},{mode:'auto'},null]) assert.equal(await controls.apply(host,patch),false);
  data.state='working';
  assert.equal(await controls.apply(host,{mode:'plan'}),false);
  data.state='done';
  for (const patch of [{effort:'medium'},{model:'sonnet'},{mode:'plan'}]) assert.ok(await controls.apply(host,patch));
  assert.deepEqual(changed,['medium','sonnet','plan']);
  assert.equal(c.model,'sonnet');
  await assert.rejects(controls.apply({setPermissionMode(){throw Error('unavailable');}},{mode:'default'}));
  assert.equal(c.mode,'plan');
  controls.event({type:'system',subtype:'status',permissionMode:'default'});
  assert.equal(c.mode,'default');
});

test('skills are project opt-in, excluding terminal-only commands, peers and file mentions',()=>{
  const {data,controls,c}=create();
  controls.event({type:'system',subtype:'init',terminal_slash_commands:['tty-only']});
  assert.deepEqual(c.commands.map(q=>q.name),['acme:check']);
  assert.ok(controls.native('/acme:check report','user'));
  for(const value of ['/clear','/tty-only','/unknown','/acme:check @x','!x',' @a.txt']) assert.equal(controls.native(value,'user'),false);
  assert.equal(controls.native('/acme:check','peer'),false);
  data.projectSettings=false;
  assert.equal(controls.native('/acme:check','user'),false);
});

test('SDK background task events cannot roll back a newer run, stop addresses only a live task',async()=>{
  const {controls,c}=create();
  const task={type:'system',task_id:'task1',description:'compile'};
  controls.event({...task,subtype:'task_started',run_id:'002'});
  controls.event({...task,subtype:'task_notification',status:'completed',run_id:'001'});
  assert.equal(c.tasks[0].status,'running');
  const stopped=[];
  const query={stopTask:id=>stopped.push(id)};
  assert.ok(await controls.apply(query,{stopTask:'task1'}));
  controls.event({...task,subtype:'task_notification',status:'stopped',run_id:'002'});
  assert.equal(await controls.apply(query,{stopTask:'task1'}),false);
  assert.deepEqual(stopped,['task1']);
  controls.event({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'job',description:'job'}]});
  assert.equal(c.tasks.at(-1).id,'job');
  controls.event({type:'system',subtype:'background_tasks_changed',tasks:[]});
  assert.equal(c.tasks.some(t=>t.id==='job'),false);
});

test('cache and main usage are distinct from task activity and limit metadata',()=>{
  const {controls,c}=create();
  controls.usage({usage:{input_tokens:17,cache_read_input_tokens:130,cache_creation_input_tokens:5,output_tokens:11},
    modelUsage:{sample:{contextWindow:200000}},total_cost_usd:.05});
  assert.equal(c.usage.context,163);
  assert.equal(c.usage.window,200000);
  controls.event({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',status:'allowed',utilization:.23}});
  controls.event({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',status:'allowed',utilization:.24}});
  assert.equal(c.limits.length,1);
  assert.equal(c.limits[0].utilization,.24);
  controls.usage({usage:{input_tokens:3},total_cost_usd:.07});
  assert.equal(c.usage.input,3);
  assert.ok(Math.abs(c.usage.cost-.02)<1e-6);
});

test('steering never silently queues an unsupported message or targets a peer',()=>{
  const {data}=create();
  data.turns=[{uuid:'first',role:'user',text:'initial',answer:'hello',status:'running'}];
  data.state='working';
  const r=localCommand(data,'steer','example');
  assert.equal(r.uuid,'first');
  for (const patch of [{remoteText:true},{remoteMachine:'home'},{locked:true},{configuring:true},{queuePaused:true}])
    assert.equal(localCommand({...data,...patch},'steer','example'),null);
  data.steering={uuid:'second',text:'example'};
  assert.equal(localCommand(data,'steer','example'),null);
  assert.deepEqual(projection(data).rows.filter(t=>t.kind==='user').map(t=>t.key),['first','second']);
  delete data.steering;
  data.turns[0].role='peer';
  assert.equal(localCommand(data,'steer','example'),null);
});
