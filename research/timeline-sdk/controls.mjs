// Only the worker owns SDK control calls. Never forward a model's settings or
// a terminal peer's text to a Query control method.
import { printable } from './terminal.mjs';

const clean = (s,n=128) => typeof s === 'string' ? printable(s).replace(/\s+/g,' ').slice(0,n) : '';
const id = s => typeof s === 'string' && /^[\w.:-]{1,160}$/.test(s);
const items = x => Array.isArray(x) ? x : [];
const efforts = ['low','medium','high','xhigh','max'];
const reserved = /^(?:clear|resume|exit|login|logout|config|model|effort|permissions|memory|mcp|add-dir|remote-control|export|rename|fork|rewind|settings|usage|context|cost|status|plan|vim|help|plugin|hooks|agents|tasks|terminal-setup)$/i;

function commands(list) {
  return items(list).filter(c=>id(c?.name) && !reserved.test(c.name))
    .slice(0,160).map(c=>({name:c.name,description:clean(c.description,135),argumentHint:clean(c.argumentHint,64)}));
}

export function localControls(data) {
  const terminalOnly = new Set();
  const c = data.controls = {
    model:'haiku',effort:'low',mode:'default',modes:data.develop ? ['default','plan','acceptEdits'] : ['default'],
    models:[],commands:[],mcp:[],tasks:[],usage:{},limits:[],steer:true,
  };
  let cost = 0;
  function init(response) {
    c.models = items(response.models).filter(m=>id(m.value) && m.value!=='default').slice(0,24).map(m=>({
      value:m.value,displayName:clean(m.displayName,62),description:clean(m.description,130),
      supportedEffortLevels:items(m.supportedEffortLevels).filter(e=>efforts.includes(e)),
    }));
    if (data.projectSettings) c.commands = commands(response.commands);
  }
  function servers(list) {
    if (data.mcpEnabled) c.mcp = items(list).slice(0,32).map(m=>({name:clean(m.name),status:clean(m.status,32)}));
  }
  function usage(m) {
    const u=m.usage ?? {};
    const count=k=>Number.isSafeInteger(u[k]) && u[k]>=0 ? u[k] : 0;
    const input=count('input_tokens'), output=count('output_tokens');
    const cacheRead=count('cache_read_input_tokens'), cacheWrite=count('cache_creation_input_tokens');
    const windows=Object.values(m.modelUsage ?? {}).map(v=>v?.contextWindow).filter(n=>Number.isSafeInteger(n) && n>0);
    // total_cost_usd is cumulative in a long-lived query. A per-turn cost
    // cannot be inferred if a resumed provider resets its meter.
    const total=m.total_cost_usd;
    const lastCost=Number.isFinite(total) && total>=cost ? total-cost : undefined;
    if (Number.isFinite(total)) cost=total;
    c.usage={input,output,cacheRead,cacheWrite,cost:lastCost,
      context:input+cacheRead+cacheWrite+output,window:windows.length===1 ? windows[0] : undefined,estimated:true};
  }
  function event(m) {
    if (m.type==='rate_limit_event') {
      const h=m.rate_limit_info;
      if (!id(h?.rateLimitType)) return false;
      c.limits=[...c.limits.filter(l=>l.type!==h.rateLimitType),{type:h.rateLimitType,status:clean(h.status,20),
        utilization:Number.isFinite(h.utilization)?h.utilization:undefined,
        resetsAt:Number.isFinite(h.resetsAt)?h.resetsAt:undefined}].slice(-8);
      return true;
    }
    if (m.type!=='system') return false;
    if (m.subtype==='init' || m.subtype==='status') {
      if (c.modes.includes(m.permissionMode)) c.mode=m.permissionMode;
      if (m.subtype==='init') {
        servers(m.mcp_servers);
        for (const name of items(m.terminal_slash_commands)) terminalOnly.add(name);
        c.commands=c.commands.filter(x=>!terminalOnly.has(x.name));
      }
      return true;
    }
    if (m.subtype==='commands_changed' && data.projectSettings) {
      c.commands=commands(m.commands).filter(x=>!terminalOnly.has(x.name));
      return true;
    }
    if (m.subtype==='background_tasks_changed') {
      const live=items(m.tasks).filter(t=>id(t.task_id));
      c.tasks=c.tasks.filter(t=>!t.background || !['running','pending','paused'].includes(t.status) || live.some(v=>v.task_id===t.id));
      for (const t of live.slice(0,32)) task({...t,is_backgrounded:true},'running');
      return true;
    }
    const kind = {task_started:'running',task_progress:'running',task_notification:m.status,task_updated:m.patch?.status};
    if (!Object.hasOwn(kind,m.subtype) || !id(m.task_id)) return false;
    task(m,kind[m.subtype]);
    return true;
  }
  function task(m,status) {
    const old=c.tasks.find(t=>t.id===m.task_id);
    if (old?.run && m.run_id && m.run_id<old.run) return;
    const t={ id:m.task_id,run:clean(m.run_id) || old?.run,
      description:clean(m.description || m.patch?.description,180) || old?.description || m.task_id,
      summary:clean(m.summary || m.patch?.error,250) || old?.summary,
      status:clean(status,24) || old?.status || 'running',
      background:m.is_backgrounded ?? m.patch?.is_backgrounded ?? old?.background ?? false };
    c.tasks=[...c.tasks.filter(q=>q.id!==t.id),t].slice(-32);
  }
  async function apply(query,change) {
    if (!change || typeof change!=='object' || Object.keys(change).length!==1 || data.harness != null ||
        (data.remoteText && data.remoteV2 !== true) || data.locked) return false;
    const [[key,value]]=Object.entries(change);
    if (!id(value)) return false;
    if (key==='stopTask') {
      if (!c.tasks.some(t=>t.id===value && ['running','pending','paused'].includes(t.status))) return false;
      await query.stopTask(value);
      return true;
    }
    if (!['idle','done'].includes(data.state) || data.queue?.length) return false;
    if (key==='model' && c.models.some(m=>m.value===value)) {
      const allowed=c.models.find(m=>m.value===value).supportedEffortLevels;
      if (allowed.length && !allowed.includes(c.effort)) return false;
      await query.setModel(value);
      c.usage={};
    } else if (key==='mode' && c.modes.includes(value)) await query.setPermissionMode(value);
    else if (key==='effort' && c.models.find(m=>m.value===c.model)?.supportedEffortLevels.includes(value))
      await query.applyFlagSettings({effortLevel:value});
    else return false;
    c[key]=value;
    return true;
  }
  // A slash is actionable only when the SDK advertised it for a trusted
  // project. A quote, a peer report and an @path must remain literal data.
  function native(text,role) {
    if (!data.projectSettings || role!=='user' || /^\s*!/.test(text) || /(?:^|\s)@\S/.test(text)) return false;
    if (!text.trimStart().startsWith('/')) return true;
    const token=/^\/([a-zA-Z0-9_.:-]+)(?:\s|$)/.exec(text);
    return Boolean(token && c.commands.some(cmd=>cmd.name===token[1]));
  }
  return {init,servers,usage,event,apply,native};
}
