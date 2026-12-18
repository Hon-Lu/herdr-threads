// The launcher runs under the same Node PID as the worker. Herdr uses that PID
// to associate its terminal with a publication. Do not spawn a second process.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import {nativeSessions} from './saved.mjs';

export const versions = {'@anthropic-ai/claude-agent-sdk':'0.3.330', zod:'4.6.7'};
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const same = (a,b) => path.relative(a,b) === '';
const requireCondition = (ok, message) => { if (!ok) throw Error(message); };

export function verifyRuntime(config) {
  const {sdkRoot,claude,node} = config;
  const [major,minor] = process.versions.node.split('.').map(Number);
  requireCondition(major > 22 || (major === 22 && minor >= 12), 'Use Node 22.12 or newer');
  requireCondition(path.isAbsolute(node) && same(process.execPath,node),'Node changed. Run setup-sdk.ps1 again');
  requireCondition(path.isAbsolute(claude) && fs.statSync(claude).isFile(), 'Missing Claude Code executable');
  requireCondition(path.isAbsolute(sdkRoot), 'Use an absolute SDK path');
  const resolve = createRequire(path.join(sdkRoot,'package.json'));
  for (const [name,expected] of Object.entries(versions)) {
    const base = path.join(sdkRoot,'node_modules',name);
    const pkg = read(path.join(base,'package.json'));
    const relative = path.relative(fs.realpathSync(base), resolve.resolve(name));
    requireCondition(pkg.name === name && pkg.version === expected && relative &&
      !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..', 'Expected '+name+'@'+expected);
  }
}

export function project(home, config, cwd) {
  if (!config.fixture) return cwd;
  // No fallback to the live SDK if an isolated test profile gets copied.
  const lab = /^tslab[a-f0-9]{11}$/.test(process.env.HC_SESSION) &&
    path.basename(cwd).startsWith(process.env.HC_SESSION+'-') && same(home,path.join(cwd,'HERDR_APP_HOME'));
  requireCondition(lab, 'Use the original test Core and App home');
  const fixture = read(path.join(cwd,'fixture.json'));
  requireCondition(same(fixture.sdkRoot,config.sdkRoot) && same(fixture.claude,config.claude),'Test environment changed');
  return path.join(cwd,'synthetic-project');
}

export function workerArgs(config, home, args, key) {
  requireCondition(args.run === key && !args.probe, 'The launch target changed. Reopen New tab');
  requireCondition(!args.save || args.resume === undefined, 'Choose a new or saved session');
  requireCondition(!args['project-settings'] || args.develop, 'Enable development tools first');
  requireCondition(!args.mcp || args['project-settings'], 'Enable trusted project settings first');
  requireCondition(!args.cli || (config.cli && !args.mcp && !args['project-settings'] && !args.develop &&
    !args['allow-peers'] && !args.save),'Native Claude Code manages tools, settings and history');
  requireCondition(args.cli || config.fixture, 'Start Timeline with Claude Code');
  if (args.resume !== undefined) {
    // The worker checks native ownership in the selected folder under its lock.
    requireCondition(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(args.resume),'Invalid Claude session ID');
  }
  if (args.cli) return [];
  const flags = ['--offline','--app-home',home];
  if (args.remote) flags.push('--remote');
  if (args.resume !== undefined) flags.push('--resume',args.resume);
  for (const flag of ['save','develop','project-settings','mcp','allow-peers']) if (args[flag]) flags.push('--'+flag);
  return flags;
}

async function main() {
  const {values:args} = parseArgs({options:{
    cli:{type:'boolean'},remote:{type:'boolean'},probe:{type:'boolean'},run:{type:'string'},resume:{type:'string'},
    save:{type:'boolean'},develop:{type:'boolean'},'project-settings':{type:'boolean'},
    mcp:{type:'boolean'},'allow-peers':{type:'boolean'},
  }});
  const here = path.dirname(fileURLToPath(import.meta.url));
  const release = path.resolve(here,'../..');
  const runtime = path.dirname(release), home = path.resolve(runtime,'../../..');
  const config = read(path.join(release,'config.json'));
  const marker = read(path.join(runtime,'current.json'));
  requireCondition(config.version === 1 && marker.version === 1 && config.release === path.basename(release) &&
    marker.release === config.release && marker.node === config.node && marker.fixture === config.fixture &&
    same(home,config.home),'Runtime changed. Reopen New tab');
  verifyRuntime(config);
  const cwd = project(home,config,process.cwd());
  const key = createHash('sha256').update(JSON.stringify([home,config.release,cwd,config.fixture,!!args.remote])).digest('hex');
  if (args.probe) {
    requireCondition(args.run === undefined,'Choose one operation');
    // This short-lived process only lists native session metadata for New tab.
    // The isolated App fixture and its worker share a disposable Claude profile.
    if (config.fixture) process.env.CLAUDE_CONFIG_DIR = path.resolve('profile-saved');
    const require = createRequire(path.join(config.sdkRoot,'package.json'));
    const {listSessions} = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
    const sessions = await nativeSessions(listSessions,cwd);
    console.log(JSON.stringify({key,release:config.release,fixture:config.fixture,sessions}));
    return;
  }
  const flags = workerArgs(config,home,args,key);
  if (args.cli) {
    const {runCLI}=await import('./cli-worker.mjs');
    return runCLI(config,args);
  }
  requireCondition(config.fixture === true, 'SDK worker restricted to offline tests');
  process.argv = [process.execPath,path.join(here,'alpha.mjs'),...flags];
  await import('./alpha.mjs');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error('Timeline SDK:',error.message); process.exitCode = 1; });
}
