import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { inspectTool } from './scope.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'timeline-scope-'));
  const root = path.join(base,'project');
  const cleanup = [() => fs.rmdirSync(base)];
  t.after(() => { for (const remove of cleanup.reverse()) remove(); });
  function folder(name) {
    const dir = path.join(base,name);
    fs.mkdirSync(dir);
    cleanup.push(() => fs.rmdirSync(dir));
    return dir;
  }
  function file(name,contents='one\r\ntwo') {
    const p = path.join(root,name);
    fs.writeFileSync(p,contents,{flag:'wx'});
    cleanup.push(() => fs.unlinkSync(p));
    return p;
  }
  function link(name,src,type) {
    const dest = path.join(root,name);
    if (type === 'hard') fs.linkSync(src,dest);
    else fs.symlinkSync(src,dest,type);
    cleanup.push(() => fs.unlinkSync(dest));
    return dest;
  }
  folder('project');
  folder('project/src');
  const read = (file_path,extra={}) => inspectTool(root,'Read',{file_path,...extra});
  const write = (file_path,content='new') => inspectTool(root,'Write',{file_path,content});
  const edit = (file_path,changes={}) => inspectTool(root,'Edit',{file_path,old_string:'one',new_string:'two',...changes});
  return {root,folder,file,link,read,write,edit};
}

test('absolute and relative paths display the same project-relative name and preserve exact input identity',t=>{
  const {file,read,edit,write}=fixture(t);
  const target=file('src/範例.txt','one\r\ntext ⚙');
  for (const path of [target,'src/範例.txt','./src/範例.txt']) {
    const snapshot=read(path,{offset:0,limit:10});
    assert.equal(snapshot.relative,'src/範例.txt');
    assert.match(snapshot.fingerprint,/^[a-f0-9]{64}$/);
    assert.deepEqual(snapshot,read(path,{limit:10,offset:0}));
    assert.notEqual(snapshot.fingerprint,read(path,{limit:1}).fingerprint);
    assert.notEqual(edit(path).fingerprint,edit(path,{replace_all:true}).fingerprint);
    assert.notEqual(edit(path).fingerprint,edit(path,{new_string:'changed'}).fingerprint);
  }
  const create=write('src/new.js','測試\n\t文字');
  assert.notEqual(create.fingerprint,write('src/new.js','different').fingerprint);
  file('src/new.js');
  assert.throws(()=>write('src/new.js'));
  assert.throws(()=>write('absent/new.js'));
  assert.throws(()=>edit('absent.txt'));
  assert.throws(()=>read('absent.txt'));
  assert.throws(()=>read('src'));
});

test('changed file and recreated parent invalidate consent, unrelated edits do not',t=>{
  const {root,file,read,write}=fixture(t);
  const target=file('one');
  const original=read('one');
  file('another.txt');
  assert.deepEqual(read('one'),original);
  const mtime=fs.statSync(target).mtime;
  fs.writeFileSync(target,'two\r\none');
  fs.utimesSync(target,mtime,mtime);
  assert.notEqual(read('one').fingerprint,original.fingerprint);
  const fresh=write('src/new.js');
  const src=path.join(root,'src');
  fs.rmdirSync(src);
  fs.mkdirSync(src);
  assert.notEqual(write('src/new.js').fingerprint,fresh.fingerprint);
});

test('reject absolute siblings, device names, aliases, UNC paths, ADS, and dot segments before resolving',t=>{
  const {root,write}=fixture(t);
  for (const file of ['', '.', '..', '../test', 'src/../test', 'src\\..\\test', 'src//test', 'src/file.',
    'src/file ', 'src/ file', 'src/.. /file','~/test', 'SRC~1/file', 'CON', 'nul.txt','COM1.txt',
    'PRN .md','CONIN$', 'AUX', 'LPt⁹.log', 'src/foo:bar','file::$DATA','//server/share','\\\\?\\C:\\foo',
    '\\\\.\\COM1','\\\\localhost\\admin$\\name','C:relative.txt','*','a?','%TEMP%/a','a\0b','a\nb',
    'a\r\nb','a\tb','a\u202Eb','a\u200Bb', 'a\u2069b','a\ud800b','a'.repeat(256),
    path.join(root+'-other','target.txt'),path.join(root,'..','target.txt')]) {
    assert.throws(()=>write(file),undefined,JSON.stringify(file));
  }
  assert.throws(()=>inspectTool('.', 'Write',{file_path:'file',content:'text'}));
});

test('deny hidden metadata, sensitive filenames and common private-key material',t=>{
  const {write,read,file,folder}=fixture(t);
  assert.throws(()=>inspectTool(folder('project/.git'),'Write',{file_path:'config',content:'x'}));
  assert.throws(()=>write('file.txt','-----BEGIN PRIVATE KEY-----\nsynthetic'));
  for(const path of ['.env','.ENV.local','.git/config','.aws/credentials','src/.ssh/key','.claude/settings.json',
    'credentials.json','private.key','id_ed25519','project.pfx','client-secret.json','auth.json','secret.pem']) {
    assert.throws(()=>write(path));
  }
  file('example.txt','-----BEGIN PRIVATE KEY-----\nsynthetic');
  assert.throws(()=>read('example.txt'));
});

test('reject directories reached through junctions, linked targets and extra hard links',t=>{
  const {root,link,file,write,read}=fixture(t);
  file('src/test');
  const jump=link('via-link',path.join(root,'src'),'junction');
  assert.throws(()=>read('via-link/test'));
  assert.throws(()=>write('via-link/created'));
  assert.throws(()=>inspectTool(jump,'Read',{file_path:'test'}));
  link('duplicate',file('original'),'hard');
  assert.throws(()=>read('original'));
  assert.throws(()=>read('duplicate'));
});

test('reject existing and dangling symbolic links even on a create',t=>{
  const {root,link,file,write,read}=fixture(t);
  try { link('link',file('regular'),'file'); }
  catch (e) {
    if (process.platform==='win32' && e.code==='EPERM') return t.skip('Windows symlink creation not available');
    throw e;
  }
  assert.throws(()=>read('link'));
  link('dangling',path.join(root,'missing'),'file');
  assert.throws(()=>write('dangling'));
});

test('reject invalid schemas, unbounded fields and invisible controls',t=>{
  const {root,file,read,write,edit}=fixture(t);
  file('note');
  assert.throws(()=>inspectTool(root,'Bash',{command:'echo'}));
  for (const args of [null, [], 'bad', {file_path:null}, {file_path:'note',allow_large:true},
    {file_path:'note',bad:undefined},Object.create({file_path:'note'}),
    {get file_path(){return 'note';}}, {file_path:'note',[Symbol('extra')]:0}]) {
    assert.throws(()=>inspectTool(root,'Read',args));
  }
  for (const x of [{limit:0},{limit:1.5},{offset:-1},{offset:'1'},{limit:2001},{limit:Infinity}])
    assert.throws(()=>read('note',x));
  for (const content of [null,[],23,'\x00','\x1b[1m','a\rb','a\u200db','a\u2028b','a\u2066b','a\ud800b','x'.repeat(8193)]) {
    assert.throws(()=>write('new',content));
    assert.throws(()=>edit('note',{new_string:content}));
  }
  assert.throws(()=>edit('note',{old_string:''}));
  assert.throws(()=>edit('note',{replace_all:1}));
  file('at-limit','a'+'b'.repeat(256*1024-1));
  assert.ok(edit('at-limit',{old_string:'a',new_string:'b'}));
  for (const replace_all of [undefined,false,true]) {
    const operation={old_string:'a',new_string:'bc'};
    if (replace_all !== undefined) operation.replace_all=replace_all;
    assert.throws(()=>edit('at-limit',operation));
  }
  file('many','a'.repeat(1024));
  assert.throws(()=>edit('many',{old_string:'a',new_string:'x'.repeat(1024),replace_all:true}));
  assert.ok(edit('many',{old_string:'a',new_string:'a\r\n\tb',replace_all:true}));
  assert.throws(()=>edit('note',{old_string:'a'.repeat(4096),new_string:'a'.repeat(4097)}));
  for (const [index,content] of [Buffer.from([0xff]),Buffer.alloc(1),'x'.repeat(256*1024+1),'a\u202Eb'].entries()) {
    file('bad'+index,content);
    assert.throws(()=>read('bad'+index));
  }
});
