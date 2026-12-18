// Stage a self-contained worker release. Only replace the profile's pointer
// once its local dependency versions, imports and read-only listing all work.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {parseArgs} from 'node:util';
import {verifyRuntime, versions} from './launcher.mjs';
import {pluginFiles} from './cli-worker.mjs';

const source = path.dirname(fileURLToPath(import.meta.url));
const json = file => JSON.parse(fs.readFileSync(file,'utf8'));
const write = (file,data) => fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
const dir = file => fs.mkdirSync(file,{recursive:true, mode:0o700});
const name = 'timeline-terminal-chat';

function location(p) {
  if (!p || !path.isAbsolute(p)) throw Error('Specify absolute paths');
  return path.resolve(p);
}

function copySources(folder,target,pattern) {
  dir(target);
  for (const file of fs.readdirSync(folder,{withFileTypes:true})) {
    if (!file.isFile() || !pattern.test(file.name) || file.name.endsWith('.test.mjs') || file.name === 'archive-fixture.mjs') continue;
    fs.copyFileSync(path.join(folder,file.name),path.join(target,file.name),fs.constants.COPYFILE_EXCL);
  }
}

async function smoke(config, release) {
  verifyRuntime(config);
  if (config.hc) {
    if (!path.isAbsolute(config.hc) || !fs.statSync(config.hc).isFile()) throw Error('Missing Herdr Core executable');
    for (const part of pluginFiles) if (!fs.statSync(path.join(release,'research','timeline-sdk','claude-mod',part)).isFile())
      throw Error('Missing Claude Code Mod files');
  }
  const require = createRequire(path.join(config.sdkRoot,'package.json'));
  const sdk = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
  if (typeof sdk.getSessionMessages !== 'function' || typeof sdk.listSessions !== 'function')
    throw Error('Missing read-only session APIs');
  const dir = path.join(release,'research','timeline-sdk');
  // Exercise the installed dependency graph and read-only API. No Claude
  // process, credentials or model are needed to verify the installation.
  for (const part of ['launcher.mjs','cli-worker.mjs','remote-inbox.mjs'])
    await import(pathToFileURL(path.join(dir,part)).href);
  await sdk.listSessions({dir:release,limit:1});
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
async function setup() {
  const {values:args} = parseArgs({options:{
    'app-home':{type:'string'}, 'sdk-root':{type:'string'}, claude:{type:'string'},
    fixture:{type:'boolean'},check:{type:'boolean'},
  }});
  const home = location(args['app-home']);
  const runtime = path.join(home,'data',name,'runtime');
  const current = path.join(runtime,'current.json');
  // Scripts run inside Herdr's interactive terminal. Avoid paths that need
  // shell-specific expansion. Project paths are sent via cwd, never as argv.
  if (/[&|<>`"'$%;!^()\p{Cc}\p{Cf}]/u.test(home + process.execPath)) throw Error('Use ordinary profile and Node paths');
  let selected;
  if (args.check) {
    if (args.fixture || args.claude || args['sdk-root']) throw Error('Check the active release separately');
    selected = json(current);
    if (!uuid.test(selected.release)) throw Error('Unknown runtime release');
    const release = path.join(runtime,selected.release);
    const config = json(path.join(release,'config.json'));
    if (config.home !== home || config.release !== selected.release || selected.version !== 1 || config.version !== 1 ||
        config.fixture !== selected.fixture || selected.node !== config.node) throw Error('Invalid runtime profile');
    await smoke(config,release);
  } else {
    const id = randomUUID();
    const hc=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)
      .map(dir=>path.join(dir,process.platform==='win32'?'hc.exe':'hc')).find(file=>fs.existsSync(file));
    if (!hc) throw Error('Install Herdr Core on PATH before setup');
    selected = {version:1,release:id,node:process.execPath,fixture:!!args.fixture,cli:true};
    const config = {...selected,home,hc,sdkRoot:location(args['sdk-root']),claude:location(args.claude)};
    verifyRuntime(config);
    if (config.fixture && !/^tslab[a-f0-9]{11}$/.test(process.env.HC_SESSION)) throw Error('Use a disposable Core for fixtures');
    const release = path.join(runtime,id);
    dir(runtime);
    fs.mkdirSync(release,{mode:0o700});
    // Keep the original import tree. No source checkout is needed after setup.
    const worker = path.join(release,'research','timeline-sdk');
    // The old headless engine exists only in the disposable regression lab.
    // A production installation runs a single, native Claude process.
    if (config.fixture) copySources(source,worker,/\.mjs$/);
    else {
      dir(worker);
      for (const part of ['channel','cli-pictures','cli-state','cli-worker','environment','launcher',
        'native-history','pending','pictures','remote-inbox','saved','ssh-deliver','terminal']) {
        fs.copyFileSync(path.join(source,part+'.mjs'),path.join(worker,part+'.mjs'),fs.constants.COPYFILE_EXCL);
      }
    }
    for (const part of pluginFiles) {
      const dest=path.join(release,'research','timeline-sdk','claude-mod',part);
      dir(path.dirname(dest));
      fs.copyFileSync(path.join(source,'claude-mod',part),dest,fs.constants.COPYFILE_EXCL);
    }
    const relative = path.join('threads','mods',name);
    for (const sub of ['','providers']) {
      copySources(path.join(source,'..','..',relative,sub),path.join(release,relative,sub),/\.m?js$/);
    }
    write(path.join(release,'package.json'),{type:'module',private:true});
    write(path.join(release,'config.json'),config);
    await smoke(config,release);
    const next = path.join(runtime,id+'.json');
    write(next,selected);
    fs.renameSync(next,current);
  }
  console.log(JSON.stringify({home,...selected,versions,healthy:true}));
}

setup().catch(error=>{console.error('SDK setup:',error.message);process.exitCode=1;})
