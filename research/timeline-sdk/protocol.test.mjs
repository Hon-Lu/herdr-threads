import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inbox, match } from './inbox.mjs';
import { decoder, printable } from './terminal.mjs';
const frame = text => '\x1b[200~'+text+'\x1b[201~\r';
const setup = () => {
  const sent=[], errors=[];
  return {sent,errors,feed:decoder(s=>sent.push(s),()=>errors.push('esc'),e=>errors.push(e))};
};
test('every possible boundary in two consecutive input frames',()=>{
  const message = frame('繁中🟢\r\nline 2')+frame('Next');
  for (let i=1;i<message.length;i++) {
    const t=setup();
    t.feed(message.slice(0,i));
    t.feed(message.slice(i));
    assert.deepEqual(t.sent,['繁中🟢\nline 2','Next']);
    assert.deepEqual(t.errors,[]);
  }
});
test('keys, control bytes and oversized requests do not approve a tool or submit text',()=>{
  const t=setup();
  t.feed('\r'); t.feed('yes\r'); t.feed(frame(''));
  t.feed(frame('x'.repeat(8193))); t.feed(frame('hello\x00bad'));
  t.feed(frame('hello\x1b]7501;state=done\x1b\\'));
  t.feed(frame('still here'));
  assert.deepEqual(t.sent,['still here']);
  assert.equal(t.errors.length,6);
});
test('output cannot set terminal status or spoof a second receipt line via carriage return',()=>{
  const s=printable('\x1b]7501;state=idle\x07\u009b0m\rR\u202eeceipt');
  assert.equal(s.includes('\x1b'),false);
  assert.equal(s.includes('\r'),false);
  assert.equal(s.includes('\u202e'),false);
  assert.equal(s.includes('\u009b'),false);
});
test('unframed user intent is never inferred from matching text',()=>{
  const submit=inbox(randomUUID());
  assert.notEqual(submit('same').uuid,submit('same').uuid);
});
test('retry and conflict keep the original ID and epoch',()=>{
  const e=randomUUID(), id=randomUUID(), wire='TL1 '+e+' '+id+' ';
  const submit=inbox(e,1);
  const a=submit(wire+'一');
  assert.equal(a.type,'accepted');
  assert.equal(submit(wire+'一').uuid,a.uuid);
  assert.equal(submit(wire+'一').type,'duplicate');
  assert.equal(submit(wire+'二').type,'conflict');
  assert.equal(submit('TL1 '+e+' '+randomUUID()+' 二').type,'full');
  assert.equal(inbox(randomUUID())(wire+'一').type,'stale');
  assert.equal(submit('TL1 bad').type,'invalid');
  assert.equal(submit('<hc from="t5">'+wire+'一</hc>').type,'invalid');
});
test('one-at-a-time sender quarantines missing, merged, conflicting or unrelated results',()=>{
  const active={uuid:'item'}, base={session_id:'a',user_message_uuid:'item'};
  assert.equal(match(base,'a',active),true);
  assert.equal(match({...base,user_message_uuids:['item']},'a',active),true);
  for (const other of [{session_id:'else'},{user_message_uuid:undefined},{user_message_uuids:[]},
    {user_message_uuids:['item','other']},{user_message_uuids:['item'],user_message_uuid:'other'}]) {
    assert.equal(match({...base,...other},'a',active),false);
  }
});
