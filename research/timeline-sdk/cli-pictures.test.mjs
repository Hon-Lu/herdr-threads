import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {cliPictures,incomingPictures} from './cli-pictures.mjs';
import {cliState} from './cli-state.mjs';
import {picturePaths,stagePictures} from '../../threads/mods/timeline-terminal-chat/providers/sdk-images.js';
import {remoteSDKPicture,validate,projection,earlierSDK} from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';
import {remoteCommand} from '../../threads/mods/timeline-terminal-chat/providers/sdk-remote.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=', 'base64');
const jpeg=Buffer.from('ffd8ffc00011080001000103012200021101031101ffda0008010100003f00ffd9','hex');
const jpegName='test screenshot.jpg';
function client(t,ssh=false) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'cli photo ')).replaceAll('\\','/');
  const dir=home+'/data/timeline-terminal-chat';
  fs.mkdirSync(dir+'/sdk',{recursive:true});
  const data={v:1,address:'ta',pid:111,session:randomUUID(),nativeId:randomUUID(),turns:[],offline:true,
    sequence:0,revision:1,remoteText:ssh,remoteV2:ssh};
  const media=cliPictures(home,data);
  const sent=[];
  const engine=cliState(data,req=>sent.push(req),Date.now,media);
  const event=(type,attrs)=>engine.event({type,...attrs});
  event('session.start',{nativeId:data.nativeId});
  const req=(text,type='send',uuid)=>({type,text,uuid,id:randomUUID(),at:Date.now(),session:data.session,
    address:data.address,pid:data.pid,sequence:data.sequence+1});
  const send=r=>{
    data.receipt={accepted:false};
    data.sequence++;
    engine.request(r);
    validate(data,data.address,data.pid);
    return data.receipt;
  };
  const stage=(r,list=[png])=>stagePictures({...fs.promises,
    readFile:async file=>file===jpegName?jpeg:file},dir,r,list,()=>true);
  const begin=(i=0)=>{
    const {id,text}=sent[i];
    const turnId='turn'+i;
    event('turn.start',{text,turnId,id});
    event('receipt',{ok:true,id,turnId});
  };
  t.after(()=>{
    media.close();
    for (const file of fs.readdirSync(dir+'/sdk')) fs.unlinkSync(dir+'/sdk/'+file);
    for (const p of [dir+'/sdk',dir,home+'/data',home]) fs.rmdirSync(p);
  });
  return {media,engine,data,req,sent,stage,send,event,begin,dir,home};
}

test('native Mod receives one photo-only prompt, preserves previews, and bounds Resume to this profile and session',async t=>{
  const {media,req,stage,send,sent,begin,event,data,dir}=client(t);
  const r=req('[Image 1]');
  await stage(r);
  assert.equal(send(r).accepted,true);
  const files=picturePaths(dir,{...r,session:data.nativeId});
  assert.deepEqual(data.turns[0].images,files);
  assert.equal(sent.length,1);
  assert.ok(sent[0].text.endsWith(JSON.stringify(files)));
  assert.equal(fs.existsSync(picturePaths(dir,r)[0]),false);
  assert.deepEqual(fs.readFileSync(files[0]),png);
  begin();
  event('turn.complete',{turnId:'turn0',answer:'Received'});
  media.close();
  const rows=projection(validate(data,data.address,data.pid)).rows;
  assert.deepEqual(rows.filter(r=>r.kind==='user').map(r=>r.text),[r.text]);
  const restored=text=>{const row={text,role:'user',restored:true};media.restore(row);return row;};
  assert.equal(restored(sent[0].text).text,r.text);
  assert.deepEqual(restored(sent[0].text).images,files);
  for(const text of [sent[0].text.replace(data.nativeId,randomUUID()),
      sent[0].text.replace(dir,'C:/elsewhere'),sent[0].text.replace('/sdk/','/sdk/../'),
      sent[0].text.replace('[Image 1]','[Image 2]'),sent[0].text+'!',String(files[0])])
    assert.equal(restored(text).images,undefined);
  fs.writeFileSync(files[0],'wrong type');
  assert.equal(restored(sent[0].text).images,undefined);
});

test('the picture queue discards removed files, keeps .jpg order and snapshots the exact bytes before a later send',async t=>{
  const {media,engine,req,send,stage,begin,event,sent,data}=client(t);
  const {uuid}=send(req('first'));
  begin();
  const remove=req('[Image 1]','queue',uuid);
  await stage(remove);
  const id=send(remove).queued;
  const drop=data.queue[0].images[0];
  assert.equal(send(req(undefined,'remove',id)).accepted,true);
  assert.ok(!fs.existsSync(drop));
  const r=req('A [Image 1] B [Image 2] C','queue',uuid);
  await stage(r,[jpegName,png]);
  assert.deepEqual(r.formats,['jpeg','png']);
  assert.ok(send(r).accepted);
  const staged=data.queue[0].images;
  fs.writeFileSync(staged[0],'changed');
  event('turn.complete',{turnId:'turn0',answer:'done'});
  engine.check();
  assert.equal(sent.length,2);
  const row=data.turns.at(-1);
  assert.equal(row.text,r.text);
  assert.ok(staged.every(file=>!fs.existsSync(file)));
  assert.deepEqual(row.images.map(p=>fs.readFileSync(p)),[jpeg,png]);
  event('receipt',{id:sent[1].id,ok:false,reason:'Declined'});
  media.close();
  assert.ok(row.images.every(file=>!fs.existsSync(file)));
});

test('native SSH picture traffic is capability-bound, uses only staged bytes, and never restores a host path to a local draft',async t=>{
  const {home,dir,data,req,send,sent,begin,event}=client(t,true);
  const r={...req('[Image 1]'),formats:['png']};
  for (const override of [{pictureMode:undefined},{pictures:false},{remoteV2:false}])
    assert.throws(()=>remoteCommand(r,{...data,...override}));
  remoteCommand(r,data);
  assert.equal(send(r).accepted,false);
  assert.equal(send({...r,media:['bad']}).accepted,false);
  assert.equal(send({...r,media:[png.toString('base64')]}).accepted,true);
  assert.equal(sent.length,1);
  begin();
  event('turn.complete',{turnId:'turn0',answer:'ok'});
  const page={owner:data.nativeId,id:randomUUID(),offset:0,turns:data.turns};
  const img=page.turns[0].images[0];
  Object.assign(data,{turns:[],remoteMachine:'host',remoteRoute:JSON.stringify({home}),omitted:1,
    pages:[{id:page.id,offset:0,count:1,bytes:JSON.stringify(page).length}]});
  const earlier=await earlierSDK(async()=>JSON.stringify(page),dir,data);
  assert.equal(remoteSDKPicture(data,img),false);
  assert.equal(remoteSDKPicture(data,img,earlier.loaded),true);
  assert.equal(remoteSDKPicture(data,img.replace('0.png','1.png'),earlier.loaded),false);
  assert.equal(remoteSDKPicture({...data,pages:[]},img,earlier.loaded),false);
  assert.deepEqual(projection(data,earlier).history,['[Image 1]']);
});

test('a concurrent terminal input cannot claim a staged Timeline photo or gain a second prompt',async t=>{
  const {req,stage,send,event,sent,begin,data}=client(t);
  const r=req('from desktop [Image 1]');
  await stage(r);
  send(r);
  event('prompt.submit',{origin:'composer',text:'from mobile'});
  event('turn.start',{turnId:'mobile',text:'from mobile'});
  event('turn.complete',{turnId:'mobile',answer:'answer'});
  begin();
  event('turn.complete',{turnId:'turn0',answer:'answer'});
  assert.deepEqual(data.turns.map(r=>[r.text,r.images?.length]),[['from mobile',undefined],[r.text,1]]);
  assert.equal(sent.length,1);
});

test('terminal previews consume only a known bridge group and expire as soon as the session closes',t=>{
  const {media,dir,event,data}=client(t);
  const temp=dir+'/sdk/pic-9-0';
  fs.writeFileSync(temp,png);
  const fields={group:9,images:1,origin:'composer',text:'看 [Image #31]'};
  for (const invalid of [{group:'9'},{group:'../file'},{group:-1},{origin:'plugin'},{images:5}])
    assert.equal(incomingPictures(dir+'/sdk',{...fields,...invalid}),undefined);
  const previews=incomingPictures(dir+'/sdk',fields);
  assert.deepEqual(previews,[png]);
  assert.equal(incomingPictures(dir+'/sdk',fields),undefined);
  event('prompt.submit',{...fields,previews});
  event('turn.start',{turnId:'terminal',text:fields.text});
  assert.equal(data.turns[0].text,'看 [Image 1]');
  const copy=data.turns[0].images[0];
  assert.deepEqual(fs.readFileSync(copy),png);
  assert.ok(!JSON.stringify(data).includes(png.toString('base64')));
  media.close();
  assert.equal(fs.existsSync(copy),false);
});

test('Resume inline previews come exclusively from base64 image blocks in this exact native session',t=>{
  const {media,data}=client(t);
  const row={uuid:randomUUID(),role:'user',text:'[Image]\nCheck'};
  const message={type:'user',uuid:row.uuid,session_id:data.nativeId,
    message:{content:[{type:'image',source:{type:'base64',media_type:'image/png',data:png.toString('base64')}}]}};
  for (const patch of [{type:'assistant'},{session_id:randomUUID()},{uuid:randomUUID()},
      {message:{content:[{type:'image',source:{type:'file',path:'C:/private.png'}}]}}]){
    media.restoreInline([row],[{...message,...patch}]);
    assert.equal(row.images,undefined);
  }
  media.restoreInline([row],[message]);
  assert.equal(row.text,'[Image 1]\nCheck');
  assert.deepEqual(fs.readFileSync(row.images[0]),png);
  media.close();
  assert.equal(fs.existsSync(row.images[0]),false);
});
