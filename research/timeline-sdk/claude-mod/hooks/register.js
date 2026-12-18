// Loaded only from a fresh private --plugin-dir by the Timeline terminal host.
// Never rely on the workspace, stdin, terminal repainting, or a transcript file.
// This mod is an observer. Permission decisions stay in the native CLI.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const skillName = /^[a-z0-9][a-z0-9_.:-]{0,159}$/i;
const clip = (s, max = 4000) => typeof s === 'string' ? s.slice(0, max) : '';
let dir, session, nativeId, current, ticker;
let generation = 0, loading;
const bound = version => open && !invalid && version===generation;
let seq = 0, cursor = 0, lastWrite = 0;
let open = false, invalid = false, polling = false, writing;
let events = [], size = 0;
const skills = new Set();
const panels = new Set(['model','permissions','tasks','effort','mcp','status','skills','usage','config','help']);
let waitingFor, nativePanel = false, refresh = false;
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
  if (!open || (invalid && type!=='session.end' && type!=='session.load')) return;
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
const sensitive = /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)|gh[pousr]_)|(?:password|(?:access|refresh)[_-]?token|api[_-]?key|authorization)["']?\s*[:=]\s*\S/i;

// The tool result may contain the entire original file. Keep only confirmed
// changed lines, never surrounding file contents or an entire tool payload.
function fileChange(call,receipt) {
  if ((call.tool!=='Write' && call.tool!=='Edit') || !call.file_path ||
      call.file_path!==receipt?.filePath || receipt.staged) return;
  let hunks = receipt.structuredPatch;
  if (!Array.isArray(hunks) || !hunks.length) {
    if (call.tool !== 'Write' || receipt.type !== 'create' || !receipt.content ||
        typeof receipt.content !== 'string' || receipt.content.length>500000 || receipt.content !== call.content) return;
    const created = receipt.content.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
    hunks = [{lines:created.map(s=>'+'+s)}];
  }
  const diff = {lines:[],total:0,add:0,del:0,shortened:0};
  let left = 4096;
  for (const hunk of hunks) {
    if (!Array.isArray(hunk?.lines)) return;
    for (const line of hunk.lines) {
      if (typeof line !== 'string') return;
      if (line[0] !== '-' && line[0] !== '+') continue;
      if (sensitive.test(line)) return;
      diff[line[0] === '+' ? 'add' : 'del']++;
      diff.total++;
      if (left <= 0 || diff.lines.length >= 96) continue;
      const kept = line.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').replaceAll('\t','    ').replace(/\r$/,'');
      if (kept.length > 800) diff.shortened++;
      const value = kept.length > 800 ? kept.slice(0,800).replace(/[\uD800-\uDBFF]$/,'')+'…' : kept;
      left -= value.length+1;
      if (left >= 0) diff.lines.push(value);
    }
  }
  return diff.lines.length ? diff : undefined;
}

function toolInput(source) {
  const input = {};
  for (const key of ['command','description','file_path','path','pattern','query','url','skill','subagent_type']) {
    if (typeof source?.[key] === 'string') input[key] = clip(source[key], key === 'command' ? 2000 : 380);
  }
  if (source?.tool==='AskUserQuestion') input.description=clip(source.questions?.[0]?.question,250);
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

function servers(list) {
  if (!Array.isArray(list)) return;
  return list.slice(0,32).map(row=>({name:clip(row.name,160),status:clip(row.state,30)}));
}

async function metadata($) {
  const version=generation;
  const commands = [], available = [];
  let model,permissionMode,mcp;
  try { model = clip(await $.session.model(),160); } catch { /* May be missing on startup. */ }
  try { permissionMode = (await $.state.get({plugin:'engine',key:'mode'})).value; } catch {}
  try { mcp = servers((await $.state.get({plugin:'engine',key:'servers'})).value); } catch {}
  // Built-in skills and terminal commands both say "builtin". Intersect only
  // this source with Claude's skill list. The local summary never calls a model.
  const builtin = new Set();
  try {
    const usage = await $.session.usage({breakdown:'summary'});
    for (const item of usage.context?.breakdown?.skills?.skillFrontmatter ?? []) {
      if (item.source==='built-in') builtin.add(item.name);
    }
  } catch { /* The visible user and plugin commands do not need /context. */ }
  try {
    const list = await $.command.list();
    if (!bound(version)) return;
    skills.clear();
    for (const c of list) {
      if (c.source==='builtin' && panels.has(c.name) && !available.includes(c.name)) available.push(c.name);
    }
    let room = 100000;
    for (const c of list) {
      if (commands.length >= 1024) break;
      if (!skillName.test(c.name) || skills.has(c.name) || panels.has(c.name)) continue;
      if (!['plugin','user','mcp'].includes(c.source) && !(c.source==='builtin' && builtin.has(c.name))) continue;
      const row={name:c.name,description:clip(c.description,list.length>500 ? 48 : 160)};
      if ((room -= JSON.stringify(row).length) < 0) break;
      skills.add(c.name);
      commands.push(row);
    }
  } catch {
    if (!bound(version)) return;
    skills.clear();
  }
  emit('session.metadata',{model,permissionMode,mcp,commands,panels:available});
}

// Observe task IDs issued by Claude, never output strings or terminal text.
// A native notification may redraw many times, including after another run.
const running = new Map();
let nextAgents = 0;
function track(id, kind, run, description) {
  if (typeof id!=='string' || typeof run!=='string' || !skillName.test(id) || !skillName.test(run)) return;
  if (running.get(id)?.run===run) return;
  if (running.size >= 64) running.delete(running.keys().next().value);
  const task={id,kind,run,description:clip(description,160),status:'running'};
  running.set(id,task);
  if (kind==='agent') nextAgents=0;
  emit('task.start',task);
}
function progress(id, run, status) {
  const task=running.get(id);
  if (!task || task.run!==run || task.status===status ||
      !['pending','running','paused','completed','failed','killed','stopped'].includes(status)) return;
  task.status=status;
  emit('task.status',{id,run,status});
  if (!['pending','running','paused'].includes(status)) running.delete(id);
}
function taskResult(e,result) {
  if (!result || typeof result!=='object') return;
  const run=e.tool_use_id;
  if (e.tool==='Bash' || e.tool==='PowerShell')
    track(result.backgroundTaskId,'shell',run,e.description);
  else if (e.tool==='Monitor') track(result.taskId,'monitor',run,e.description);
  else if (e.tool==='McpEvents') track(result.subscription?.taskId,'monitor',run,e.description);
  else if (e.tool==='Workflow') track(result.taskId,'workflow',run,result.workflowName);
  else if (e.tool==='Agent' && (result.isAsync || result.status==='async_launched'))
    track(result.agentId,'agent',run,e.description);
  else if (e.tool==='Skill' && result.background)
    track(result.agentId,'agent',run,result.commandName);
  else if (e.tool==='TaskStop')
    progress(result.task_id,running.get(result.task_id)?.run,'killed');
}
async function agents($) {
  const active=[...running.values()].filter(task=>task.kind==='agent');
  if (!active.length) return;
  try {
    const version=generation;
    const list=await $.agent.list();
    if (!bound(version)) return;
    for (const task of active) {
      const agent=list.find(item=>item.id===task.id);
      if (agent) progress(task.id,task.run,agent.taskStatus);
    }
  } catch { /* The native task picker is still available. */ }
}

async function issue($, c) {
  const version=generation;
  const receipt = {id:c.id,ok:false};
  let record;
  try {
    const active = await $.session.id();
    if (!bound(version) || c.generation!==generation || c.nativeId!==nativeId || nativeId!==active) {
      receipt.reason = 'This action belongs to a different Claude session.';
      return;
    }
    // Open an existing official dialog. A panel request takes no command
    // arguments, cannot answer a prompt and never generates a chat turn.
    if (c.type === 'panel') {
      if (!panels.has(c.panel) || c.text!==undefined || c.args!==undefined ||
          !(await $.command.list()).some(row=>row.source==='builtin' && row.name===c.panel) ||
          c.nativeId!==await $.session.id() || !bound(version) || current || waitingFor || nativePanel) {
        receipt.reason='This Claude Code panel is unavailable right now.';
        return;
      }
      nativePanel=true;
      try {
        const result=await $.command.run({command:c.panel,args:''});
        receipt.ok=!result?.exitCode && typeof result?.drop!=='string';
        if (!receipt.ok) receipt.reason='Claude Code declined the panel request.';
      } finally {
        if (bound(version)) {
          nativePanel=false;
          refresh=true;
        }
      }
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
    if (!bound(version)) return;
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
    if (running.size && Date.now() >= nextAgents) {
      nextAgents=Date.now()+1500;
      await agents($);
    }
    if (refresh && !current && !nativePanel && !waitingFor) {
      refresh=false;
      await metadata($);
    }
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
    const rows = binding.hasHistory === true ? [] : await history($);
    open = true;
    emit('session.start',{nativeId,rows});
    await metadata($);
    await flush($);
    if (open) ticker = $.clock.every(160, () => poll($));
  } catch { detach(); }
}

// A submitted, native composer attachment belongs to the same conversation.
// Transfer only the engine's resized PNG/JPEG. No caller-supplied paths or
// image bytes cross the event stream. Refusal never blocks native input.
let pictureGroup=0;
async function stageNativePictures($, list) {
  const group=++pictureGroup;
  let total=0;
  for (const [i,attachment] of list.entries()) {
    const part=await $.prompt.media({id:attachment.id});
    if (part?.type!=='image' || !['image/png','image/jpeg'].includes(part.mediaType) ||
        part.next!=null || !Number.isSafeInteger(part.size) || part.size<1 ||
        (total+=part.size)>4*1024*1024 || typeof part.base64!=='string') return;
    const ok=await $.fs.write(dir+'/pic-'+group+'-'+i,{base64:part.base64},{ifVersion:0});
    if (!ok.isSet) return;
  }
  return group;
}

export function register(on) {
  on('session.start',async ($,e,next)=>{
    await begin($, e);
    return next(e);
  });
  on('state.set',{plugin:'engine',key:'mode'},($,e,next)=>{
    emit('session.metadata',{permissionMode:e.value});
    return next(e);
  });
  on('state.set',{plugin:'engine',key:'servers'},($,e,next)=>{
    emit('session.metadata',{mcp:servers(e.value)});
    refresh=true;
    return next(e);
  });
  on('state.set',{plugin:'engine',key:'plugins'},($,e,next)=>{
    refresh=true;
    return next(e);
  });
  on('command.run', async ($,e,next)=>{
    try { return await next(e); }
    finally {
      if (panels.has(e.command) || e.command==='reload-skills' || e.command==='reload-plugins') refresh=true;
    }
  });
  on('session.state',($,e,next)=>{
    if (waitingFor==='dialog open' && e.status!=='waiting') refresh=true;
    if (e.status==='waiting') waitingFor=e.waitingFor||'input needed';
    else if (e.status==='idle' || e.status==='busy' || e.status==='working') waitingFor=undefined;
    emit('session.state',{status:e.status,waitingFor:e.waitingFor});
    return next(e);
  });
  on('session.stop',($,e,next)=>{
    emit('session.stop',{isTurnRunning:e.isTurnRunning,via:e.via,source:e.source});
    return next(e);
  });
  on('session.measure',async ($,e,next)=>{
    const version=generation;
    if (open) {
      try {
        const {context,rateLimits} = await $.session.usage();
        if (bound(version)) emit('session.usage',{
          context:{window:context.window,tokens:context.tokens,percent:context.percent},
          rateLimits:rateLimits.slice(0,8).map(({kind,percentUsed,resetsAt})=>({kind,percentUsed,resetsAt}))
        });
      } catch { /* A session need not publish capacity or billing data. */ }
    }
    return next(e);
  });
  // /clear, /resume and /branch raise session.end inside session.load.
  // There is no second session.start. A rewind can retain the UUID. Fence
  // every transition until both the load result and the active session agree.
  on('session.load', async ($,e,next)=>{
    if (!open) return next(e);
    if (loading || invalid) {
      detach();
      return next(e);
    }
    const previousId=nativeId;
    const activeId=async()=>{try {return await $.session.id();} catch {return undefined;}};
    const fresh=e.id===undefined && Array.isArray(e.messages);
    const clear=fresh && !e.messages.length;
    // A branch carries rows without an ID. Supplying both rewinds the
    // current session. A bare ID resumes a saved conversation.
    const named=typeof e.id==='string' && uuid.test(e.id) &&
      (e.messages===undefined || (Array.isArray(e.messages) && e.id===previousId));
    const swap=loading={expect:clear?'clear':fresh || named?'resume':undefined};
    invalid=true;
    let result;
    try {
      result=await next(e);
      if (!open) return result;
      const id=await activeId();
      if (typeof result?.skip==='string' && result.id===undefined && !swap.ended && id===previousId) {
        invalid=false;
        return result;
      }
      const target=fresh ? id!==previousId : named && id===e.id;
      if (loading===swap && result?.id===id && result.skip===undefined &&
          typeof id==='string' && uuid.test(id) && target && (swap.ended || id===previousId)) {
        const rows=clear?[]:await history($);
        if (id!==await activeId() || !open) return result;
        nativeId=id;
        generation++;
        current=waitingFor=undefined;
        nativePanel=refresh=false;
        pending.clear();
        running.clear();
        skills.clear();
        invalid=false;
        const resumed=e.id===id && e.messages===undefined && previousId!==id;
        emit('session.switch',{previousId,nativeId,generation,rows,...(resumed?{resumed:true}:{})});
        await metadata($);
        await flush($);
      }
      return result;
    } finally {
      loading=undefined;
      if (invalid && open) {
        emit('session.load',{nativeId:result?.id});
        await flush($);
        detach();
      }
    }
  });
  on('session.end',async ($,e,next)=>{
    if (loading?.expect && !loading.ended && e.reason===loading.expect && e.sessionId===nativeId) {
      loading.ended=true;
      return next(e);
    }
    invalid = true;
    emit('session.end');
    await flush($);
    detach();
    return next(e);
  });
  on('prompt.submit',($,e,next)=>{
    const own = e.origin?.kind === 'plugin' && e.origin.name === 'timeline';
    if (open && !own && !e.isMeta) {
      const list = e.attachments?.filter(a=>a.type==='image') || [];
      const version=generation;
      const report = group => bound(version) && emit('prompt.submit',{text:clip(e.text,48000),command:e.command?.name,
        origin:e.origin?.kind,images:list.length,group});
      if (e.origin?.kind==='composer' && list.length && list.length<=4 &&
          list.every(a=>typeof a.id==='string'))
        return stageNativePictures($,list).catch(()=>undefined).then(group=>{report(group);return next(e);});
      report();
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
    const version=generation;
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
        if (bound(version) && chunk.kind === 'text') emit('text',{turnId,agentId,text:clip(chunk.text,120000)});
        yield chunk;
      }
    } finally {
      if (!finished) await stream.return?.();
    }
  });
  on('agent.spawn', async ($,e,next)=>{
    const version=generation;
    const result=await next(e);
    if (bound(version) && e.background && result?.agentId)
      track(result.agentId,'agent',e.tool_use_id || result.agentId,e.description);
    return result;
  });
  on('ui.render',{component:'UserMessage'},($,e,next)=>{
    const task=e.props.task;
    if (open && task && e.props.origin?.kind==='task-notification')
      progress(task.id,task.toolUseId,task.status);
    return next(e);
  });
  on('tool.call', async ($,e,next)=>{
    const version=generation;
    const info = {tool:clip(e.tool,180),id:e.tool_use_id,agentId:e.agentId,turnId:current};
    emit('tool.call',{...info,input:toolInput(e)});
    let result;
    try {
      result = await next(e);
      return result;
    } finally {
      const ok = !!result && result.deny === undefined && !result.isError;
      if (bound(version) && ok) taskResult(e,result.result);
      const text = clip(result?.deny || result?.text || result?.result,6000);
      if (bound(version)) {
        const diff=ok && !e.agentId ? fileChange(e,result.result) : undefined;
        emit('tool.result',{...info,ok,text,diff,denied:typeof result?.deny==='string'});
      }
    }
  });
  on('turn.complete',($,e,next)=>{
    if (!e.agentId && e.turnId !== current) return next(e);
    if (!e.agentId) current = undefined;
    emit('turn.complete',{turnId:e.turnId,agentId:e.agentId,answer:clip(e.answer,120000),reason:e.reason,usage:e.usage});
    return next(e);
  });
}
