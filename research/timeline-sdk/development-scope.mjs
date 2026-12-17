// Only an explicitly enabled SDK worker on the project host may use these tools.
// The check covers a single tool request. A user-approved shell, skill, agent or
// MCP tool can run code with the host's privileges. This is not an OS sandbox.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {inspectTool, inspectSearchRoot} from './scope.mjs';
import {inspectShell} from './shell-scope.mjs';
import {developmentTool} from '../../threads/mods/timeline-terminal-chat/providers/sdk-tools.js';

// Glob and Grep can return nested files without calling the Read hook.
// Ask the native SDK to exclude credential paths during the search itself.
// One pattern per rule: brace expansion is not supported by this matcher.
export const searchExclusions = [
  '.env*','.npmrc','.netrc','.mcp.json','.claude/settings*.json',
  ...['.git','.ssh','.aws','.azure','.gnupg','.kube','.docker'].map(dir=>dir+'/**'),
  ...['auth','credentials','credential','secret','secrets','token','tokens','password','passwords',
    'service-account','service_account','private-key','private_key','api-key','api_key'].map(name=>name+'.*'),
  'id_rsa*','id_dsa*','id_ecdsa*','id_ed25519*','*.key','*.pem','*.pfx','*.p12','*.p8','*.jks','*.kdbx',
].map(pattern=>'Read(**/'+pattern+')');

const readOnly = ['Read','Glob','Grep','AskUserQuestion','ExitPlanMode'];
export function planBlocked(data, mode, name) {
  return (mode === 'plan' || data.controls?.mode === 'plan') && !readOnly.includes(name);
}
const hidden = /[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/u;
const credential = /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)|gh[pousr]_)[a-zA-Z0-9_-]{12,}/;
const privateKey = /^(?:authorization|password|(?:api|private)[_-]?key|(?:access|refresh)[_-]?token|secret)$/i;
const object = value => value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const fields = (obj, keys) => object(obj) && Object.keys(obj).every(k=>keys.includes(k));
const names = v => typeof v === 'string' && /^[\w.:-]{1,160}$/.test(v);
const text = v => typeof v === 'string' && v.trim().length > 0;
function requireValid(ok) {
  if (!ok) throw Error('Unsupported tool input, location or permission mode');
}

function literal(value, depth = 0) {
  requireValid(depth < 16);
  if (typeof value === 'string') requireValid(!hidden.test(value) && !credential.test(value));
  else if (Array.isArray(value)) value.forEach(item=>literal(item,depth+1));
  else if (object(value)) {
    for (const [k,v] of Object.entries(value)) {
      requireValid(!hidden.test(k) && !privateKey.test(k) && !['__proto__','prototype','constructor'].includes(k));
      literal(v,depth+1);
    }
  } else requireValid(value === null || typeof value === 'boolean' || Number.isFinite(value));
}

function questions(input) {
  requireValid(fields(input,['questions','metadata']) && Array.isArray(input.questions) &&
    input.questions.length >= 1 && input.questions.length <= 4);
  if (input.metadata) requireValid(fields(input.metadata,['source']) && typeof input.metadata.source === 'string');
  const unique = new Set();
  for (const q of input.questions) {
    requireValid(fields(q,['header','question','multiSelect','options']) && text(q.header) && text(q.question) &&
      q.question.length <= 1024 && !['__proto__','prototype','constructor'].includes(q.question) &&
      !unique.has(q.question) && typeof q.multiSelect === 'boolean' &&
      Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= 4);
    unique.add(q.question);
    for (const o of q.options) requireValid(fields(o,['label','description','preview']) &&
      text(o.label) && o.label.length <= 256 && typeof o.description === 'string' &&
      (o.preview === undefined || typeof o.preview === 'string'));
    requireValid(new Set(q.options.map(o=>o.label)).size === q.options.length);
  }
}

// Multi-select answers are submitted in displayed order, comma-separated as
// expected by the SDK. Do not accept a forged key, free-form payload or label.
export function validAnswers(input, answers) {
  return object(answers) && Object.keys(answers).length === input.questions.length && input.questions.every(q=>{
    if (!Object.hasOwn(answers,q.question)) return false;
    for (let mask=1; mask < (1 << q.options.length); mask++) {
      const choices = q.options.filter((_,i)=>mask & (1 << i));
      if ((q.multiSelect || choices.length === 1) && choices.map(o=>o.label).join(', ') === answers[q.question])
        return true;
    }
    return false;
  });
}

function search(name, input) {
  const counts = ['-A','-B','-C','context','head_limit','offset'];
  const flags = ['-i','-n','-o','multiline'];
  const base = ['pattern','path'];
  requireValid(text(input.pattern) && fields(input,name === 'Glob' ? base : [...base,...counts,...flags,'type','glob','output_mode']));
  for (const k of counts) if (k in input) requireValid(Number.isSafeInteger(input[k]) && input[k] >= 0);
  for (const k of flags) if (k in input) requireValid(typeof input[k] === 'boolean');
  if ('type' in input) requireValid(names(input.type));
  if ('output_mode' in input) requireValid(['files_with_matches','content','count'].includes(input.output_mode));
  if (name === 'Glob' || 'glob' in input) {
    const pattern = name === 'Glob' ? input.pattern : input.glob;
    requireValid(text(pattern) && !/(?:^|[/{,!])(?:\.{1,2}(?:[}/,]|$)|\.env\b|\.git\b|\.ssh\b)|[\\:\r\n]|^\//i.test(pattern));
  }
}

function inspectInteraction(name,input) {
  switch (name) {
    case 'Skill':
      requireValid(fields(input,['skill','args']) && names(input.skill) && (input.args === undefined || typeof input.args === 'string'));
      break;
    case 'Agent':
      requireValid(fields(input,['description','prompt','subagent_type','model','effort','run_in_background','name','mode']) &&
        text(input.prompt) && text(input.description) && ['plan','default',undefined].includes(input.mode) &&
        ['sonnet','opus','haiku','fable',undefined].includes(input.model) &&
        ['low','medium','high','xhigh','max',undefined].includes(input.effort) &&
        [true,false,undefined].includes(input.run_in_background) &&
        [input.subagent_type,input.name].every(k=>k === undefined || names(k)));
      break;
    case 'AskUserQuestion':
      questions(input);
      break;
    case 'EnterPlanMode':
      requireValid(fields(input,[]));
      break;
    case 'ExitPlanMode':
      requireValid(fields(input,['plan','planFilePath','allowedPrompts']) && [input.plan,input.planFilePath].every(v=>v === undefined || text(v)));
      if (input.allowedPrompts !== undefined) requireValid(Array.isArray(input.allowedPrompts) &&
        input.allowedPrompts.every(p=>fields(p,['tool','prompt']) && p.tool === 'Bash' && text(p.prompt)));
      break;
    default:
      requireValid(name.startsWith('mcp__'));
  }
}

export function inspectDevelopment({cwd,data,turn,name,input,actualCwd,agent,server}) {
  const mode = data.controls?.mode ?? 'default';
  requireValid(data.develop === true && data.harness == null && (!data.remoteText || data.remoteV2 === true) && !data.remote && data.machine == null && data.remoteMachine == null &&
    turn?.role === 'user' && developmentTool(name) && object(input) &&
    typeof actualCwd === 'string' && path.normalize(cwd) === path.normalize(actualCwd));
  requireValid(['default','acceptEdits','auto','plan'].includes(mode) && !planBlocked(data,mode,name));
  // Only allow a nested call while the parent is executing an approved Agent.
  if (agent != null) requireValid(names(agent) && name !== 'Agent' &&
    turn.tools?.some(t=>t.name === 'Agent' && t.status === 'running'));
  let provenance;
  if (name.startsWith('mcp__')) {
    requireValid(data.mcpEnabled === true && names(server?.source) && names(server?.name) &&
      name.startsWith('mcp__'+server.name+'__'));
    provenance = {name:server.name, source:server.source};
  } else requireValid(server == null);

  requireValid(Buffer.byteLength(JSON.stringify(input)) <= 24576);
  literal(input);
  let target = cwd, fingerprint, previous;
  if (['Edit','Write','Read'].includes(name)) {
    ({fingerprint,previous} = inspectTool(cwd,name,input,{develop:true}));
    target = path.resolve(cwd,input.file_path);
    if (previous !== undefined) literal(previous);
  } else if (name === 'Bash') {
    fingerprint = inspectShell(cwd,input,actualCwd,{develop:true});
  } else {
    if (name === 'Glob' || name === 'Grep') search(name,input);
    else {
      if (name === 'Skill') requireValid(data.projectSettings === true);
      inspectInteraction(name,input);
    }
    const directory = ['Glob','Grep'].includes(name) && input.path !== undefined ? input.path : '.';
    ({target,fingerprint} = inspectSearchRoot(cwd,name,directory));
  }
  const digest = createHash('sha256').update(JSON.stringify([name,input,target,mode,agent,provenance,fingerprint])).digest('hex');
  return {fingerprint:digest, target, ...(previous !== undefined ? {previous} : {}),
    ...(provenance ? {server:provenance} : {}), ...(agent ? {agent} : {})};
}
