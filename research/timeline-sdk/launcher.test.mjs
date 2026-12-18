import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {project,workerArgs,verifyRuntime,versions} from './launcher.mjs';
import {changeOption,inspect,loadRuntime,runtime,followTab,sdkTab,selectSession,sessionLabel,target} from '../../threads/mods/threads-new/sdk-launch.js';

const home = 'C:/User Name/Herdr';
const node = 'C:\\Program Files\\nodejs\\node.exe';
const marker = {node,version:1,release:randomUUID(),fixture:false};
const env = runtime(home,JSON.stringify(marker));
const key = 'a'.repeat(64);
const session = {id:randomUUID(), at:Date.now(), title:'Shipping SDK', ready:true};
const space = {id:'sp123'};
const place = target('thread',space,'D:\\My workspace\\$safe & test');
const setup = () => ({...place,runtime:{...env,fixture:true},ready:true,key,sessions:[session]});

test('local SDK tabs require a known project and a shell-safe executable', () => {
  assert.deepEqual(place,{space:'sp123',folder:'D:\\My workspace\\$safe & test'});
  for (const mode of ['delegate','space']) assert.equal(target(mode,space,place.folder),null);
  for (const row of [null,{}, {id:'sp1',machine:'devbox'}, {id:'cloud/sp1'}])
    assert.equal(target('thread',row,place.folder),null);
  for (const dir of ['.',undefined,'C:relative','/home/dev','C:\\one\ntwo'])
    assert.equal(target('thread',space,dir),null);
  for (const change of [{version:2},{node:'node'},{node:'C:/bin/node.exe & calc'},
    {node:'C:/$(calc)/node.exe'},{node:'C:/bin/cmd.exe'}, {release:[marker.release]},{release:'..'}])
    assert.throws(()=>runtime(home,JSON.stringify({...marker,...change})));
  assert.throws(()=>runtime('C:/bad%profile',JSON.stringify(marker)));
});

test('probe is read-only and binds its result to this local runtime and project', async () => {
  const sdk = setup();
  const response = {key,release:marker.release,fixture:true,sessions:[session,{id:'not-uuid'}]};
  const checked = await inspect(sdk,async (exe,args,options)=>{
    assert.equal(exe,node);
    assert.deepEqual(args,[env.script,'--probe']);
    assert.equal(options.cwd,place.folder);
    assert.equal(options.on,undefined);
    return {code:0,stdout:JSON.stringify(response)};
  });
  assert.deepEqual(checked,{key,sessions:[session],ready:true});
  for (const change of [{release:randomUUID()},{fixture:false},{key:'--enable'},{sessions:null}])
    await assert.rejects(()=>inspect(sdk,async()=>({code:0,stdout:JSON.stringify({...response,...change})})));
  await assert.rejects(()=>inspect(sdk,async()=>({code:1})));
  assert.deepEqual(sdkTab(sdk,place,false),{...place,name:'Claude SDK',argv:[node,env.script,'--run',key],focus:true});
  for (const dest of [null,{...place,folder:'D:\\changed'},{...place,space:'sp2'}])
    assert.equal(sdkTab(sdk,dest,false),null);
  for (const change of [{ready:false},{history:true},{key:'--live'},{resume:{...session}}])
    assert.equal(sdkTab({...sdk,...change},place,true),null);
});

test('a new local SDK tab opens Timeline once and honors focus changes during startup', async () => {
  const tab = sdkTab(setup(),place,false);
  const original = {id:'tb1',active:true,name:'Terminal'};
  const created = {id:'tb2',active:true,name:'Claude SDK'};
  const ready = {app:'timeline-sdk',address:'t2'};
  const space = (extra=[],active=true) => ({id:place.space,active,tabs:[original,...extra]});
  async function exercise(snapshots,choices) {
    let i = 0;
    const selected = [];
    const follow = followTab(tab,()=>[snapshots[i]],id=>id===created.id ? choices[i] : [],
      (address,id)=>selected.push([address,id]));
    await follow(async ms=>{ assert.equal(ms,100); i=Math.min(snapshots.length-1,i+1); });
    return selected;
  }
  const visible = space([created]);
  assert.deepEqual(await exercise([space(),space(),visible,visible],[[],[],[],[ready]]),[['t2','tb2']]);
  for (const conflict of [space([created],false),space([{...created,active:false}]),
    space([created,{id:'tb3'}]),space([{...created,name:'Other'}]),space()]) {
    assert.deepEqual(await exercise([space(),visible,conflict,visible],[[],[],[],[ready]]),[]);
  }
  for (const other of [[],[ready,ready],[{app:'timeline-sdk-remote',address:'remote/t2'}],[{app:'claude-code'}]])
    assert.deepEqual(await exercise([space(),visible],[[],other]),[]);
});

test('opening a saved session clears inherited privileges and rejects stale decisions', () => {
  const sdk = setup();
  for (const option of ['save','develop','trusted','mcp','peers']) changeOption(sdk,option);
  assert.deepEqual(sdkTab(sdk,place,true).argv.slice(4),['--save','--develop','--project-settings','--mcp','--allow-peers']);
  changeOption(sdk,'develop');
  assert.equal(sdk.mcp,false);
  assert.equal(sdk.trusted,false);
  changeOption(sdk,'mcp');
  assert.equal(sdk.mcp,false);
  selectSession(sdk,{...session,ready:false});
  assert.equal(sdk.resume,undefined);
  selectSession(sdk,session);
  assert.ok(sessionLabel(session).endsWith(session.id.slice(0,8)));
  assert.deepEqual(sdkTab(sdk,place,true).argv.slice(4),['--resume',session.id]);
  selectSession(sdk,null);
  assert.deepEqual(sdkTab(sdk,place,true).argv.slice(4),[]);
  const cfg = {fixture:false,claude:'C:/bin/claude.exe',sdkRoot:'C:/Program Files/SDK'};
  const args = {run:key,resume:session.id};
  assert.throws(()=>workerArgs(cfg,home,args,key), /Claude Code/);
  assert.deepEqual(workerArgs({...cfg,cli:true},home,{...args,cli:true},key),[]);
  assert.throws(()=>workerArgs({...cfg,cli:true},home,{...args,cli:true,resume:'bad-id'},key), /Invalid Claude session/);
  assert.deepEqual(workerArgs({...cfg,fixture:true},home,args,key),['--offline','--app-home',home,'--resume',session.id]);
  assert.equal(sdkTab({...sdk,runtime:{...env,cli:true}},place,false),null);
  assert.ok(sdkTab({...sdk,runtime:{...env,cli:true},cli:true},place,false).argv.includes('--cli'));
  for (const change of [{run:'b'.repeat(64)},{save:true},{probe:true},{resume:'bad-id'},
    {mcp:true},{'project-settings':true},{mcp:true,develop:true}])
    assert.throws(()=>workerArgs(cfg,home,{...args,...change},key));
  assert.ok(!sdkTab(sdk,place,true).argv.includes(session.title));
  assert.throws(()=>project(home,{fixture:true},place.folder));
  assert.equal(project(home,cfg,place.folder),place.folder);
});

test('the pinned dependencies must come directly from the selected installation', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'sdk-runtime-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const config = {sdkRoot:root,node:process.execPath,claude:process.execPath};
  for (const [name,version] of Object.entries(versions)) {
    const dir = path.join(root,'node_modules',name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name,version,main:'index.js'}));
    fs.writeFileSync(path.join(dir,'index.js'),'module.exports = {};');
  }
  verifyRuntime(config);
  fs.writeFileSync(path.join(root,'node_modules','zod','package.json'),JSON.stringify({name:'zod',version:'0'}));
  assert.throws(()=>verifyRuntime(config),/Expected zod@/);
  assert.throws(()=>verifyRuntime({...config,claude:path.join(root,'missing.exe')}));
});

test('a failed upgrade preserves the installed pointer and does not run Claude', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'timeline-setup-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const active = path.join(folder,'data','timeline-terminal-chat','runtime','current.json');
  fs.mkdirSync(path.dirname(active),{recursive:true});
  fs.writeFileSync(active,JSON.stringify(marker));
  const installer = fileURLToPath(new URL('./setup-sdk.mjs',import.meta.url));
  const result = spawnSync(process.execPath,[installer,'--app-home',folder,'--sdk-root',folder,'--claude',process.execPath],
    {cwd:folder,timeout:10000,windowsHide:true});
  assert.equal(result.status,1);
  assert.deepEqual(JSON.parse(fs.readFileSync(active,'utf8')),marker);
});

test('native launch resets SDK authority and shares no SDK opt-ins',()=>{
  const cfg={cli:true,fixture:true};
  const sdk={...setup(),runtime:{...env,cli:true,fixture:true}};
  for(const flag of ['develop','trusted','mcp','save','peers']) changeOption(sdk,flag);
  changeOption(sdk,'cli');
  assert.equal(sdk.cli,true);
  const tab=sdkTab(sdk,place,false);
  assert.deepEqual(tab.argv.slice(2),['--run',key,'--cli']);
  for(const flag of ['develop','trusted','mcp','save','peers']) {
    assert.equal(sdk[flag],false);
    assert.equal(sdkTab({...sdk,[flag]:true},place,false),null);
  }
  selectSession(sdk,session);
  assert.deepEqual(sdkTab(sdk,place,false).argv.slice(-2),['--resume',session.id]);
  for(const flag of ['develop','project-settings','mcp','save','allow-peers'])
    assert.throws(()=>workerArgs(cfg,home,{run:key,cli:true,[flag]:true},key));
  assert.throws(()=>workerArgs({...cfg,cli:false},home,{run:key,cli:true},key));
  changeOption(sdk,'cli');
  assert.equal(sdk.cli,false);
  assert.ok(!sdkTab(sdk,place,true).argv.includes('--cli'));
});

test('remote preflight and launch never fall back to a local runtime or another alias',async()=>{
  const machine='home-pc';
  const folder='C:/Documents/Workspace';
  const route={home:'D:/Remote',node,receiver:'D:/Remote/runtime/ssh-deliver.mjs'};
  const reads=[];
  const read=async(p,opt)=>{
    reads.push([p,opt?.on]);
    return JSON.stringify(opt?.on ? {...marker,cli:true} : {[machine]:route});
  };
  const installed=await loadRuntime(home,machine,read);
  assert.deepEqual(reads,[
    [home+'/data/timeline-terminal-chat/sdk-remotes.json',undefined],
    [route.home+'/data/timeline-terminal-chat/runtime/current.json',machine]]);
  const space={machine,id:machine+'/sp1'};
  const current=target('thread',space,folder,machine);
  const sdk={...current,runtime:installed,ready:true,key,sessions:[session]};
  await inspect(sdk,async(exe,args,options)=>{
    assert.equal(options.on,machine);
    assert.equal(options.cwd,folder);
    assert.equal(exe,node);
    assert.deepEqual(args,[installed.script,'--probe','--remote']);
    return {code:0,stdout:JSON.stringify({key,fixture:false,release:installed.release,sessions:[session]})};
  });
  assert.equal(target('thread',space,folder,'other'),null);
  assert.equal(sdkTab(sdk,place,false),null);
  assert.equal(sdkTab(sdk,current,true),null);
  sdk.cli = true;
  assert.deepEqual(sdkTab(sdk,current,true).argv.slice(2),['--run',key,'--remote','--cli']);
  assert.equal(await loadRuntime(home,'not-present',read),undefined);
  assert.equal(await loadRuntime(home,'../no',read),undefined);
  for(const bad of [{node:'node'},{home:'./bad'},{receiver:'C:/any.js'}]) {
    await assert.rejects(()=>loadRuntime(home,machine,async()=>JSON.stringify({[machine]:{...route,...bad}})));
  }
});
