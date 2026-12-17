// Run via smoke.py after the SDK has committed the synthetic turn.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const id = process.argv[2];
if (!/^tslab[a-f0-9]{11}-/.test(path.basename(process.cwd())) || !/^t[a-z0-9]+$/.test(id)) throw Error('Lab only');
const home = path.resolve('profile-'+id);
for (const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CLAUDE_CONFIG_DIR']) process.env[k]=home;
const root = JSON.parse(readFileSync('fixture.json','utf8')).sdkRoot;
const require = createRequire(path.resolve(root,'package.json'));
const sdk = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
const read = file => readFileSync(file,'utf8').trimEnd().split('\n').map(JSON.parse);
const events = read(id+'.ndjson');
const session = events.find(e=>e.type==='epoch').session;
const sent = new Set(events.filter(e=>e.type==='submit').map(e=>e.uuid));
const projects = path.join(home,'projects');
const file = readdirSync(projects,{recursive:true}).find(f=>path.basename(f)===session+'.jsonl');
const count = records => records.filter(e=>sent.has(e.uuid)).length;
const opts = {dir:path.resolve('synthetic-project')};
const history = await sdk.getSessionMessages(session,opts);
const withSystem = await sdk.getSessionMessages(session,{...opts,includeSystemMessages:true});
console.log(JSON.stringify({sent:sent.size,raw:count(read(path.join(projects,file))),
  visible:count(history),withSystem:count(withSystem),rows:history.length}));
