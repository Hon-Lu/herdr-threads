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
      messages:async({last})=>(options.rows || []).slice(-last),
    },
    prompt:{async submit(p) {submits.push(p);return options.answer?.(p) ?? {text:p.text};}},
    turn:{async abort({turnId}) {stops.push(turnId);}},
    command:{
      async list() {
        return [{name:'sample:qa',source:'plugin'},{name:'review',source:'user'},
          {name:'mcp',source:'builtin'},{name:'not a command',source:'plugin'}];
      },
      async run(p) {commands.push(p);return {};},
    },
  };
  register((event,fn)=>{hooks[event]=fn;});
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
    files.set(path+'/c'+seq+'.json',JSON.stringify({session,seq,id:requestId(seq),at:Date.now(),type,text,...more}));
    await pump();
    await pump();
  }
  await pump();
  return {fire,pump,send,submits,commands,stops,tape,files,api,enabled:()=>!!tick,
    latest:type=>tape.findLast(r=>r.type===type)};
}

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
