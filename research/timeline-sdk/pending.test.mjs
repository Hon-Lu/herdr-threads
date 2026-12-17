import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pendingTurns } from './pending.mjs';
import { command, queueCommand, validate } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

function fixture(){
  const active = {uuid:randomUUID(),status:'running',text:'working',role:'user',answer:'',at:0};
  const data = {v:1,address:'t2',pid:22,offline:true,session:randomUUID(),revision:0,sequence:0,
    turns:[active],state:'working',receipt:{accepted:false}};
  const pending=pendingTurns(data);
  function add(text='repeat') {
    const r=queueCommand(data,'queue',active.uuid,text);
    assert.ok(pending.enqueue(r,active));
    return data.receipt.queued;
  }
  return {active,data,pending,add};
}
test('equal text has independent identities and the view carries no unsubmitted conversation rows',()=>{
  const {pending,data,add}=fixture();
  const a=add(), b=add();
  assert.notEqual(a,b);
  validate(data,'t2',22);
  assert.equal(data.turns.length,1);
  assert.equal(pending.next().uuid,a);
  const request=queueCommand(data,'remove',a);
  assert.ok(pending.remove(request));
  assert.ok(!pending.remove(request));
  assert.equal(pending.next().uuid,b);
  assert.equal(queueCommand(data,'remove',a),null);
});
test('Queue is bounded. Empty, expired, unbound or control-bearing prompts never enter it',()=>{
  const {active,data,pending,add}=fixture();
  for(const text of [' ','a\0','x'.repeat(8193)]) assert.ok(!pending.enqueue({text,uuid:active.uuid},active));
  assert.ok(!pending.enqueue({text:'stale',uuid:randomUUID()},active));
  for(let i=0;i<6;i++) add();
  assert.equal(queueCommand(data,'queue',active.uuid,'one too many'),null);
  assert.ok(!pending.enqueue({text:'last',uuid:active.uuid},active));
  assert.equal(data.queue.length,6);
});
test('blocked or stopped turns reject new work. Only an explicit resume of the current head releases it',()=>{
  const {active,data,pending,add}=fixture();
  const head=add(),tail=add();
  data.state='blocked';
  assert.equal(queueCommand(data,'queue',active.uuid,'yes'),null);
  assert.ok(!pending.enqueue({text:'yes',uuid:active.uuid},active));
  pending.pause();
  assert.equal(pending.next(),null);
  assert.ok(!pending.resume({uuid:head}));
  data.state='idle';
  active.status='interrupted';
  validate(data,'t2',22);
  assert.equal(command(data,false,'skip the line'),null);
  assert.equal(queueCommand(data,'resume',tail),null);
  assert.ok(!pending.resume({uuid:tail}));
  pending.remove({uuid:head});
  assert.ok(!pending.resume({uuid:head}));
  assert.equal(pending.next(),null);
  assert.ok(pending.resume(queueCommand(data,'resume',tail)));
  assert.equal(pending.next().uuid,tail);
  assert.ok(!pending.resume({uuid:tail}));
});
test('no automatic recovery from an unconfirmed provider error',()=>{
  const {data,pending,add}=fixture();
  const first=add();
  data.locked=true;
  pending.pause();
  data.state='error';
  assert.equal(queueCommand(data,'resume',first),null);
  assert.ok(!pending.resume({uuid:first}));
  assert.equal(pending.next(),null);
});

test('HC reports queue under their own identity without authorizing, editing or replacing user receipts',()=>{
  const {active,pending,add,data}=fixture();
  const first=add('user');
  const receipt=structuredClone(data.receipt);
  assert.ok(pending.enqueuePeer('reply from another terminal',active));
  assert.deepEqual(data.receipt,receipt);
  assert.equal(pending.next().uuid,first);
  assert.deepEqual(data.queue.map(m=>m.role),['user','peer']);
  validate(data,'t2',22);
  assert.equal(pending.enqueuePeer('chain',{...active,role:'peer'}),false);
  data.state='blocked';
  assert.equal(pending.enqueuePeer('yes',active),false);
  data.state='working';
  pending.pause();
  assert.equal(pending.enqueuePeer('resume',active),false);
  assert.equal(pending.next(),null);
});
