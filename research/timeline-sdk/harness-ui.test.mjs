import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cliState } from './cli-state.mjs';
import * as provider from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import * as controls from '../../threads/mods/timeline-terminal-chat/sdk-controls.js';
import * as pictures from '../../threads/mods/timeline-terminal-chat/providers/sdk-images.js';
import { imageSize, localImage } from '../../threads/mods/timeline-terminal-chat/pics.js';

const { cliBinding, sdkProcess, validate, projection, command, queueCommand, localCommand } = provider;
const dir = 'C:/app/data/timeline-terminal-chat';
const address = 't5', pid = 518;
const source = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/sdk-controller.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'');
function controller(host) {
  const io = { ...provider, ...controls, ...pictures, ...host };
  return new Function(...Object.keys(io), source + '\nreturn { stepSDK, dispatchSDK };')(...Object.values(io));
}
function client() {
  let draft = '', work;
  const view = {
    p:{sdk:true}, addr:address, images:[], sessionKey:randomUUID(),
    sourceReady:()=>true, currentTarget:()=>()=>true, bindSource(_,session,issue){ this.sourceIssue=issue; this.sess=session; },
    text:()=>draft, setText(text,_,images){draft=text;this.images=images;},
    restore(pending){ draft=pending.text+draft; this.images=pending.images ?? []; },
  };
  const cx = {notify(){},spawn(run){work=run(cx);}};
  return {view,cx,flush:()=>work};
}

// Exercise the real view controller, mailbox validation and Claude Mod reducer
// together. Only the Herdr filesystem and the plugin's event pipe are fakes.
function fixture() {
  const {view,cx,flush} = client();
  const data={v:1,address,pid,session:randomUUID(),nativeId:randomUUID(),state:'idle',
    offline:true,turns:[],revision:1,sequence:0,receipts:[]};
  const sent=[], writes=[];
  let at=1;
  const engine=cliState(data, req=>sent.push(req), ()=>at++);
  const event = (type,extra={}) => {
    engine.event({type,...(type==='receipt' ? {} : {turnId:'native-turn'}),...extra});
    data.revision++;
  };
  event('session.start',{nativeId:data.nativeId});
  const stack=controller({
    readTextFile: async file=>JSON.stringify(file.endsWith('.head') ?
      {session:data.session,at:Date.now(),revision:data.revision} : data),
    writeTextFile:async (file,raw,expected)=>{
      assert.equal(expected,null);
      const req=JSON.parse(raw);
      assert.equal(req.sequence,++data.sequence);
      assert.ok(file.endsWith('-'+data.session+'-'+data.sequence+'.request'));
      writes.push(req);
      data.receipt={id:req.id,sequence:req.sequence,accepted:false};
      engine.request(req);
      data.receipts.push(data.receipt);
      data.revision++;
    },
  });
  const step=(session=data.session)=>stack.stepSDK(view,cx,dir,address,pid,()=>true,{pid,session});
  const send=async req=>{
    if (req.text) view.setText(req.text,cx,[]);
    stack.dispatchSDK(view,cx,dir,req);
    await flush();
    await step();
  };
  return {view,data,sent,writes,event,send,step,engine};
}

test('CLI labels bind the designated worker on both hosts, independent of foreground and OSC changes',()=>{
  const session=randomUUID();
  for (const machine of [null, 'home']) {
    const labels={'timeline.harness':'cli','timeline.worker':machine?'timeline-sdk-remote':'timeline-sdk',
      'timeline.session':session,'timeline.pid':String(pid)};
    const k={address:machine?'home/t5':address,machine,state:'live',app:'claude-code',
      foreground:{name:'claude.exe',pid:128},pid:325,labels};
    assert.deepEqual(cliBinding(k),{session,pid});
    assert.ok(sdkProcess(k));
    assert.ok(!sdkProcess({...k,state:'dead'}));
    assert.ok(!sdkProcess({...k,machine:'elsewhere'}));
    for (const label of Object.keys(labels)) assert.ok(!sdkProcess({...k,labels:{...labels,[label]:'bad'}}));
    assert.ok(!sdkProcess({...k,labels:{}}));
  }
});

function timelineClass(host) {
  const main = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/main.js',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace('export default class','class');
  return new Function(...Object.keys(host),main+'\nreturn TimelineTerminalChat;')(...Object.values(host));
}

test('the Follow view opens only the selected native pane without sending keys or mutating another tab',()=>{
  const index = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/providers/index.js',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/^export /gm,'');
  const providerOf = new Function('claude','sdk','sdkProcess',index+'\nreturn providerOf;')
    ({owns:()=>false},provider.sdk,sdkProcess);
  for (const remote of [false,true]) {
    const session=randomUUID(), base=remote?'home/':'', addr=base+address, tab=base+'tab1', pane=base+'p7';
    const labels={'timeline.harness':'cli','timeline.worker':remote?'timeline-sdk-remote':'timeline-sdk',
      'timeline.session':session,'timeline.pid':String(pid)};
    const k={state:'live',address:addr,app:'claude-code',labels,foreground:{pid:901,name:'claude.exe'}};
    let map={[tab]:addr,other:'t9'}, active=tab;
    const actions=[];
    const host={ View:class{}, sdkProcess,cliBinding,providerOf,
      activeTab:()=>active, shared:()=>map, setShared:(_,value)=>{map=value;},
      terminals:()=>[k], machines:()=>[{name:'home',layout:'ready'}],
      spaces:()=>[{active:true,id:'home/s1',machine:'home',tabs:[{id:tab,active:true}]}],
      panes:()=>[{tab,pane,terminal:addr}], run:(name,args)=>actions.push([name,args]),
    };
    const Timeline = timelineClass(host);
    const v = Object.assign(new Timeline(),{addr,machine:remote?'home':null,sessionKey:session,sess:{sdk:true,id:session,pid},
      sdkData:{harness:'cli',session}, where:{follow:'threads.chat',stack:'view',child:'timeline',back:'main'}});
    assert.equal(v.sourceReady(),true);
    const current=v.currentTarget();
    k.labels={...labels,'timeline.session':randomUUID()};
    assert.equal(current(),false);
    k.labels=labels;
    active='other';
    v.toTerminal();
    assert.equal(actions.length,0);
    active=tab;
    v.toTerminal();
    assert.deepEqual(map,{other:'t9'});
    assert.deepEqual(actions,[['layout.select',{stack:'view',child:'main'}],['pane.focus',{pane}]]);
  }
});

test('a mismatched heartbeat never binds to the terminal and a relaunch detaches the old controls',async()=>{
  const {view,step}=fixture();
  await step(randomUUID());
  assert.equal(view.sdkData,undefined);
  assert.match(view.sourceIssue,/Claude Code/);
  await step();
  assert.equal(view.sess.sdk,true);
  await step(randomUUID());
  assert.equal(view.sess,null);
});

test('a desktop send, terminal events and an in-turn steer each appear only once in chronological order',async()=>{
  const {view,send,step,sent,event}=fixture();
  await step();
  await send({text:'look'});
  event('receipt',{id:sent[0].id,ok:true});
  event('prompt.submit',{origin:'plugin',text:'look'});
  event('turn.start',{text:'look'});
  event('text',{text:'before'});
  event('tool.call',{id:'one',tool:'WebSearch',input:{query:'sample'}});
  await step();
  await send({text:'clarify',steer:true});
  assert.equal(view.rows.at(-1).text,'clarify');
  event('receipt',{id:sent[1].id,ok:true,turnId:'native-turn'});
  event('tool.result',{id:'one',tool:'WebSearch',text:'done',ok:true});
  event('text',{text:'after'});
  event('turn.complete',{answer:'beforeafter'});
  await step();
  assert.deepEqual(view.rows.map(r=>r.text??r.kind), ['look','before','turn','clarify','after']);
  assert.deepEqual(view.tl.history,['look','clarify']);
  assert.equal(new Set(view.rows.map(r=>r.key)).size,view.rows.length);
  assert.deepEqual(sent.map(m=>m.type),['send','steer']);
});

test('Esc after mailbox acceptance waits for the matching native turn and cannot stop a competing mobile turn',async()=>{
  const {view,step,send,sent,event,data}=fixture();
  await step();
  await send({text:'from desktop'});
  assert.equal(localCommand(data,'steer','not yet'),null);
  await send({stop:true});
  assert.equal(sent.length,1);
  assert.equal(view.sdkData.turns.at(-1).stop,true);
  event('prompt.submit',{origin:'composer',text:'from phone'});
  event('turn.start',{turnId:'mobile',text:'from phone'});
  await step();
  assert.equal(sent.length,1);
  event('turn.complete',{turnId:'mobile',answer:'done'});
  event('turn.start',{id:sent[0].id,turnId:'desktop',text:'from desktop'});
  await step();
  assert.equal(sent.length,2);
  assert.equal(sent[1].type,'stop');
  assert.equal(sent[1].turnId,'desktop');
  assert.deepEqual(view.tl.history,['from phone','from desktop']);
});

test('a native approval can only be answered in the terminal, with ordinary text still queueable',async()=>{
  const {view,send,step,sent,event,writes,data}=fixture();
  event('prompt.submit',{origin:'composer',text:'from phone'});
  event('turn.start',{text:'from phone'});
  event('session.state',{status:'waiting',waitingFor:'permission prompt'});
  await step();
  assert.equal(view.rows[0].text,'from phone');
  assert.match(view.sdkData.nativeWait,/permissions/);
  await send({stop:true});
  await send({text:'interrupt',steer:true});
  assert.equal(writes.length,0);
  assert.equal(command(data,true),null);
  assert.equal(localCommand(data,'steer','hello'),null);
  await send({text:'later'});
  assert.deepEqual(writes.map(r=>r.type),['queue']);
  assert.equal(sent.length,0);
  assert.deepEqual(view.sdkData.queue.map(r=>r.text),['later']);
  event('session.state',{status:'working'});
  await step();
  await send({stop:true});
  assert.equal(sent.at(-1).type,'stop');
});

test('a dropped plugin message restores once, never replacing a newer partial draft or auto-retrying',async()=>{
  for (const editing of [false,true]) {
    const {view,send,step,sent,event,writes}=fixture();
    await step();
    await send({text:'return this'});
    if (editing) view.setText('later',null,[]);
    event('receipt',{id:sent[0].id,ok:false,reason:'declined'});
    await step();
    await step();
    assert.equal(view.text(),editing?'later':'return this');
    assert.equal(view.sdkPrompt.restore,editing?'return this':undefined);
    assert.equal(view.rows.filter(r=>r.kind==='user').length,0);
    assert.equal(writes.length,1);
    assert.equal(sent.length,1);
  }
});

test('an explicitly rejected steer can precede its still-running parent and remains recoverable',async()=>{
  const {view,send,step,sent,event}=fixture();
  event('turn.start',{text:'keep working'});
  await step();
  await send({text:'new input',steer:true});
  event('receipt',{id:sent[0].id,ok:false,reason:'declined'});
  await step();
  assert.equal(view.status,'working');
  assert.equal(view.text(),'new input');
  assert.deepEqual(view.tl.history,['keep working']);
  assert.equal(view.rows.filter(r=>r.kind==='user').length,1);
});

test('only current advertised skills may be submitted and a lost connection never injects terminal input',async()=>{
  const {view,step,send,writes,event,engine,data}=fixture();
  event('session.metadata',{commands:[{name:'preview'},{name:'model'}]});
  await step();
  for (const text of ['!pwd','/model','/other']) {
    await send({text});
    assert.ok(view.sdkPrompt?.message);
    assert.equal(view.text(),text);
  }
  assert.equal(writes.length,0);
  await send({text:'/preview this'});
  assert.equal(writes.length,1);
  engine.hold('Disconnected');
  data.revision++;
  await step();
  assert.equal(view.status,'error');
  assert.ok(view.sdkData.locked);
  assert.equal(view.sdkData.nativeWait,'Disconnected');
  await send({text:'keep this'});
  assert.equal(view.text(),'keep this');
  assert.equal(writes.length,1);
});

test('remote image history and queue are never turned into local upload paths',async()=>{
  const {view,cx}=client();
  const data={v:1,pid,address,session:randomUUID(),sequence:0,revision:1,state:'done',offline:true,
    remoteText:true,remoteV2:true,remoteMachine:'home',pictures:true,turns:[],queue:[],queuePaused:true};
  const item={uuid:randomUUID(),role:'user',text:'[Image 1]',at:1,
    images:['D:/app/data/timeline-terminal-chat/sdk/'+data.session+'-'+randomUUID()+'-0.png']};
  data.turns.push({...item,status:'done',answer:'ok'});
  data.queue.push({...item,uuid:randomUUID()});
  validate(data,address,pid);
  const {history,rows}=projection(data);
  assert.equal(typeof history[0],'string');
  assert.deepEqual(rows[0].images,item.images);
  Object.assign(view,{machine:'home',sdkData:data,addr:'home/t5'});
  const stack=controller({});
  stack.dispatchSDK(view,cx,dir,{action:'restore',item:data.queue[0]});
  assert.equal(view.text(),'');
  assert.equal(view.images.length,0);
  assert.match(view.note,/original file/);
  assert.equal(queueCommand(data,'resume',data.queue[0].uuid).type,'resume');
});

test('SSH picture staging uses the local SDK directory and discards copies after success or lost delivery',async()=>{
  for (const fail of [false,true]) {
    const {view,cx,flush}=client();
    const data={v:1,pid,address,session:randomUUID(),sequence:0,revision:1,state:'idle',offline:true,
      remoteText:true,remoteV2:true,remoteMachine:'home',pictures:true,turns:[],queue:[]};
    Object.assign(view,{machine:'home',sdkData:data,addr:'home/t5',images:['C:/local.png']});
    const events=[];
    data.remoteRoute=JSON.stringify({home:'D:/server'});
    const stack=controller({
      readTextFile(){},writeTextFile(){},exec(){},
      async mkdir(path){assert.equal(path,dir+'/sdk');events.push('mkdir');},
      async readFile(path){
        assert.equal(path,'C:/local.png');
        return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=','base64');
      },
      async writeFile(path){assert.ok(path.startsWith(dir+'/sdk/'));events.push('staged');},
      async unlink(path){assert.ok(path.startsWith(dir+'/sdk/'));events.push('removed');},
      async postRemoteSDK(io,path,machine,destination,d,wire,ready,mark){
        assert.equal(machine,'home');
        assert.equal(destination,'home/t5');
        assert.deepEqual(wire.formats,['png']);
        assert.equal(wire.images,undefined);
        assert.ok(ready());
        events.push('sent');
        mark();
        if (fail) throw Error('lost reply');
      },
    });
    stack.dispatchSDK(view,cx,dir,{text:'[Image 1]'});
    await flush();
    assert.deepEqual(events,['mkdir','staged','sent','removed']);
    assert.equal(view.sdkUploads.size,1);
    assert.ok([...view.sdkUploads.keys()][0].startsWith('D:/server/data/timeline-terminal-chat/sdk/'+data.session+'-'));
    assert.equal(view.text(),'');
    if (fail) assert.match(view.note,/delivery/);
  }
});

test('SSH previews reuse only the exact staged bytes, redraw after a final reply and scope remote reads',async()=>{
  for (const saved of [false,true]) {
    const data={v:1,pid,address,session:randomUUID(),revision:5,state:'done',offline:true,
      remoteText:true,remoteV2:true,remoteMachine:'home',remoteRoute:JSON.stringify({home:'D:/server'}),
      pictures:true,turns:[],queue:[]};
    if (saved) data.nativeId=randomUUID();
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=','base64');
    const req={session:data.session,id:randomUUID(),formats:['png']};
    const uploads=new Map(), writes=[], reads=[];
    provider.rememberUpload(uploads,data,{...req,session:randomUUID()},[png]);
    assert.equal(uploads.size,0);
    provider.rememberUpload(uploads,data,req,[png]);
    const path='D:/server/data/timeline-terminal-chat/sdk/'+(data.nativeId??data.session)+'-'+req.id+'-0.png';
    assert.equal(uploads.get(path),png);
    const Timeline=timelineClass({
      View:class{},imageSize,localImage,remoteSDKPicture:provider.remoteSDKPicture,
      appHome:()=> 'C:/app', mkdir:async()=>{},
      writeFile:async (file,bytes)=>writes.push([file,bytes]),
      remotePicture:async (machine,p)=>{reads.push([machine,p]);return png;},
    });
    const view=Object.assign(new Timeline(),{sdkData:data,machine:'home',sess:{id:data.session,platform:'windows',sdk:true},
      sdkUploads:uploads,pictureCache:new Map(),sessionKey:randomUUID()});
    assert.equal(view.remotePic(path),null,'not yet part of this conversation');
    data.turns=[{images:[path]}];
    const pic=view.remotePic(path);
    await pic.ready;
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],'C:/app/'+pic.rel);
    assert.equal(writes[0][1],png);
    assert.deepEqual(view.thumbSize(path),{w:1,h:1});
    assert.equal(uploads.size,0);
    assert.deepEqual(reads,[]);
    let redraws=0;
    const stack=controller({readTextFile(){},readRemoteSDK:async()=>data});
    const tick=()=>stack.stepSDK(view,{notify(){redraws++;}},dir,'home/'+address,pid,()=>true);
    await tick(); await tick();
    assert.equal(redraws,1,'once even though the remote revision is unchanged');
    view.pictureCache.clear();
    await view.remotePic(path).ready;
    assert.deepEqual(reads,[['home',path]],'reopening falls back only to the remote copy');
    for (const foreign of ['C:/private/photo.png',path.replace('D:/server','D:/elsewhere'),
      path.replace(data.nativeId??data.session,randomUUID()),path.replace('-0.png','-4.png')]) {
      data.turns=[{images:[foreign]}];
      assert.equal(view.remotePic(foreign),null);
    }
    assert.equal(reads.length,1);
    assert.equal(writes.length,2);
  }
});
