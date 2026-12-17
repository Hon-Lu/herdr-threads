import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pictures } from './pictures.mjs';
import { picturePaths, pictureType, positioned, stagePictures } from '../../threads/mods/timeline-terminal-chat/providers/sdk-images.js';
import { readSDK, projection } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'sdk-pictures-'));
  const dir = home.replaceAll('\\','/')+'/data/timeline-terminal-chat';
  fs.mkdirSync(dir+'/sdk',{recursive:true});
  const session = randomUUID();
  const req = {session,id:randomUUID(),type:'send',text:'[Image 1]'};
  const media = pictures(home,session);
  t.after(() => {
    media.close();
    for (const name of fs.readdirSync(dir+'/sdk')) fs.unlinkSync(dir+'/sdk/'+name);
    for (const p of [dir+'/sdk',dir,home+'/data',home]) fs.rmdirSync(p);
  });
  const stage = (list, current=()=>true) => stagePictures({...fs.promises,readFile:async data=>data},dir,req,list,current);
  return {home,dir,req,media,stage};
}

test('an image-only prompt reaches the provider as one image, with no file name or label', async t => {
  const {stage,req,media} = fixture(t);
  await stage([png]);
  const {blocks,images} = media.receive(req);
  assert.deepEqual(blocks,[{type:'image',source:{type:'base64',media_type:'image/png',data:png.toString('base64')}}]);
  assert.equal(images.length,1);
  assert.ok(fs.existsSync(images[0]));
  media.close();
  assert.ok(!fs.existsSync(images[0]));
});

test('adjacent and interleaved SDK pictures retain position and are captured before the queue pumps',async t=>{
  const {stage,req,media} = fixture(t);
  req.type='queue';
  req.text='圖一 [Image 1]\n圖二 [Image 2][Image 3] 最後';
  await stage([png,png,png]);
  const {blocks,images} = media.receive(req);
  fs.writeFileSync(images[0],'changed');
  assert.deepEqual(blocks.map(b=>b.text ?? b.type),['圖一 ','image','\n圖二 ','image','image',' 最後']);
  assert.equal(blocks[1].source.data,png.toString('base64'));
  assert.equal(new Set(images).size,3);
});

test('saved history keeps exactly the submitted blocks if queued sidecars change or vanish',async t=>{
  const {stage,req,dir,media} = fixture(t);
  req.type='queue';
  req.text='one [Image 1] two [Image 2]';
  const second=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await stage([png,second]);
  const picture=media.receive(req);
  fs.writeFileSync(picture.images[0],second);
  fs.unlinkSync(picture.images[1]);
  const nativeId=randomUUID();
  let starts=0;
  const files=media.preserve(picture,nativeId,()=>starts++);
  assert.equal(starts,1);
  assert.deepEqual(files,picturePaths(dir,{...req,session:nativeId}));
  media.retain();
  media.close();
  assert.ok(picture.images.every(file=>!fs.existsSync(file)));
  assert.deepEqual(files.map(file=>fs.readFileSync(file)),[png,second]);
  const row={uuid:randomUUID(),role:'user',at:1,answer:'ok',status:'done',text:req.text,images:files,restored:true};
  const d={v:1,address:'t1',pid:1,session:randomUUID(),nativeId,offline:true,sequence:1,revision:1,pictures:true,state:'done',turns:[row]};
  const read = file=>JSON.stringify(file.endsWith('.head') ? {session:d.session,revision:d.revision,at:Date.now()} : d);
  const rendered = projection(await readSDK(read,dir,'t1',1));
  assert.deepEqual(rendered.history,[{text:req.text,images:files}]);
  assert.deepEqual(rendered.rows[0].images,files);
});

test('a remote image bundle never replaces or deletes a collision and rolls back partial staging',t=>{
  const {req,dir,media}=fixture(t);
  const encoded=png.toString('base64');
  Object.assign(req,{formats:['png','png'],text:'[Image 1][Image 2]',media:[encoded,encoded]});
  const [first,second]=picturePaths(dir,req);
  fs.writeFileSync(second,'untouched');
  assert.throws(()=>media.receive(req),{code:'EEXIST'});
  assert.ok(!fs.existsSync(first));
  media.close();
  assert.equal(fs.readFileSync(second,'utf8'),'untouched');
  fs.unlinkSync(second);
  for (const bytes of [undefined,'bad',encoded+'!','file.png']) {
    req.media[1]=bytes;
    assert.throws(()=>media.receive(req));
    assert.ok(!fs.existsSync(first) && !fs.existsSync(second));
  }
  req.media[1]=encoded;
  const staged=media.receive(req);
  assert.deepEqual(fs.readFileSync(second),png);
  staged.discard();
  assert.ok(!fs.existsSync(first) && !fs.existsSync(second));
});

test('history creation never overwrites an existing file or leaves a partial batch',async t=>{
  const {stage,req,dir,media} = fixture(t);
  req.text='[Image 1][Image 2]';
  await stage([png,png]);
  const picture=media.receive(req);
  const nativeId=randomUUID();
  const files=picturePaths(dir,{...req,session:nativeId});
  fs.writeFileSync(files[1],'existing');
  assert.throws(()=>media.preserve(picture,nativeId),{code:'EEXIST'});
  assert.ok(!fs.existsSync(files[0]));
  assert.equal(fs.readFileSync(files[1],'utf8'),'existing');
  assert.ok(picture.images.every(file=>fs.existsSync(file)));
  picture.discard();
  assert.throws(()=>media.preserve(picture,randomUUID()));
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[path.basename(files[1])]);
});

test('failed history writes roll back even the incomplete file and never start the turn',async t=>{
  const {stage,req,dir,media}=fixture(t);
  await stage([png]);
  const picture=media.receive(req);
  const write=fs.writeFileSync;
  const mock=t.mock.method(fs,'writeFileSync',(fd,bytes)=>{
    write(fd,bytes.subarray(0,8));
    throw Error('disk full');
  });
  let started=false;
  try {
    assert.throws(()=>media.preserve(picture,randomUUID(),()=>{started=true;}),/disk full/);
  } finally { mock.mock.restore(); }
  assert.equal(started,false);
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[path.basename(picture.images[0])]);
});

test('failed turn checkpoint removes history and leaves the queued image available to retry',async t=>{
  const {stage,req,dir,media}=fixture(t);
  await stage([png]);
  const picture=media.receive(req);
  const nativeId=randomUUID();
  assert.throws(()=>media.preserve(picture,nativeId,()=>{throw Error('save failed');}),/save failed/);
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[path.basename(picture.images[0])]);
  const [file]=media.preserve(picture,nativeId);
  assert.deepEqual(fs.readFileSync(file),png);
});

test('closing after a failed send drops the uncommitted copy for a native session',async t=>{
  const {stage,req,dir,media}=fixture(t);
  await stage([png]);
  const picture=media.receive(req);
  const [saved]=media.preserve(picture,randomUUID().toUpperCase());
  picture.discard();
  assert.ok(fs.existsSync(saved));
  media.close();
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[]);
});

test('only a verified picture and a valid saved session can create history',async t=>{
  const {stage,req,dir,media}=fixture(t);
  await stage([png]);
  const picture=media.receive(req);
  assert.throws(()=>media.preserve(picture,'bad-id'));
  assert.throws(()=>media.preserve(picture,req.session));
  assert.throws(()=>media.preserve({...picture,blocks:[]},randomUUID()));
  picture.blocks[0].source.data='dGFtcGVyZWQ=';
  assert.throws(()=>media.preserve(picture,randomUUID()));
  media.close();
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[]);
});

test('invalid, ambiguous and cancelled attachments leave no half-staged pictures',async t=>{
  const {stage,req,dir} = fixture(t);
  req.text='[Image 1][Image 2]';
  await assert.rejects(stage([png,Buffer.from('not png')]));
  let count=0;
  await assert.rejects(stage([png,png],()=>++count<=2));
  assert.deepEqual(fs.readdirSync(dir+'/sdk'),[]);
  for (const text of ['[Image 1][Image 1]','[Image 1]','[Image 2][Image 1]','[Image 01][Image 2]'])
    assert.equal(positioned(text,2),false);
  const wide=Buffer.from(png);
  wide.writeUInt32BE(10000,16);
  assert.throws(()=>pictureType(wide,wide.length));
  assert.throws(()=>pictureType(png,4*1024*1024+1));
  assert.equal(positioned('[Image 1][Image 2][Image 3][Image 4][Image 5]',5),false);
});

test('only session-bound names and matching formats are read, never a caller-provided path',async t=>{
  const {stage,req,dir,media} = fixture(t);
  await stage([png]);
  for (const bad of [{session:randomUUID()},{type:'decide'},{id:'../not-a-file'},{formats:['../untrusted']},{formats:['jpeg']}])
    assert.throws(()=>media.receive({...req,...bad}));
  const file=picturePaths(dir,req)[0];
  fs.writeFileSync(file,'invalid bytes');
  assert.throws(()=>media.receive(req));
  assert.ok(!fs.existsSync(file));
});

test('history and rendered rows share the same verified local snapshot, no arbitrary paths',async t=>{
  const {stage,req,dir,media} = fixture(t);
  await stage([png]);
  const {images} = media.receive(req);
  const row={uuid:randomUUID(),role:'user',at:1,answer:'ok',status:'done',text:req.text,images};
  const d={v:1,address:'t1',pid:1,session:req.session,offline:true,sequence:1,revision:1,pictures:true,state:'done',turns:[row]};
  const read = file=>JSON.stringify(file.endsWith('.head') ? {session:d.session,revision:d.revision,at:Date.now()} : d);
  const rendered = projection(await readSDK(read,dir,'t1',1));
  assert.deepEqual(rendered.history,[{text:req.text,images}]);
  assert.deepEqual(rendered.rows[0].images,images);
  row.images=['C:/arbitrary/sdk/'+path.basename(images[0])];
  await assert.rejects(readSDK(read,dir,'t1',1));
  row.images=images;
  row.role='peer';
  await assert.rejects(readSDK(read,dir,'t1',1));
});
