// Loaded only from a fresh private --plugin-dir by the Timeline terminal host.
// Never rely on the workspace, stdin, terminal repainting, or a transcript file.
// This mod is an observer. Permission decisions stay in the native CLI.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const skillName = /^[a-z0-9][a-z0-9_.:-]{0,159}$/i;
const clip = (s, max = 4000) => typeof s === 'string' ? s.slice(0, max) : '';
let dir, session, nativeId, current, ticker;
let seq = 0, cursor = 0, lastWrite = 0;
let open = false, invalid = false, polling = false, writing;
let events = [], size = 0;
const skills = new Set();
const seen = new Set();
const pending = new Map();

// The renderer can disappear at any time. Bound memory and disk use even if
// the host stops collecting batches. A gap must never be taken for success.
function detach() {
  open = false;
  invalid = true;
  events = [];
  ticker?.cancel();
}
function emit(type, fields = {}) {
  if (!open) return;
  if (type === 'text') {
    const prev = events[events.length - 1];
    if (prev?.type === type && prev.turnId === fields.turnId && prev.agentId === fields.agentId &&
        prev.text.length + fields.text.length < 30000) {
      prev.text += fields.text;
      size += fields.text.length * 6;
      if (size > 580000) detach();
      return;
    }
  }
  const event = {type, at:Date.now(), ...fields};
  if (events.length >= 512 || (size += JSON.stringify(event).length) > 580000) return detach();
  events.push(event);
}

async function flush($) {
  // A session swap or exit can race with a poll. Keep its final invalidation
  // ordered after the previous batch, even if the first rename is in flight.
  while (writing) await writing;
  if (!open || !events.length) return;
  const job = writing = publish($);
  await job;
  if (job === writing) writing = undefined;
}
async function publish($) {
  try {
    const n = seq + 1;
    if (!await $.fs.exists(dir + '/boot.lock')) return detach();
    if (n > 32 && await $.fs.exists(dir + '/e' + (n - 32) + '.json')) return detach();
    const batch = JSON.stringify({session,seq:n,events});
    events = [];
    size = 0;
    const base = dir + '/e' + n;
    const file = await $.fs.write(base + '.tmp',batch,{ifVersion:0});
    if (!file.isSet) return detach();
    await $.fs.rename(base + '.tmp', base + '.json');
    seq = n;
    lastWrite = Date.now();
  } catch {
    detach();
  }
}

// Never serialize entire tool results or model thinking. Unbounded Read output,
// binary attachments and large nested objects stay with the native CLI.
function toolInput(source) {
  const input = {};
  for (const key of ['command','description','file_path','path','pattern','query','url','skill','subagent_type']) {
    if (typeof source?.[key] === 'string') input[key] = clip(source[key], key === 'command' ? 2000 : 380);
  }
  return input;
}
// A skill becomes a tagged user row in Claude's own history. Interpret only
// complete wrappers. Keep code samples and ordinary mentions untouched.
function promptText(text) {
  if (!text.startsWith('<command-')) return text;
  const match = /^(?:<command-message>[^<\n]{1,240}<\/command-message>\s*)?<command-name>\/?([a-z0-9_.:-]{1,160})<\/command-name>(?:\s*<command-args>([\s\S]*)<\/command-args>)?\s*$/i.exec(text);
  if (!match) return text;
  return '/' + match[1] + (match[2] ? ' ' + match[2] : '');
}
async function history($) {
  const rows = [];
  let room = 118000;
  try {
    const raw = await $.session.messages({last:160});
    if (!Array.isArray(raw)) return rows;
    for (let i = raw.length - 1; i >= 0; --i) {
      const r = raw[i];
      if (r.name || (r.role !== 'user' && r.role !== 'assistant')) continue;
      // Claude stores tool results under role=user. A media-only user prompt
      // also has empty text, but no tool results. Keep that turn boundary
      // without requesting API-form messages (which include raw media).
      if (r.role === 'user' && r.toolResults?.length) continue;
      const toolUses = (r.toolUses || []).slice(0,8).map(t => ({
        tool:clip(t.tool,180),tool_use_id:clip(t.tool_use_id,200),input:toolInput(t.input),isError:!!t.isError
      }));
      if (r.role === 'assistant' && !r.text && !toolUses.length) continue;
      const text = r.role === 'user' && !r.text?.trim() ? '[Attachment]' : clip(r.text,20000);
      const row = {role:r.role,text:r.role === 'user' ? promptText(text) : text,uuid:r.uuid,toolUses};
      if ((room -= JSON.stringify(row).length) < 0) break;
      rows.unshift(row);
    }
  } catch { /* History may be unavailable in this session. */ }
  return rows;
}

async function metadata($) {
  const commands = [];
  let model;
  try {
    model = clip(await $.session.model(),160);
    const list = await $.command.list();
    skills.clear();
    for (const c of list) {
      if (commands.length >= 120) break;
      if (!['plugin','user'].includes(c.source) || !skillName.test(c.name) || skills.has(c.name)) continue;
      skills.add(c.name);
      commands.push({name:c.name,description:clip(c.description,160)});
    }
  } catch { /* No commands available. */ }
  emit('session.metadata',{model,commands});
}

async function issue($, c) {
  const receipt = {id:c.id,ok:false};
  let record;
  try {
    const active = await $.session.id();
    if (invalid || !open || nativeId !== active) {
      receipt.reason = 'Session changed. Open the terminal.';
      return;
    }
    if (c.type === 'stop' || c.type === 'steer') {
      if (!current || c.turnId !== current) {
        receipt.reason = 'The selected turn has ended.';
        return;
      }
    }
    if (c.type === 'stop') {
      await $.turn.abort({turnId:c.turnId});
      receipt.turnId = c.turnId;
      receipt.ok = true;
      return;
    }
    if (pending.size >= 24 || typeof c.text !== 'string' || c.text.length > 48000 || !c.text.trim() ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(c.text)) {
      receipt.reason = 'Invalid or oversized input, or the queue is full.';
      return;
    }
    const command = c.type === 'command' && /^\/([a-z0-9_.:-]+)(?:\s+([\s\S]*))?$/i.exec(c.text.trimStart());
    if (command ? !skills.has(command[1]) :
        !['send','steer'].includes(c.type) || /^[!/]/.test(c.text.trimStart())) {
      receipt.reason = 'Use the terminal for this command.';
      return;
    }
    record = {text:c.text,command:command?.[1]};
    pending.set(c.id, record);
    const result = command ?
      await $.command.run({command:command[1],args:command[2] || ''}) :
      await $.prompt.submit({text:c.text,asUser:true,wait:c.type !== 'steer'});
    receipt.turnId = record.turnId;
    if (typeof result?.drop === 'string') {
      receipt.reason = clip(result.drop,400);
    } else if (result?.exitCode) {
      receipt.reason = 'Command declined. Check the terminal.';
    } else {
      // wait:false settles when the prompt enters. After a tool result it
      // can join the current turn without a second turn.start. If that turn
      // already ended, only a separate turn.start can claim this request.
      if (c.type === 'steer' && !record.turnId && current === c.turnId)
        record.turnId = receipt.turnId = current;
      receipt.ok = true;
    }
  } catch (error) {
    receipt.reason = clip(error?.message || String(error),400);
    receipt.uncertain = !!record || c.type === 'stop';
  } finally {
    if (record && receipt.ok && !record.turnId) {
      // Skills and a steer consumed after the previous turn can start a turn
      // immediately *after* submit resolves. Match only the next short window.
      record.expires = Date.now() + 2200;
    } else if (record) {
      pending.delete(c.id);
    }
    emit('receipt',receipt);
  }
}

// Claim before dispatch. Even a process exit, interrupt or a failed receipt
// write cannot cause a replay. The terminal remains usable if the bridge fails.
async function poll($) {
  if (polling || !open || invalid) return;
  polling = true;
  try {
    for (const [id,r] of pending) if (r.expires && r.expires <= Date.now()) pending.delete(id);
    if (!events.length && Date.now() - lastWrite >= 1900) emit('heartbeat');
    await flush($);
    if (!open || invalid) return;
    const n = cursor + 1;
    const file = dir + '/c' + n + '.json';
    if (!await $.fs.exists(file)) return;
    const stat = await $.fs.stat(file);
    if (stat.isLink || stat.kind !== 'file' || stat.size > 200000) return detach();
    const claim = dir + '/c' + n + '.claimed';
    await $.fs.rename(file,claim);
    const c = JSON.parse(await $.fs.read(claim));
    await $.fs.remove(claim);
    cursor = n;
    if (c?.session !== session || c.seq !== n || typeof c.id !== 'string' || !/^[a-z0-9-]{12,100}$/.test(c.id)) return detach();
    if (seen.has(c.id) || !Number.isSafeInteger(c.at) || Math.abs(Date.now() - c.at) > 15000) {
      emit('receipt',{id:c.id,ok:false,reason:'Duplicate or expired request.'});
      return;
    }
    if (seen.size >= 512) seen.delete(seen.values().next().value);
    seen.add(c.id);
    // Do not tie the reader to a queued turn. Stop must still reach the CLI.
    void issue($,c);
  } catch {
    detach();
  } finally {
    polling = false;
  }
}

async function begin($, e) {
  if (!e.isInteractive || e.surface !== 'terminal' || open || invalid) return;
  try {
    const root = $.plugin.root;
    if (!/^(?:[a-z]:[\\/]|\/)/i.test(root)) return;
    dir = root + '/bridge';
    const folder = await $.fs.stat(dir);
    if (folder.isLink || folder.kind !== 'dir') return;
    const file = dir + '/binding.json';
    const st = await $.fs.stat(file);
    if (st.isLink || st.kind !== 'file' || st.size > 4096) return;
    const binding = JSON.parse(await $.fs.read(file));
    if (typeof binding.session !== 'string' || !uuid.test(binding.session)) return;
    const lock = await $.fs.write(dir + '/boot.lock','timeline',{ifVersion:0});
    if (!lock.isSet) return;
    session = binding.session;
    nativeId = await $.session.id();
    const rows = await history($);
    open = true;
    emit('session.start',{nativeId,rows});
    await metadata($);
    await flush($);
    if (open) ticker = $.clock.every(160, () => poll($));
  } catch { detach(); }
}

export function register(on) {
  on('session.start',async ($,e,next)=>{
    await begin($, e);
    return next(e);
  });
  on('session.state',($,e,next)=>{
    emit('session.state',{status:e.status,waitingFor:e.waitingFor});
    return next(e);
  });
  on('session.stop',($,e,next)=>{
    emit('session.stop',{isTurnRunning:e.isTurnRunning,via:e.via,source:e.source});
    return next(e);
  });
  on('session.measure',async ($,e,next)=>{
    if (open) {
      try {
        const {context,rateLimits} = await $.session.usage();
        emit('session.usage',{
          context:{window:context.window,tokens:context.tokens,percent:context.percent},
          rateLimits:rateLimits.slice(0,8).map(({kind,percentUsed,resetsAt})=>({kind,percentUsed,resetsAt}))
        });
      } catch { /* A session need not publish capacity or billing data. */ }
    }
    return next(e);
  });
  on('session.load', async ($,e,next)=>{
    const prior = invalid;
    invalid = true;
    const result = await next(e);
    if (result?.skip || !open) {
      invalid = prior;
    } else {
      emit('session.load',{nativeId:result?.id});
      await flush($);
      detach();
    }
    return result;
  });
  on('session.end',async ($,e,next)=>{
    invalid = true;
    emit('session.end');
    await flush($);
    detach();
    return next(e);
  });
  on('prompt.submit',($,e,next)=>{
    const own = e.origin?.kind === 'plugin' && e.origin.name === 'timeline';
    if (open && !own && !e.isMeta) {
      const images = e.attachments?.filter(a=>a.type==='image').length || 0;
      emit('prompt.submit',{text:clip(e.text,48000),command:e.command?.name,origin:e.origin?.kind,images});
    }
    return next(e);
  });
  on('skill.prompt',($,e,next)=>{
    emit('skill.prompt',{name:clip(e.skill,160)});
    return next(e);
  });
  on('turn.start',($,e,next)=>{
    let id;
    const text = promptText(clip(e.text,48000));
    if (!e.agentId) {
      current = e.turnId;
      for (const [key,r] of pending) {
        if (r.turnId || !(r.text === text || (r.command && text.split(' ',1)[0] === '/' + r.command))) continue;
        id = key;
        r.turnId = current;
        if (r.expires) pending.delete(key);
        break;
      }
    }
    emit('turn.start',{turnId:e.turnId,text,agentId:e.agentId,id});
    return next(e);
  });
  on('turn.step',async function* ($,e,next) {
    const {turnId,agentId,index,model,effort} = e;
    emit('turn.step',{turnId,agentId,index,model,effort});
    const stream = next(e);
    let finished = false;
    try {
      for (;;) {
        const item = await stream.next();
        if (item.done) {
          finished = true;
          return item.value;
        }
        const chunk = item.value;
        if (open && chunk.kind === 'text') emit('text',{turnId,agentId,text:clip(chunk.text,120000)});
        yield chunk;
      }
    } finally {
      if (!finished) await stream.return?.();
    }
  });
  on('tool.call', async ($,e,next)=>{
    const info = {tool:clip(e.tool,180),id:e.tool_use_id,agentId:e.agentId,turnId:current};
    emit('tool.call',{...info,input:toolInput(e)});
    let result;
    try {
      result = await next(e);
      return result;
    } finally {
      const ok = !!result && result.deny === undefined && !result.isError;
      const text = clip(result?.deny || result?.text || result?.result,6000);
      emit('tool.result',{...info,ok,text,denied:typeof result?.deny==='string'});
    }
  });
  on('turn.complete',($,e,next)=>{
    if (!e.agentId && e.turnId === current) current = undefined;
    emit('turn.complete',{turnId:e.turnId,agentId:e.agentId,answer:clip(e.answer,120000),reason:e.reason,usage:e.usage});
    return next(e);
  });
}
