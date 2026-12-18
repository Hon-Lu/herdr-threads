// Portable tests for the Claude Code Mod event protocol. The real-CLI path
// (module validation, PTY interaction and permissions) is in ../cli_proof.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';

const source = fs.readFileSync(new URL('hooks/register.js',import.meta.url),'utf8');
const path = 'C:\\private\\cli-012abc/bridge';
const session = randomUUID();
const nativeId = randomUUID();
const requestId = n => 'm01q9su1-mdi2d3kpnr-' + n;

async function fixture(options={}) {
  const files = options.files ?? new Map([[path+'/binding.json',JSON.stringify({session})]]);
  const {register} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')+'#'+randomUUID());
  const hooks = {}, submits = [], commands = [], stops = [], tape = [];
  let tick, seq=0, cursor=0;
  const api = {
    plugin:{root:options.root ?? 'C:\\private\\cli-012abc'},
    fs:{
      async exists(f) {return files.has(f);},
      async stat(f) {
        return {kind:f===path?'dir':'file',size:files.get(f)?.length || 0,isLink:options.link===f};
      },
      async read(f) {return files.get(f);},
      async write(f,s,condition) {
        if (condition?.ifVersion===0 && files.has(f)) return {isSet:false};
        files.set(f,s);
        return {isSet:true};
      },
      async rename(from,to) {
        if (!files.has(from)) throw Error('no file');
        files.set(to,files.get(from));
        files.delete(from);
      },
      async remove(f) { files.delete(f); },
    },
    clock:{every(ms,fn) {tick=fn;return {cancel() {tick=undefined;}};}},
    session:{
      id:async()=>nativeId,
      model:async()=>'haiku',
      usage:async args=>{
        assert.deepEqual(args,{breakdown:'summary'});
        return {context:{breakdown:{skills:{skillFrontmatter:options.skills}}}};
      },
      messages:async({last})=>(options.rows || []).slice(-last),
    },
    prompt:{async submit(p) {submits.push(p);return options.answer?.(p) ?? {text:p.text};}},
    turn:{async abort({turnId}) {stops.push(turnId);}},
    command:{
      async list() {
        return options.commands ?? [{name:'sample:qa',source:'plugin'},{name:'review',source:'user'},
          {name:'mcp',source:'builtin'},{name:'not a command',source:'plugin'}];
      },
      async run(p) {commands.push(p);return {};},
    },
  };
  register((event,match,fn)=>{hooks[fn && match.key ? event+'.'+match.key:event]=fn ?? match;});
  const fire = (type,data,next=x=>x) => hooks[type](api,data,next);
  await fire('session.start',{surface:'terminal',isInteractive:options.interactive ?? true});
  async function pump() {
    await tick?.();
    await new Promise(resolve => setImmediate(resolve));
    for (;;) {
      const f = path+'/e'+(cursor+1)+'.json';
      if (!files.has(f)) break;
      const row=JSON.parse(files.get(f));
      assert.equal(row.session,session);
      assert.equal(row.seq,++cursor);
      tape.push(...row.events);
      files.delete(f);
    }
  }
  async function send(type,text,more={}) {
    seq++;
    files.set(path+'/c'+seq+'.json',JSON.stringify({session,nativeId,generation:0,seq,id:requestId(seq),at:Date.now(),type,text,...more}));
    await pump();
    await pump();
  }
  await pump();
  return {fire,pump,send,submits,commands,stops,tape,files,api,enabled:()=>!!tick,
    latest:type=>tape.findLast(r=>r.type===type)};
}

test('native panels use built-ins only, never submit prompt text or answer a waiting permission', async()=>{
  const f=await fixture({commands:[{name:'model',source:'builtin'},{name:'tasks',source:'user'},{name:'exit',source:'builtin'}]});
  assert.deepEqual(f.latest('session.metadata').panels,['model']);
  for (const fields of [{panel:'tasks'},{panel:'exit'},{panel:'model',args:'other'},{panel:'model',text:'other'}]) {
    await f.send('panel',undefined,fields);
    assert.equal(f.latest('receipt').ok,false);
  }
  f.fire('session.state',{status:'waiting',waitingFor:'permission prompt'});
  await f.send('panel',undefined,{panel:'model'});
  assert.equal(f.latest('receipt').ok,false);
  f.fire('session.state',{status:'idle'});
  f.api.session.model=async()=>'haiku-new';
  await f.send('panel',undefined,{panel:'model'});
  assert.equal(f.latest('receipt').ok,true);
  assert.deepEqual(f.commands,[{command:'model',args:''}]);
  assert.equal(f.latest('session.metadata').model,'haiku-new');
  assert.deepEqual(f.submits,[]);
  f.fire('turn.start',{turnId:'from-phone',text:'check'});
  await f.send('panel',undefined,{panel:'model'});
  assert.equal(f.latest('receipt').ok,false);
  assert.equal(f.commands.length,1);
});

test('only currently advertised skills and commands, including built-in skills, user commands and MCP prompts',async()=>{
  const commands=[
    ...Array.from({length:150},(_,i)=>({name:'user-'+i,source:'user'})),
    {name:'review',source:'builtin'},{name:'mcp__chrome__open',source:'mcp'},
    {name:'untrusted',source:'builtin'},{name:'plugin:qa',source:'plugin'},{name:'invisible',source:'other'},
  ];
  const f=await fixture({commands,skills:[{name:'review',source:'built-in'}]});
  const advertised=f.latest('session.metadata').commands.map(c=>c.name);
  assert.deepEqual(advertised.slice(149),['user-149','review','mcp__chrome__open','plugin:qa']);
  await f.send('command','/review');
  assert.equal(f.latest('receipt').ok,true);
  await f.send('command','/mcp__chrome__open args');
  assert.deepEqual(f.commands.at(-1),{command:'mcp__chrome__open',args:'args'});
  commands.length=0;
  f.fire('state.set.plugins',{});
  await f.pump();
  await f.send('command','/review');
  assert.equal(f.latest('receipt').ok,false);
  assert.equal(f.commands.length,2);
  f.fire('state.set.mode',{value:'plan'});
  f.fire('state.set.servers',{value:[{name:'console',state:'connected',config:'omit'}]});
  await f.pump();
  assert.ok(f.tape.some(r=>r.permissionMode==='plan'));
  assert.deepEqual(f.tape.find(r=>r.mcp)?.mcp,[{name:'console',status:'connected'}]);
});

test('only structured, matched background events can start and finish a task',async()=>{
  const f=await fixture();
  const tool={tool:'Bash',tool_use_id:'tracked',description:'Check project'};
  await f.fire('tool.call',tool,()=>({text:'Command running in background with ID: fake'}));
  await f.pump();
  assert.equal(f.latest('task.start'),undefined);
  await f.fire('tool.call',tool,()=>({result:{backgroundTaskId:'job1'}}));
  await f.pump();
  assert.equal(f.latest('task.start').id,'job1');
  const render=(kind,id)=>f.fire('ui.render',{props:{origin:{kind},task:{id:'job1',toolUseId:id,status:'completed'}}});
  render('composer','tracked');
  render('task-notification','other');
  await f.pump();
  assert.equal(f.latest('task.status'),undefined);
  render('task-notification','tracked');
  render('task-notification','tracked');
  await f.pump();
  assert.equal(f.tape.filter(e=>e.type==='task.status').length,1);
  assert.equal(f.latest('task.status').status,'completed');
  f.api.agent={list:async()=>[{id:'job2',taskStatus:'killed'}]};
  await f.fire('agent.spawn',{background:true,tool_use_id:'agent-op'},()=>({agentId:'job2'}));
  await f.pump();
  assert.equal(f.latest('task.start').kind,'agent');
  assert.equal(f.latest('task.status').status,'killed');
});

test('native monitor, workflow and asynchronous skill IDs stay separate from user tasks',async()=>{
  const f=await fixture();
  for (const [tool,result] of [
    ['Monitor',{taskId:'watch'}],
    ['Workflow',{taskId:'flow',workflowName:'build'}],
    ['Skill',{agentId:'qa',background:true,commandName:'qa'}],
    ['McpEvents',{subscription:{taskId:'push'}}],
    ['TaskCreate',{taskId:'ignore'}],
    ['TaskStop',{task_id:'watch'}],
  ]) await f.fire('tool.call',{tool,tool_use_id:'id-'+tool},()=>({result}));
  await f.pump();
  assert.deepEqual(f.tape.filter(e=>e.type==='task.start').map(e=>e.id),['watch','flow','qa','push']);
  assert.equal(f.latest('task.status').id,'watch');
  assert.equal(f.latest('task.status').status,'killed');
});

test('clear and resume rotate native owner only, reject stale commands even after A → B → A',async()=>{
  const old={role:'user',text:'Saved on original'};
  const f=await fixture({rows:[old]});
  const nextId=randomUUID();
  let active=nativeId;
  f.api.session.id=async()=>active;
  const change=(id,reason,options)=>f.fire('session.load',options,async()=>{
    await f.fire('session.end',{sessionId:active,reason});
    active=id;
    return {id};
  });
  await change(nextId,'clear',{messages:[]});
  await f.pump();
  const clear=f.latest('session.switch');
  assert.deepEqual([clear.previousId,clear.nativeId,clear.generation,clear.rows],[nativeId,nextId,1,[]]);
  assert.equal(f.latest('session.end'),undefined);
  assert.equal('resumed' in clear,false);
  assert.ok(f.tape.indexOf(f.latest('session.metadata'))>f.tape.indexOf(clear));
  await f.send('send','old');
  await f.send('send','no session',{nativeId:undefined,generation:1});
  await f.send('panel',undefined,{nativeId:nextId,generation:undefined,panel:'mcp'});
  assert.equal(f.latest('receipt').ok,false);
  assert.deepEqual(f.commands,[]);
  assert.deepEqual(f.submits,[]);
  await f.send('send','good',{nativeId:nextId,generation:1});
  assert.equal(f.latest('receipt').ok,true);
  await change(nativeId,'resume',{id:nativeId});
  await f.pump();
  const resume=f.latest('session.switch');
  assert.deepEqual([resume.previousId,resume.nativeId,resume.generation],[nextId,nativeId,2]);
  assert.equal(resume.resumed,true);
  assert.deepEqual(resume.rows.map(row=>row.text),[old.text]);
  assert.equal(f.tape.filter(row=>row.type==='session.switch').length,2);
  await f.send('send','same UUID, stale generation');
  assert.equal(f.latest('receipt').ok,false);
  await f.send('send','fresh',{generation:2});
  assert.deepEqual(f.submits.map(p=>p.text),['good','fresh']);
});

test('branch preserves native rows under its confirmed new UUID and skips stale turn completions',async()=>{
  const f=await fixture({rows:[{role:'user',text:'original'}]});
  await f.fire('turn.start',{turnId:'old',text:'original'});
  const id=randomUUID();
  await f.fire('session.load',{messages:[{role:'user',handle:'pinned'}]},async()=>{
    await f.fire('session.end',{sessionId:nativeId,reason:'resume'});
    f.api.session.id=async()=>id;
    return {id};
  });
  await f.fire('turn.complete',{turnId:'old',answer:'delayed'});
  await f.pump();
  assert.equal(f.latest('turn.complete'),undefined);
  const change=f.latest('session.switch');
  assert.equal(change.nativeId,id);
  assert.equal('resumed' in change,false);
  assert.equal(change.rows[0].text,'original');
  await f.send('send','after branch',{nativeId:id,generation:1});
  assert.equal(f.latest('receipt').ok,true);
});

test('verified rewind refreshes history and fences delayed results from previous generation',async()=>{
  const f=await fixture();
  let finishPanel,finishTool;
  f.api.command.run=()=>new Promise(resolve=>{finishPanel=resolve;});
  await f.send('panel',undefined,{panel:'mcp'});
  assert.equal(typeof finishPanel,'function');
  const tool=f.fire('tool.call',{tool:'Read',tool_use_id:'old'},
    ()=>new Promise(resolve=>{finishTool=resolve;}));
  f.api.session.messages=async()=>[{role:'user',text:'Retained after rewind'}];
  await f.fire('session.load',{id:nativeId,messages:[]},()=>({id:nativeId}));
  finishPanel({});
  finishTool({text:'prior generation'});
  await tool;
  await f.pump();
  const rewind=f.latest('session.switch');
  assert.equal(rewind.nativeId,nativeId);
  assert.equal('resumed' in rewind,false);
  assert.equal(rewind.generation,1);
  assert.equal(rewind.rows[0].text,'Retained after rewind');
  assert.equal(f.latest('receipt'),undefined);
  assert.equal(f.latest('tool.result'),undefined);
  await f.send('send','new',{generation:1});
  assert.equal(f.latest('receipt').ok,true);
});

test('skipped load retains identity, ambiguous loads detach without blocking Claude',async()=>{
  const f=await fixture();
  await f.fire('session.load',{id:randomUUID()},()=>({skip:'cancelled'}));
  await f.send('send','retained');
  assert.equal(f.latest('receipt').ok,true);
  assert.equal(f.latest('session.switch'),undefined);
  for (const failure of ['missing end','unexpected end','conflicting target','unavailable getter']) {
    const g=await fixture(),id=randomUUID();
    const result=await g.fire('session.load',{id},async()=>{
      if (failure!=='missing end') await g.fire('session.end',{
        sessionId:nativeId,reason:failure==='unexpected end'?'exit':'resume',
      });
      g.api.session.id=async()=>{
        if (failure==='unavailable getter') throw Error('read failure');
        return failure==='conflicting target'?randomUUID():id;
      };
      return {id};
    });
    await g.pump();
    assert.equal(result.id,id);
    assert.equal(g.enabled(),false,failure);
    assert.equal(g.latest('session.switch'),undefined);
    assert.ok(g.latest('session.load') || g.latest('session.end'));
  }
});

test('interactive-only, private launch path, no session recovery from a stale copy',async()=>{
  const f=await fixture();
  assert.equal(f.latest('session.start').nativeId,nativeId);
  for(const setup of [{files:f.files},{interactive:false},{root:'workspace'}, {link:path},{link:path+'/binding.json'}]) {
    const x=await fixture(setup);
    assert.equal(x.enabled(),false);
    assert.equal(x.tape.length,0);
  }
  assert.deepEqual([...f.files.keys()],[path+'/binding.json',path+'/boot.lock']);
});

test('command IDs, deadline, turn and session checks protect against duplicate or stale delivery',async()=>{
  const f=await fixture();
  await f.send('send','one');
  assert.deepEqual(f.submits,[{text:'one',asUser:true,wait:true}]);
  await f.send('send','duplicate',{id:requestId(1)});
  await f.send('send','expired',{at:Date.now()-20000});
  await f.send('stop','',{turnId:'other'});
  await f.send('steer','too late',{turnId:'other'});
  assert.deepEqual(f.tape.filter(e=>e.type==='receipt').map(r=>r.ok),[true,false,false,false,false]);
  assert.equal(f.stops.length,0);
  f.api.session.id=async()=>randomUUID();
  await f.send('send','moved session');
  assert.equal(f.latest('receipt').ok,false);
  assert.equal(f.submits.length,1);
  await f.send('send','foreign',{session:randomUUID()});
  assert.equal(f.enabled(),false);
});

test('whitelist only explicitly submitted prompt commands and recognize late skill turn',async()=>{
  const f=await fixture();
  assert.deepEqual(f.latest('session.metadata').commands.map(x=>x.name),['sample:qa','review']);
  for(const [type,text] of [['send','/review'],['send','!run'],['command','/mcp'],['command','/unknown'],['send','text\x1b']]) {
    await f.send(type,text);
    assert.equal(f.latest('receipt').ok,false);
  }
  assert.equal(f.submits.length+f.commands.length,0);
  await f.send('command','/sample:qa order 52');
  assert.deepEqual(f.commands,[{command:'sample:qa',args:'order 52'}]);
  await f.fire('turn.start',{text:'<command-name>/sample:qa</command-name>',turnId:'new'});
  await f.pump();
  assert.equal(f.latest('turn.start').id,f.latest('receipt').id);
});

test('stop remains independent of in-flight submit, dropped prompt never replays',async()=>{
  let resolve;
  const f=await fixture({answer:()=>new Promise(done=>{resolve=done;})});
  await f.fire('turn.start',{turnId:'actual',text:'one'});
  await f.send('steer','two',{turnId:'actual'});
  assert.equal(f.submits[0].wait,false);
  assert.equal(f.latest('receipt'),undefined);
  await f.send('stop','',{turnId:'actual'});
  assert.deepEqual(f.stops,['actual']);
  assert.equal(f.latest('receipt').ok,true);
  resolve({drop:'the session was stopped and nobody has sent input since'});
  await f.pump();
  await f.pump();
  assert.equal(f.latest('receipt').ok,false);
  assert.equal(f.latest('receipt').id,requestId(1));
  assert.equal(f.submits.length,1);
});

test('steer consumed between tool steps belongs to that turn and cannot claim a later matching prompt',async()=>{
  const f=await fixture();
  await f.fire('turn.start',{turnId:'first',text:'one'});
  await f.send('steer','clarify',{turnId:'first'});
  const receipt=f.latest('receipt');
  assert.equal(receipt.ok,true);
  assert.equal(receipt.turnId,'first');
  await f.fire('turn.complete',{turnId:'first',reason:'answer'});
  await f.fire('turn.start',{turnId:'second',text:'clarify'});
  await f.pump();
  assert.equal(f.latest('turn.start').id,undefined);
});

test('steer delivered after the turn ends belongs only to the new turn, before or after the receipt',async()=>{
  for (const receiptFirst of [true,false]) {
    let resolve;
    const f=await fixture({answer:()=>new Promise(done=>{resolve=done;})});
    await f.fire('turn.start',{turnId:'first',text:'one'});
    await f.send('steer','clarify',{turnId:'first'});
    await f.fire('turn.complete',{turnId:'first',reason:'answer'});
    const next=()=>f.fire('turn.start',{turnId:'second',text:'clarify'});
    if (!receiptFirst) await next();
    resolve({text:'clarify'});
    await f.pump();
    if (receiptFirst) await next();
    await f.pump();
    assert.equal(f.latest('receipt').turnId,receiptFirst ? undefined : 'second');
    assert.equal(f.latest('turn.start').id,requestId(1));
    assert.equal(f.tape.filter(e=>e.type==='receipt').length,1);
  }
});

test('stream passes every chunk once and never publishes private thinking, images or tool blobs',async()=>{
  const f=await fixture();
  const chunks=[{kind:'text',text:'A'},{kind:'thinking',text:'hidden-1'},{kind:'text',text:'字'}];
  const output={text:'A字'};
  let requests=0;
  const stream=f.fire('turn.step',{turnId:'main'},async function*() {
    ++requests;
    yield* chunks;
    return output;
  });
  for(const chunk of chunks) assert.equal((await stream.next()).value,chunk);
  assert.deepEqual(await stream.next(),{done:true,value:output});
  assert.equal(requests,1);
  const user={origin:{kind:'composer'},attachments:[{type:'image',filename:'hidden-2'}],text:'check'};
  assert.equal(f.fire('prompt.submit',user),user);
  const refusal={deny:'cancelled'};
  const call={tool:'Write',tool_use_id:'w',file_path:'shipping.md',content:'hidden-3'};
  assert.equal(await f.fire('tool.call',call,()=>refusal),refusal);
  await f.pump();
  assert.equal(f.latest('text').text,'A字');
  assert.equal(f.latest('prompt.submit').images,1);
  assert.equal(f.latest('tool.result').denied,true);
  assert.equal(f.latest('tool.result').ok,false);
  assert.doesNotMatch(JSON.stringify(f.tape),/hidden-/);
});

test('bounded startup history and terminal remains usable after bridge failure or session swap',async()=>{
  const rows=Array.from({length:300},(_,i)=>({role:'user',text:i+' '+ 'h'.repeat(50000)}));
  const f=await fixture({rows});
  const history=f.latest('session.start').rows;
  assert.ok(history.length && history.length<160);
  assert.match(history.at(-1).text,/^299 /);
  await f.fire('session.load',{},()=>({id:randomUUID()}));
  await f.pump();
  assert.equal(f.enabled(),false);
  assert.ok(f.latest('session.load'));
  const broken=await fixture();
  broken.api.fs.rename=async()=>{throw Error('disconnected');};
  await broken.send('send','never dispatch');
  assert.equal(broken.enabled(),false);
  assert.equal(broken.submits.length,0);
  const answer={deny:'user refused'};
  assert.equal(await broken.fire('tool.call',{tool:'Write'},()=>answer),answer);
});

test('resume keeps attachment-only turn boundaries and skips tool results recorded as user rows',async()=>{
  const f=await fixture({rows:[
    {role:'user',text:'first'},
    {role:'assistant',text:'',toolUses:[{tool:'Read',tool_use_id:'abc',input:{file_path:'shipping.md'}}]},
    {role:'user',text:'',toolResults:[{tool_use_id:'abc',text:'hidden-result'}]},
    {role:'assistant',text:'first answer'},
    {role:'user',text:'',uuid:'img',toolUses:[]},
    {role:'assistant',text:'second answer'},
  ]});
  const rows=f.latest('session.start').rows;
  assert.deepEqual(rows.filter(r=>r.role==='user').map(r=>r.text),['first','[Attachment]']);
  assert.equal(rows.at(-2).uuid,'img');
  assert.equal(rows[1].toolUses[0].tool,'Read');
  assert.doesNotMatch(JSON.stringify(rows),/hidden-result/);
});

test('resume normalizes whole skill wrappers but preserves copied snippets and assistant content',async()=>{
  const raw='<command-message>sample:qa</command-message>\n<command-name>/sample:qa</command-name>\n<command-args>hello world</command-args>';
  const f=await fixture({rows:[{role:'user',text:raw},{role:'assistant',text:raw},{role:'user',text:'example: '+raw}]});
  assert.deepEqual(f.latest('session.start').rows.map(r=>r.text),['/sample:qa hello world',raw,'example: '+raw]);
  await f.fire('turn.start',{text:raw,turnId:'one'});
  await f.pump();
  assert.equal(f.latest('turn.start').text,'/sample:qa hello world');
});

test('refuses linked input files and stale event staging files',async()=>{
  const bad=await fixture({link:path+'/c1.json'});
  await bad.send('send','never submitted');
  assert.equal(bad.enabled(),false);
  assert.equal(bad.submits.length,0);
  const other=await fixture();
  other.files.set(path+'/e2.tmp','existing');
  await other.fire('session.state',{status:'idle'});
  await other.pump();
  assert.equal(other.files.get(path+'/e2.tmp'),'existing');
  assert.equal(other.enabled(),false);
});

test('only native posted images use private preview sidecars and a refused media read never blocks the prompt',async()=>{
  const f=await fixture();
  let read=0;
  f.api.prompt.media=async ({id})=>{
    read++;
    if (id==='moved') throw Error('Expired');
    return {type:'image',mediaType:'image/png',size:3,base64:'YWJj'};
  };
  const source={origin:{kind:'composer'},text:'picture',attachments:[{type:'image',id:'only-local-handle'}]};
  assert.equal(await f.fire('prompt.submit',source),source);
  await f.pump();
  const e=f.latest('prompt.submit');
  assert.equal(e.images,1);
  assert.deepEqual(f.files.get(path+'/pic-'+e.group+'-0'),{base64:'YWJj'});
  assert.doesNotMatch(JSON.stringify(f.tape),/YWJj|only-local-handle/);
  const rejected={...source,attachments:[{type:'image',id:'moved'}]};
  assert.equal(await f.fire('prompt.submit',rejected),rejected);
  await f.pump();
  assert.equal(f.latest('prompt.submit').group,undefined);
  await f.fire('prompt.submit',{...source,origin:{kind:'plugin',name:'some-other-plugin'}});
  await f.fire('prompt.submit',{...source,attachments:Array(5).fill(source.attachments[0])});
  assert.equal(read,2);
});

test('file activity includes only bounded changed lines from a matching successful result',async()=>{
  const f=await fixture(), filePath='shipping.md', call={tool:'Edit',tool_use_id:'edit1',file_path:filePath};
  const run=async (e,body)=>{
    await f.fire('tool.call',e,()=>body);
    await f.pump();
    return f.latest('tool.result');
  };
  const result={filePath,originalFile:'never copy this',structuredPatch:[{lines:[' unchanged','-old','+new']}]};
  assert.deepEqual((await run(call,{result})).diff.lines,['-old','+new']);
  for (const blocked of [{...result,filePath:'other'}, {...result,staged:true},
    {...result,structuredPatch:[{lines:['+access_token=secret']}]}, {...result,structuredPatch:[{}]}])
    assert.equal((await run(call,{result:blocked})).diff,undefined);
  assert.equal((await run(call,{result,isError:true})).diff,undefined);
  const content='file\n'.repeat(300);
  const change=await run({...call,tool:'Write',content},{result:{filePath,type:'create',content}});
  assert.equal(change.diff.add,300);
  assert.equal(change.diff.lines.length,96);
  assert.doesNotMatch(JSON.stringify(f.tape),/never copy this|unchanged|access_token/);
  await run({tool:'AskUserQuestion',questions:[{question:'哪一種配送方式？'}]}, {result:{}});
  assert.equal(f.latest('tool.call').input.description,'哪一種配送方式？');
});
