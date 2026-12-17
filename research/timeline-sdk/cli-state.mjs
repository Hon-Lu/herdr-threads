// A projection of the official Claude Code Mod event stream. Only Claude owns
// the terminal, tool approvals and native session. The PTY is never scraped.
import {randomUUID} from 'node:crypto';
import {validText} from './channel.mjs';
import {pendingTurns} from './pending.mjs';
import {printable} from './terminal.mjs';

const safe = (v, limit = 8192) => typeof v === 'string' ? printable(v.slice(0,limit)) : '';
const name = s => typeof s === 'string' && /^[\w.:-]{1,160}$/.test(s);
const short = v => safe(v,160).replace(/\s+/g,' ').trim();
const bounded = str => str.length <= 120000 ? str : str.slice(0,120000)+'\n\n[Continue in the terminal]';
const plural = n => n===1 ? '[Image]' : '['+n+' images]';
const issue = (text, at, uuid=randomUUID()) =>
  ({uuid,at,text,role:'user',status:'running',answer:''});
const waits = {
  'permission prompt':'Review permissions in Claude Code.',
  'input needed':'Answer Claude in the terminal.',
  'dialog open':'Finish the open dialog in Claude Code.',
};
const cliOnly = /^(?:clear|exit|quit|resume|branch|fork|login|logout|permissions|model|effort|mcp|plugin|rewind|config|settings|help|export|remote-control)$/i;

function restore(data, rows, now) {
  if (!Array.isArray(rows)) return;
  for (const row of rows.slice(-400)) {
    const text = safe(row?.text,32000);
    const last=data.turns.at(-1);
    if (row.role==='user') {
      if (!text.trim()) continue;
      if (text==='[Request interrupted by user for tool use]' && last?.tools?.length) {
        last.status='interrupted';
        Object.assign(last.tools.at(-1),{status:'interrupted',output:''});
        continue;
      }
      const r=issue(text,Number.isSafeInteger(row.at) && row.at>0 ? row.at : now);
      data.turns.push({...r,restored:true,status:'done'});
    } else if (row.role==='assistant' && last) {
      if (text) last.answer=bounded((last.answer ? last.answer+'\n\n' : '')+text);
      for (const op of Array.isArray(row.toolUses)?row.toolUses:[]) {
        const id=short(op?.tool_use_id);
        if (!name(op?.tool) || !id || last.tools?.length>=32 || last.tools?.some(t=>t.id===id)) continue;
        (last.tools??=[]).push({id,name:op.tool,offset:last.answer.length,at:last.at,
          input:toolInput(op.input),output:'',status:op.isError?'error':'ok'});
      }
    }
  }
}

function toolInput(obj) {
  if (!obj || typeof obj!=='object' || Array.isArray(obj)) return {};
  const fields = {};
  for (const key of ['file_path','path','command','description','query','pattern','url','skill','prompt','content','old_string','new_string']) {
    if (typeof obj[key]==='string') fields[key]=safe(obj[key],key==='description' ? 250 : 1400);
  }
  return fields;
}

export function cliState(data, transmit, clock = Date.now) {
  Object.assign(data,{harness:'cli',develop:true,files:false,shell:false,pictures:false,
    state:'idle',locked:true,nativeWait:'Finish starting Claude Code in the terminal.',
    controls:{model:'haiku',effort:'low',mode:'default',modes:[],models:[],commands:[],mcp:[],tasks:[],usage:{},limits:[],steer:true}});
  const pending=pendingTurns(data);
  const outstanding=new Map();
  let started=false, lost=false, active, turnId, submission, nativePrompt, waiting=false, stopped=false;
  let submissionId, deferredStop, terminalStop, skill, commandAt;
  function update() {
    data.state=lost?'error':active?'working':data.turns.length?'done':'idle';
  }
  function finish(status,at) {
    if (!active) return;
    active.status=status;
    active.ended=at;
    for (const tool of active.tools ?? []) if (tool.status==='running') {
      tool.status=status==='interrupted'?'interrupted':'unknown';
      tool.ended=at;
    }
    if (status!=='done') pending.pause();
    if (!lost) delete data.steering;
    active=turnId=undefined;
    update();
  }
  function hold(reason) {
    if (lost) return;
    lost=data.locked=true;
    pending.pause();
    finish('unknown',clock());
    if (submission && !data.turns.includes(submission)) data.turns.push({...submission,status:'unknown'});
    if (data.steering) {
      data.turns.push({...data.steering,status:'unknown'});
      delete data.steering;
    }
    data.nativeWait=data.notice=reason;
    update();
  }
  function post(type, row, id) {
    const at=clock();
    const req={type,id,at};
    if (type!=='stop') req.text=row.text;
    if (type==='stop'||type==='steer') req.turnId=turnId;
    transmit(req);
    outstanding.set(id,{type,row,at,parent:active,turnId});
  }
  function supports(text) {
    if (!validText(text) || text.trimStart().startsWith('!')) return false;
    const command = /^\/(\S*)/.exec(text.trimStart());
    return !command || data.controls.commands.some(x=>x.name===command[1]);
  }
  function stage(row,id) {
    post(row.text.trimStart().startsWith('/') ? 'command' : 'send',row,id);
    row.stagedAt=clock();
    active=submission=row;
    submissionId=id;
    delete data.notice;
    data.turns.push(row);
    update();
  }
  function pump() {
    const next=pending.next();
    if (!next || active || submission || !started || lost || stopped || waiting || outstanding.size) return;
    if (!supports(next.text)) {
      pending.pause();
      data.notice='This command needs the terminal. Remove the queued message first.';
      return;
    }
    const row=issue(next.text,next.at,next.uuid);
    stage(row,row.uuid);
    data.queue.shift();
  }
  function request(r) {
    if (!r || !started || Object.hasOwn(r,'formats')) return;
    const receipt = data.receipt;
    if (r.type==='remove') return pending.remove(r);
    if (lost || data.locked) return;
    if (r.type==='resume' && !active && !stopped && !waiting && pending.resume(r)) return pump();
    if (r.type==='queue' && supports(r.text)) return pending.enqueue(r,active);
    if (r.type==='send' && !active && !submission && !waiting && !stopped &&
        !outstanding.size && !data.queue.length && supports(r.text)) {
      const row=issue(r.text,clock());
      stage(row,r.id);
      Object.assign(receipt,{accepted:true,uuid:row.uuid});
      return;
    }
    if (!active || active.uuid!==r.uuid || active.stop) return;
    if (r.type==='stop' && !waiting) {
      if (turnId) post('stop',active,r.id);
      else if (submission===active) deferredStop={id:r.id,row:active};
      else return;
      active.stop=true;
      pending.pause();
      receipt.accepted=true;
    }
    if (r.type==='steer' && turnId && (active.followups?.length??0)<8 && !waiting && !data.steering && validText(r.text) &&
        !/^[!/]/.test(r.text.trimStart()) && !data.queuePaused) {
      const row=issue(r.text,clock());
      post('steer',row,r.id);
      data.steering=row;
      Object.assign(receipt,{accepted:true,uuid:row.uuid});
    }
  }
  function receive(e,at) {
    const out=outstanding.get(e.id);
    if (!out) return;
    outstanding.delete(e.id);
    const {row,type}=out;
    if (type==='stop') {
      if (!e.ok && active===row) {
        delete row.stop;
        data.notice='Stop not confirmed. Check Claude Code in the terminal.';
      }
      return;
    }
    if (e.uncertain) return hold('Delivery is uncertain. Review Claude Code before sending again.');
    if (type==='steer') {
      delete data.steering;
      if (e.ok) {
        // An in-turn message belongs to that turn, even if it completed
        // before the receipt. Never fabricate a second assistant response.
        const target=out.parent;
        if (e.turnId && e.turnId===out.turnId && data.turns.includes(target)) {
          target.followups??=[];
          if (target.followups.length<8) target.followups.push({text:row.text,offset:target.answer.length,at:row.at});
        }
        return;
      }
    }
    if (e.ok) {
      if (type==='command' && row===submission && !e.turnId) commandAt=clock();
      return;
    }
    if (active===row && turnId) return hold('Delivery is uncertain. Review Claude Code before sending again.');
    if (submission===row) {
      submission=submissionId=deferredStop=commandAt=undefined;
      delete row.stop;
      delete row.stagedAt;
    }
    if (active===row) finish('rejected',at);
    else if (!data.turns.includes(row)) data.turns.splice(data.turns.length-(active?1:0),0,row);
    row.status='rejected';
    row.reason=short(e.reason)||'Claude Code declined the message.';
    data.notice=row.reason;
    if (/session was stopped|nobody has sent input/i.test(row.reason)) {
      stopped=true;
      data.nativeWait='Check the draft and send the next message in Claude Code.';
    }
    pending.pause();
    update();
  }
  function begin(e,at) {
    if (!e.turnId || e.turnId===turnId) return;
    if (turnId) return hold('The conversation changed. Check the terminal.');
    const text = safe(e.text,32000);
    // An input typed in the terminal can arrive between staging and receipt.
    // Leave the staged prompt pending until Claude names its turn.
    const own=submission && e.id===submissionId;
    if (submission && !own && (e.id || nativePrompt || text!==submission.text)) {
      if (data.turns.at(-1)===submission) data.turns.pop();
      active=undefined;
    } else if (submission) {
      active=submission;
      if (data.turns.at(-1)!==active) data.turns.push(active);
      submission=submissionId=commandAt=undefined;
      delete active.stagedAt;
    }
    if (!active) {
      const matched=nativePrompt && (nativePrompt.text===text || (!text && nativePrompt.images) ||
        (nativePrompt.command && text.split(' ',1)[0]==='/'+nativePrompt.command)) ? nativePrompt : null;
      const prompt=matched?.images ? (text+'\n'+plural(matched.images)).trim() : text;
      active=issue(prompt||'Claude Code continued',at);
      if (!prompt || (matched?.origin && !['composer','bridge','sdk'].includes(matched.origin))) active.role='note';
      data.turns.push(active);
    }
    delete data.nativeWait;
    delete data.notice;
    stopped=waiting=false;
    nativePrompt=undefined;
    turnId=e.turnId;
    terminalStop=false;
    if (skill && active.text.split(/\s/,1)[0]==='/'+skill) active.skill=skill;
    skill=undefined;
    if (deferredStop?.row===active) {
      if (own) post('stop',active,deferredStop.id);
      else {
        delete active.stop;
        data.notice='Stop could not be matched to this turn. Check Claude Code.';
      }
      deferredStop=undefined;
    }
    update();
  }
  function tool(e,at) {
    if (!active || !name(e.tool) || !e.id || !turnId || (e.turnId && e.turnId!==turnId)) return;
    const ops=active.tools??=[];
    const id=short(e.id);
    const previous=ops.find(op=>op.id===id);
    if (e.type==='tool.call') {
      if (previous || ops.length>=32) return;
      ops.push({id,name:e.tool,offset:active.answer.length,at,input:toolInput(e.input),output:'',status:'running'});
    } else if (previous) {
      const rejected=!e.ok && e.text?.startsWith("The user doesn't want to proceed with this tool use.");
      previous.status=e.ok?'ok':e.denied||rejected?'denied':'error';
      previous.output=rejected?'Declined in Claude Code':safe(e.text,2400);
      previous.ended=at;
    }
  }
  function event(e) {
    if (lost || !e || typeof e.type!=='string') return;
    const at=Number.isSafeInteger(e.at) && e.at>0 ? e.at : clock();
    if (e.type==='session.start') {
      if (started || !e.nativeId || data.nativeId!==e.nativeId)
        return hold('The Claude session changed. Continue in the terminal.');
      started=true;
      data.locked=false;
      delete data.nativeWait;
      restore(data,e.rows,at);
      update();
      return;
    }
    if (e.type==='session.load'||e.type==='session.end') return hold('Claude changed sessions. Continue in the terminal.');
    if (!started || e.agentId || e.type==='heartbeat') return;
    switch(e.type) {
      case 'session.metadata': {
        const c=data.controls;
        if (name(e.model)) c.model=e.model;
        if (name(e.effort)) c.effort=e.effort;
        if (name(e.permissionMode)) c.mode=e.permissionMode;
        if (Array.isArray(e.commands)) c.commands=e.commands.filter(r=>name(r?.name) && !cliOnly.test(r.name))
          .slice(0,160).map(r=>({name:r.name,description:short(r.description),skill:true,argumentHint:''}));
        break;
      }
      case 'session.stop':
        if (e.isTurnRunning && e.via==='terminal') terminalStop=true;
        break;
      case 'session.usage': {
        const c=data.controls;
        if (Number.isSafeInteger(e.context?.window) && e.context.window>0 &&
            Number.isSafeInteger(e.context.tokens) && e.context.tokens>=0) {
          Object.assign(c.usage,{context:e.context.tokens,window:e.context.window});
        }
        if (Array.isArray(e.rateLimits)) c.limits=e.rateLimits
          .filter(r=>name(r?.kind) && Number.isFinite(r.percentUsed) && r.percentUsed>=0)
          .slice(0,8).map(r=>({type:r.kind,utilization:r.percentUsed/100,
            resetsAt:Number.isFinite(Date.parse(r.resetsAt)) ? Date.parse(r.resetsAt)/1000 : undefined}));
        break;
      }
      case 'session.state':
        waiting=e.status==='waiting';
        // Background agents also report busy. Only an actual main turn or prompt blocks delivery.
        if (waiting) data.nativeWait=waits[e.waitingFor]||'Check the terminal for the next step.';
        else if (!stopped) delete data.nativeWait;
        break;
      case 'skill.prompt':
        if (name(e.name)) {
          if (active && active.text.split(/\s/,1)[0]==='/'+e.name) active.skill=e.name;
          else skill=e.name;
        }
        break;
      case 'prompt.submit':
        if (e.origin!=='plugin') nativePrompt={text:safe(e.text,32000),origin:e.origin,
          command:name(e.command)?e.command:undefined,images:Number.isSafeInteger(e.images)?e.images:0};
        break;
      case 'turn.start': begin(e,at); break;
      case 'turn.step':
        if (name(e.model)) data.controls.model=e.model;
        if (name(e.effort)) data.controls.effort=e.effort;
        break;
      case 'text':
        if (active && turnId===e.turnId) active.answer=bounded(active.answer+safe(e.text,120000));
        break;
      case 'tool.call': case 'tool.result': tool(e,at); break;
      case 'receipt': receive(e,at); break;
      case 'turn.complete': {
        if (!active || !turnId || turnId!==e.turnId) break;
        const answer=safe(e.answer,120000);
        if (answer && !active.answer.endsWith(answer)) {
          if (!active.tools?.length || answer.startsWith(active.answer)) active.answer=answer;
          else active.answer=bounded(active.answer+'\n\n'+answer);
        }
        if (e.usage) {
          const count=k=>Number.isSafeInteger(e.usage[k]) && e.usage[k]>=0 ? e.usage[k] : 0;
          Object.assign(data.controls.usage,{input:count('input_tokens'),output:count('output_tokens'),
            cacheRead:count('cache_read_input_tokens'),cacheWrite:count('cache_creation_input_tokens')});
        }
        const status=e.reason==='aborted'?'interrupted':['error','refusal'].includes(e.reason)?'error':'done';
        if (status==='interrupted' && !active.stop && (terminalStop || !active.tools?.length)) {
          stopped=true;
          data.nativeWait='Check the draft and send the next message in Claude Code.';
        }
        finish(status,at);
        break;
      }
    }
  }
  function check() {
    if (lost) return;
    // A successful local plugin command can open a panel without starting
    // a model turn. Keep its acknowledgment separate from Claude's replies.
    if (submission && commandAt!==undefined && !turnId && clock()-commandAt>=4000 && !waiting) {
      const row=submission;
      if (!data.turns.includes(row)) data.turns.push(row);
      row.role='note';
      row.text+=' · See Claude Code for the result';
      row.status='done';
      delete row.stop;
      delete row.stagedAt;
      active=submission=submissionId=commandAt=deferredStop=undefined;
      pending.pause();
      update();
    }
    for (const command of outstanding.values()) {
      // An interactive review, a command panel or a steer waiting on a tool
      // can legitimately take minutes. Continue to require the Mod heartbeat.
      if (waiting || (turnId && command.type!=='stop')) command.at=clock();
      else if (clock()-command.at>30000)
        return hold('No response from Claude Code. Check the original terminal before sending again.');
    }
    if (submission && (waiting || turnId)) submission.stagedAt=clock();
    if (submission && !waiting && commandAt===undefined && clock()-submission.stagedAt>30000)
      return hold('Claude has not started this turn. Check the terminal before sending again.');
    pump();
  }
  return {event,request,check,hold,get ready(){return started && !lost;},get lost(){return lost;}};
}
