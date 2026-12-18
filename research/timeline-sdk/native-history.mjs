// Read-only projection of the chronological SessionMessage[] returned by the
// SDK. Claude owns the history. No tool arguments, grants or image paths are
// recovered here. The live worker publishes and pages these rows as usual.
import {developmentTool} from '../../threads/mods/timeline-terminal-chat/providers/sdk-tools.js';
import {printable} from './terminal.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const command = /^\/([\p{L}\p{N}_.:+-]{1,128})(?=\s|$)/u;
const clipped = '\n… [history preview truncated]';

// Bound UTF-16 units as well as the number of tools. A single turn must fit
// in an archive page even if every character takes three bytes in UTF-8.
function append(previous, value, limit, gap = '\n') {
  if (previous.length >= limit || typeof value !== 'string' || !value) return previous;
  const part = printable(value.slice(0,limit + 1)).toWellFormed();
  const full = previous ? previous + gap + part : part;
  if (full.length <= limit && value.length <= limit) return full;
  return full.slice(0,limit - clipped.length).toWellFormed() + clipped;
}

function timestamp(message) {
  const value = message.timestamp;
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15 ? ms : 0;
}

function blocks(message) {
  const content = message.message?.content;
  if (typeof content === 'string') return [{type:'text',text:content}];
  return Array.isArray(content) ? content : [];
}

function visible(block) {
  if (block?.type === 'text' && typeof block.text === 'string') return block.text;
  if (block?.type === 'image') return '[Image]';
  if (block?.type === 'document') return '[Document]';
  return '';
}

// SDK versions differ in how much of the CLI envelope survives. Identify
// whole control messages only. A person can quote a tag in ordinary prose.
function prompt(raw) {
  const text = raw.trim();
  if (!text || /^<(?:system-reminder|local-command-caveat|artifact-content-authored-by-others|user-prompt-submit-hook)\b/.test(text) ||
      (text.startsWith('[Image: source: ') && text.split('\n').every(s => /^\[Image: source: .+\]$/.test(s.trim())))) return null;
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text))
    return {interrupted:true,tool:text==='[Request interrupted by user for tool use]'};
  if (/^Base directory for this skill:/.test(text)) return {skillBody:true};
  if (text.startsWith('This session is being continued from a previous conversation that ran out of context.'))
    return {role:'note',text:'Conversation compacted'};
  const hc = /^<hc(?: from="[^"]*"[^>]*)?>([\s\S]*?)<\/hc>$/.exec(text);
  if (hc) return {role:'peer',text:hc[1].trim()};
  if (/^<agent-message\b/.test(text) && (text.endsWith('</agent-message>') || text.endsWith(clipped)))
    return {role:'note',text:'Sub-agent report'};
  if (/^<task-notification>/.test(text) && (text.endsWith('</task-notification>') || text.endsWith(clipped)))
    return {role:'note',text:'Background task update'};
  if (/^<(?:local-command-std(?:out|err)|bash-(?:input|stdout|stderr))>/.test(text))
    return {role:'note',text:'Terminal command'};
  if (/^<command-(?:name|message)>/.test(text)) {
    const name = /<command-name>\/?([\p{L}\p{N}_.:+-]{1,128})<\/command-name>/u.exec(text)?.[1];
    if (!name) return null;
    if (['model','resume','compact','clear','context','login','logout','cost'].includes(name))
      return {role:'note',text:'Terminal · /'+name};
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
    // The SDK can hide the skill body in interactive histories. Preserve
    // the badge only for the paired skill envelope Claude itself emitted.
    const skill = /^<command-message>([^<\n]+)<\/command-message>\s*<command-name>/.exec(text)?.[1];
    return {role:'user',text:'/'+name+(args ? ' '+args : ''),skill:skill===name ? name : undefined};
  }
  return {role:'user',text:raw};
}

export function projectHistory(messages, sessionId) {
  if (!Array.isArray(messages) || typeof sessionId !== 'string' || !uuid.test(sessionId))
    throw Error('Invalid native session');
  const turns = [], seen = new Set(), operations = new Map();
  let current;
  function begin(m, role, text) {
    current = {uuid:m.uuid,role,text,answer:'',at:timestamp(m),restored:true,status:'done'};
    turns.push(current);
  }
  function record(block, at) {
    const name = block.name === 'Task' ? 'Agent' : block.name;
    if (!developmentTool(name) || current.tools?.length >= 32 || typeof block.id !== 'string' ||
        !block.id || block.id.length > 256 || operations.has(block.id)) return;
    const tools = current.tools ??= [];
    // The native ID is only needed while matching results. A local row key
    // cannot be mistaken for a live approval or carry a private path.
    const op = {id:'history-'+tools.length,name,at,status:'unknown',offset:current.answer.length,
      input:{description:'From Claude history'},output:'History preview omits tool arguments and output.'};
    tools.push(op);
    const skill = name === 'Skill' && typeof block.input?.skill === 'string'
      ? block.input.skill.replace(/^\//,'') : null;
    operations.set(block.id,{op,turn:current,skill});
  }
  function result(block, at) {
    const entry = operations.get(block.tool_use_id);
    if (!entry || entry.op.status !== 'unknown') return;
    const {op,turn,skill} = entry;
    op.status = block.is_error ? 'error' : 'ok';
    op.ended = at;
    if (op.status === 'ok' && skill && skill === command.exec(turn.text)?.[1]) turn.skill = skill;
  }
  for (const m of messages) {
    if (!['user','assistant','system'].includes(m?.type)) continue;
    if (m.session_id !== sessionId) throw Error('Native session identity changed');
    if (typeof m.uuid !== 'string' || !uuid.test(m.uuid) || seen.has(m.uuid) ||
        m.parent_tool_use_id || m.parent_agent_id || m.isSidechain) continue;
    seen.add(m.uuid);
    const at = timestamp(m);
    if (m.type === 'system') {
      // Some releases provide only an ID and timestamp for system records.
      if (m.subtype === 'compact_boundary' || m.message?.subtype === 'compact_boundary')
        begin(m,'note','Conversation compacted');
      continue;
    }
    if (m.type === 'user') {
      let raw = '', images = 0;
      for (const b of blocks(m)) {
        if (b?.type === 'image') images++;
        if (b?.type === 'tool_result') result(b,at);
        else raw = append(raw,visible(b),24000);
      }
      if (images) raw = raw.replace(/\[Image #\d+\]\s*/g, token => images-- > 0 ? '' : token);
      const line = prompt(raw);
      if (!line) continue;
      if (line.interrupted) {
        if (current) {
          current.status = 'interrupted';
          // A declined tool returns an error block just before Claude's
          // tool-specific interruption. No command output or locale text is needed.
          const last = current.tools?.at(-1);
          if (line.tool && last?.status === 'error' && last.offset === current.answer.length) last.status = 'denied';
          for (const op of current.tools ?? []) if (op.status === 'unknown') op.status = 'interrupted';
          current = null;
        }
      } else if (line.skillBody) {
        const name = current?.role === 'user' && command.exec(current.text)?.[1];
        if (name) current.skill = name;
      } else if (m.isCompactSummary) {
        begin(m,'note','Conversation compacted');
      } else if (!m.isMeta && !m.isVisibleInTranscriptOnly) {
        begin(m,line.role,line.text);
        if (line.skill) current.skill = line.skill;
      }
      continue;
    }
    for (const b of blocks(m)) {
      const value = visible(b);
      if (!value && b?.type !== 'tool_use') continue;
      if (!current) begin(m,'note','Earlier Claude response');
      current.finalId = m.uuid;
      if (at) current.ended = at;
      if (b.type === 'tool_use') record(b,at);
      else current.answer = append(current.answer,value,96000,'\n\n');
    }
  }
  if (current?.role === 'user' && (!current.finalId || current.tools?.some(op=>op.status === 'unknown' && op.offset === current.answer.length)))
    current.status = 'unknown';
  return turns;
}
