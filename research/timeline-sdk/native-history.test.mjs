import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {validate, projection} from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import {projectHistory} from './native-history.mjs';

const session = randomUUID();
const record = (type, content, extra) => ({
  type, message:{role:type, content}, session_id:session, uuid:randomUUID(),
  parent_tool_use_id:null, parent_agent_id:null, ...extra,
});
const user = (content, extra) => record('user',content,extra);
const assistant = (content, extra) => record('assistant',content,extra);
const text = value => ({type:'text', text:value});
const use = (id, name, input) => ({type:'tool_use', id, name, input});
const result = (id, error=false) => ({type:'tool_result', tool_use_id:id, is_error:error, content:'SECRET RESULT'});

function read(messages) {
  const turns = projectHistory(messages,session);
  const data = {v:1,address:'t1',pid:12,nativeId:session,session:randomUUID(),state:'idle',
    revision:1,sequence:0,offline:true,turns};
  validate(data,'t1',12);
  assert.ok(turns.every(t=>t.restored && !t.stop && !t.approval && t.status !== 'running'));
  return {turns,...projection(data)};
}

test('native prompts, duplicate text, split assistant messages and Markdown keep their identity and order',()=>{
  const first = user('幫我看一下',{timestamp:'2026-12-02T13:10:00Z'});
  const second = user([text('幫我看一下')]);
  const last = assistant([text('```js\nx()\n```')],{timestamp:'2026-12-02T13:11:00Z'});
  const {turns,rows,history} = read([first,second,assistant('已確認'),last,last]);
  assert.deepEqual(history,['幫我看一下','幫我看一下']);
  assert.deepEqual(turns.map(t=>t.uuid),[first.uuid, second.uuid]);
  assert.equal(turns[0].at,Date.parse(first.timestamp));
  assert.equal(turns[1].at,0);
  assert.equal(turns[1].ended,Date.parse(last.timestamp));
  assert.equal(turns[1].finalId,last.uuid);
  assert.equal(turns[1].answer,'已確認\n\n```js\nx()\n```');
  assert.ok(rows.some(r=>r.kind==='reply' && r.parts.some(p=>p.code?.includes('x()'))));
});

test('CLI tool results update the original step without exposing arguments, thinking or raw contents',()=>{
  const all = read([user('inspect'),assistant([text('先讀檔案'),
    {type:'thinking',thinking:'SECRET THOUGHT'},
    use('a','Read',{file_path:'SECRET PATH'}),use('b','Bash',{command:'SECRET COMMAND'})]),
    user([result('b',true),result('a')]),assistant([text('讀完了')])]);
  assert.deepEqual(all.history,['inspect']);
  assert.deepEqual(all.rows.map(r=>r.kind),['user','reply','turn','turn','reply']);
  assert.deepEqual(all.turns[0].tools.map(op=>[op.name,op.status]),[['Read','ok'],['Bash','error']]);
  assert.equal(all.turns[0].tools[0].offset,'先讀檔案'.length);
  assert.doesNotMatch(JSON.stringify(all),/SECRET/);
});

test('old operations never request permission or recursively expand a child transcript',()=>{
  const {turns,history} = read([user('work'),assistant([use('x','Agent',{prompt:'SECRET CHILD'})]),
    assistant('SECRET CHILD',{parent_tool_use_id:'x'}),user('SECRET CHILD',{parent_agent_id:'agent'}),
    user([result('x'),text('next')]),assistant([use('y','Write',{content:'SECRET FILE'})])]);
  assert.deepEqual(history,['work','next']);
  assert.equal(turns[0].tools[0].status,'ok');
  assert.equal(turns[1].tools[0].status,'unknown');
  assert.equal(turns[1].status,'unknown');
  assert.doesNotMatch(JSON.stringify(turns),/SECRET/);
});

test('interruption clears in-progress steps and never becomes a prompt',()=>{
  const {turns,history} = read([user('work'),assistant([use('x','Edit')]),
    user('[Request interrupted by user for tool use]'),user('new'),assistant('done')]);
  assert.deepEqual(history,['work','new']);
  assert.equal(turns[0].status,'interrupted');
  assert.equal(turns[0].tools[0].status,'interrupted');
  assert.equal(turns[1].status,'done');
});

test('native images become inert placeholders without bytes, file paths or replay tokens',()=>{
  const image = {type:'image',source:{type:'base64',data:'SECRET BLOB'}};
  const data = read([user([image]),assistant('一張圖'),
    user([text('A'),image,text('B'),image]),user('[Image: source: SECRET PATH]'),assistant('ok')]);
  assert.equal(data.history.length,2);
  assert.equal(data.history[0],'[Image]');
  assert.match(data.history[1],/A.*\[Image\].*B.*\[Image\]/s);
  assert.doesNotMatch(JSON.stringify(data),/SECRET/);
});

test('skills retain the original command, never their expanded instructions',()=>{
  const {history,rows} = read([user('<command-name>/ship</command-name>\n<command-args>next</command-args>'),
    user('Base directory for this skill: SECRET PATH\nSECRET INSTRUCTIONS'),assistant('ok'),
    user('/other'),assistant([use('s','Skill',{skill:'other',args:'SECRET ARGS'})]),user([result('s')]),assistant('ok'),
    user('/failed'),assistant([use('f','Skill',{skill:'failed'})]),user([result('f',true)]),assistant('no')]);
  assert.deepEqual(history,['/ship next','/other','/failed']);
  assert.deepEqual(rows.filter(r=>r.kind==='user').map(r=>r.skillMarks?.[0].end),[5,6,undefined]);
  assert.doesNotMatch(JSON.stringify(rows),/SECRET/);
});

test('system notices, hand-backs and terminal messages stay out of recalled human input',()=>{
  const data = read([record('system',undefined),assistant('earlier answer'),
    user('<agent-message from="agent">[Subagent hand-back]\nSECRET REPORT</agent-message>'), assistant('report processed'),
    user('<task-notification><result>SECRET TASK</result></task-notification>'),
    user('<hc from="t2">done</hc>'),assistant('ok'),
    user('<system-reminder>SECRET SYSTEM</system-reminder>'),
    user('這是 <agent-message> 的範例'),assistant('ok')]);
  assert.deepEqual(data.history,['這是 <agent-message> 的範例']);
  assert.ok(data.rows.some(r=>r.kind==='reply' && r.text==='earlier answer'));
  assert.ok(data.rows.some(r=>r.kind==='hc' && r.text==='done'));
  assert.ok(data.rows.some(r=>r.kind==='note' && /Sub-agent/.test(r.text)));
  assert.doesNotMatch(JSON.stringify(data),/SECRET/);
});

test('wrong-session history is rejected and broken message shapes do not create invented prompts',()=>{
  assert.throws(()=>read([user('foreign',{session_id:randomUUID()})]),/session/i);
  assert.deepEqual(read([null,user({}),user('bad',{uuid:'bad'}),user([result('unseen')]),assistant(null)]).turns,[]);
});

test('large native records fit in one archive page and older turns remain available to the pager',()=>{
  const ops = Array.from({length:57},(_,i)=>use('x'+i,'Bash',{command:'SECRET'}));
  const {turns:[turn]} = read([user('中'.repeat(200000)),assistant([...ops,text('字'.repeat(900000))])]);
  assert.ok(Buffer.byteLength(JSON.stringify(turn)) < 450000);
  assert.ok(turn.tools.length<=32);
  assert.match(turn.answer,/truncated/);
  const messages = Array.from({length:1042},(_,i)=>[user(String(i)),assistant('ack')]).flat();
  const turns = projectHistory(messages,session);
  assert.equal(turns.length,1042);
  assert.equal(turns.at(-1).uuid,messages.at(-2).uuid);
});

test('native sessions and message IDs may be valid non-v4 UUIDs',()=>{
  const id = '00000000-0000-7000-a000-00000000000a';
  const request = '12345678-0000-7000-a000-123456789000';
  const response = '12345678-0000-7000-a000-123456789001';
  const turns = projectHistory([user('ok',{session_id:id,uuid:request}),
    assistant('ack',{session_id:id,uuid:response})],id);
  assert.equal(turns[0].uuid,request);
  assert.equal(turns[0].finalId,response);
  validate({v:1,address:'t1',pid:12,nativeId:id,session:randomUUID(),state:'idle',
    revision:1,sequence:0,offline:true,turns},'t1',12);
});

test('same ordinal tool on different turns has an independent expansion key',()=>{
  const {turns,rows} = read(['one','two'].flatMap(id=>[
    user('read'), assistant([use(id,'Read')]), user([result(id)]), assistant('done'),
  ]));
  const steps = rows.filter(r=>r.kind==='turn').map(r=>r.items[0].tool);
  assert.equal(steps.length,2);
  assert.notEqual(steps[0].id,steps[1].id);
  steps.forEach((op,i)=>assert.ok(op.id.startsWith(turns[i].uuid)));
});

test('long task envelopes and CLI control traffic cannot become draft history',()=>{
  const data = read([
    user('<command-name>/model</command-name> <command-args>SECRET</command-args>'),
    user('<local-command-stdout>SECRET</local-command-stdout>'),
    user('[Image: source: SECRET ONE]\n[Image: source: SECRET TWO]'),
    user('<agent-message from="x">SECRET'+'x'.repeat(25000)+'</agent-message>'),
    user('<task-notification>SECRET'+'x'.repeat(25000)+'</task-notification>'),
    user('This session is being continued from a previous conversation that ran out of context. SECRET'),
    user('SECRET',{isCompactSummary:true}),user('question'),assistant('reply'),
  ]);
  assert.deepEqual(data.history,['question']);
  assert.doesNotMatch(JSON.stringify(data),/SECRET/);
});
