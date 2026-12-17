import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {project,workerArgs,verifyRuntime,versions} from './launcher.mjs';
import {changeOption,inspect,runtime,followTab,sdkTab,selectSession,sessionLabel,target} from '../../threads/mods/threads-new/sdk-launch.js';

const home = 'C:/User Name/Herdr';
const node = 'C:\\Program Files\\nodejs\\node.exe';
const marker = {node,version:1,release:randomUUID(),fixture:false};
const env = runtime(home,JSON.stringify(marker));
const key = 'a'.repeat(64);
const session = {id:randomUUID(), at:Date.now(), turns:2, ready:true};
const space = {id:'sp123'};
const place = target('thread',space,'D:\\My workspace\\$safe & test');
const setup = () => ({...place,runtime:env,ready:true,key,sessions:[session]});

test('an SDK tab must be local, in a known project, installed with a shell-safe executable', () => {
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
  const response = {key,release:marker.release,fixture:false,sessions:[session,{id:'not-uuid'}]};
  const checked = await inspect(sdk,async (exe,args,options)=>{
    assert.equal(exe,node);
    assert.deepEqual(args,[env.script,'--probe']);
    assert.equal(options.cwd,place.folder);
    assert.equal(options.on,undefined);
    return {code:0,stdout:JSON.stringify(response)};
  });
  assert.deepEqual(checked,{key,sessions:[session],ready:true});
  for (const change of [{release:randomUUID()},{fixture:true},{key:'--enable'},{sessions:null}])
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
  assert.match(sessionLabel(session),/2 turns/);
  assert.deepEqual(sdkTab(sdk,place,true).argv.slice(4),['--resume',session.id]);
  selectSession(sdk,null);
  assert.deepEqual(sdkTab(sdk,place,true).argv.slice(4),[]);
  const cfg = {fixture:false,claude:'C:/bin/claude.exe',sdkRoot:'C:/Program Files/SDK'};
  const rows = [{...session,phase:'complete'}];
  const args = {run:key,resume:session.id};
  assert.deepEqual(workerArgs(cfg,home,args,key,rows),['--live','--sdk-root',cfg.sdkRoot,'--claude',cfg.claude,
    '--app-home',home,'--resume',session.id]);
  for (const change of [{run:'b'.repeat(64)},{save:true},{probe:true},{resume:'bad-id'},
    {mcp:true},{'project-settings':true},{mcp:true,develop:true}])
    assert.throws(()=>workerArgs(cfg,home,{...args,...change},key,rows));
  for (const missing of [[],[{...session,phase:'active'}],[{...session,phase:'complete',turns:0}]])
    assert.throws(()=>workerArgs(cfg,home,args,key,missing));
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
