import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sdkToolStep, developmentTool } from '../../threads/mods/timeline-terminal-chat/providers/sdk-tools.js';
import { ledger } from '../../threads/mods/timeline-terminal-chat/ledger.js';
import { toolState, toolTime } from '../../threads/mods/timeline-terminal-chat/text.js';

const input = { file_path: 'folder/src/readme.ts', offset: 2, limit: 4 };
const tool = { id: 'call1', name: 'Read', input, at: 1000, ended: 2500, status: 'ok', output: 'one\r\ntwo' };

test('pending file request has no competing timeline row, settled result stays in the fold', () => {
  assert.equal(sdkToolStep({ ...tool, status: 'pending' }, 'turn'), null);
  const step = sdkToolStep(tool, 'turn');
  assert.equal(step.tool.target, 'src/readme.ts · lines 2–5');
  assert.deepEqual(step.tool.output, { lines: ['one', 'two'], total: 2 });
  assert.equal(toolTime(step.tool), '1.5s');
  const rows = [{ kind: 'user', key: 'turn' }, { kind: 'turn', key: 'op', items: [step] }];
  assert.equal(ledger(rows)[1].turnKey, 'turn');
  assert.equal(ledger(rows, { folded: new Set(['turn']) }).length, 1);
  assert.equal(ledger(rows, { quiet: true }).length, 1);
  assert.notEqual(sdkToolStep(tool, 'another').tool.id, step.tool.id);
});

test('completed, failed, declined and stopped results follow the existing tool renderer', () => {
  for (const [status, expect] of Object.entries({ running: 'run', ok: 'ok', error: 'fail', interrupted: 'stop', unknown: 'unknown', denied: 'declined' })) {
    const step = sdkToolStep({ ...tool, status }, 'turn');
    assert.equal(toolState(step.tool, status === 'running').state, expect);
  }
});

// Exercise the actual card callbacks with a small GPUI host double.
const source = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/sdk-tools.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace('export function sdkApproval', 'function sdkApproval');
function card(name, values, width = 226, flags = {}, meta = {}) {
  const buttons = new Map(), decisions = [];
  const box = () => {
    let key;
    const nodes = [];
    const fluent = new Proxy({
      nodes,
      id: id => { key = id; return fluent; },
      child: value => { nodes.push(value); return fluent; },
      when: (yes, fn) => yes ? fn(fluent) : fluent,
      on_click: fn => { buttons.set(key, fn); return fluent; },
    }, { get: (target, k) => target[k] ?? (() => fluent) });
    return fluent;
  };
  const draw = new Function('v_flex','h_flex','div','icon','MONO','lh','TS','LOOK','C','developmentTool', source + '\nreturn sdkApproval;')
    (box, box, box, box, () => 'mono', x => x, { body: () => 14, ui: () => 13, meta: () => 12, tiny: () => 11 }, { radius: {} }, {}, developmentTool);
  const approval = { id: 'one', name, path: 'C:/test/' + input.file_path, expires: Date.now() + 60000,
    input: ['Edit','Write','Read'].includes(name) ? { file_path: input.file_path, ...values } : values, ...meta };
  const view = { p:{name:"Claude"}, machine:flags.remoteMachine, sdkData: { approval, ...flags }, sourceReady: () => true, sdkDecide: (a, answer, cx, extra) => decisions.push(extra ? [a,answer,extra] : [a,answer]),
    stopTurn: () => decisions.push('stop') };
  // Read the rendered order even when footer or header nodes are built in advance.
  const text = node => typeof node === 'string' ? [node] : node.nodes.flatMap(text);
  const render = () => { buttons.clear(); return text(draw(view, {}, width)); };
  const children = render();
  return { approval, view, decisions, children, render, click: key => buttons.get('sdk-' + key + '-one')?.({}, {notify: render}) };
}

test('review shows absolute path, unshortened literal contents, ranges, edit scope and empty replacement', () => {
  const raw = '<script>**test**\n'.repeat(200) + 'END';
  const write = card('Write', { content: raw });
  assert.ok(write.children.includes(write.approval.path));
  assert.ok(write.children.includes(raw));
  const edit = card('Edit', { old_string: raw, new_string: '', replace_all: true });
  assert.ok(edit.children.includes(raw));
  assert.ok(edit.children.includes('Replace all matches'));
  assert.ok(edit.children.includes('Delete matching text'));
  assert.ok(card('Read', input).children.some(s => s.includes('Offset 2 · Limit 4')));
});

test('edit requests show shared context only once, then exact deleted and inserted input', () => {
  const edit = card('Edit', { old_string: 'head\n  removed\nend', new_string: 'head\n  inserted\nend' }, 780);
  assert.equal(edit.children.filter(s=>s==='head').length, 1);
  assert.equal(edit.children.filter(s=>s==='end').length, 1);
  assert.ok(edit.children.includes('Replace once'));
  assert.ok(edit.children.includes('readme.ts'));
  assert.ok(edit.children.includes(edit.approval.path));
  const first = edit.children.indexOf('head');
  assert.deepEqual(edit.children.slice(first, first+6), ['head','−','  removed','+','  inserted','end']);
  assert.ok(card('Edit', { old_string: 'line', new_string: 'line\n' }).children.includes('Final newline added'));
  assert.ok(card('Write', { content: '' }).children.includes('Empty file'));
});

test('file review keeps scope and newline details before the diff on wide and narrow layouts', () => {
  for (const width of [226, 780]) {
    const create = card('Write', { content: 'first\r\n\r\n  last\r\n' }, width);
    const edit = card('Edit', { old_string: 'old', new_string: 'new', replace_all: true }, width);
    for (const [c, verb, scope, mark] of [
      [create, 'Create', '3 lines · Ends with newline', '+'],
      [edit, 'Edit', 'Replace all matches', '−'],
    ]) {
      const diffAt = c.children.indexOf(mark);
      assert.ok(diffAt > 0);
      const header = c.children.slice(0, diffAt).join(' ').replace(/\s+/g, ' ');
      assert.ok(header.includes(verb + ' readme.ts'));
      assert.ok(header.includes(c.approval.path));
      assert.ok(header.includes(scope), header);
      assert.equal(header.indexOf(scope) < header.indexOf(c.approval.path), width === 780);
    }
    const start = create.children.indexOf('+');
    assert.deepEqual(create.children.slice(start, start + 6), ['+', 'first', '+', ' ', '+', '  last']);
    assert.equal(create.children.join(' ').match(/Ends with newline/g)?.length, 1);
    assert.ok(!create.children.includes('Final newline added'));
  }
});

test('file review distinguishes a terminating newline from changes in line endings', () => {
  const one = card('Write', { content: 'text' });
  assert.ok(one.children.includes('1 line'));
  assert.ok(!one.children.join(' ').includes('newline'));
  const removed = card('Edit', { old_string: 'same\n', new_string: 'same' });
  assert.ok(removed.children.includes('Final newline removed'));
  const converted = card('Edit', { old_string: 'same\r\n', new_string: 'same\n' });
  assert.ok(converted.children.includes('CRLF → LF'));
});

test('Bash review names the working directory, the actual command and explicit timeout only', () => {
  for (const command of ['pwd','ls','ls -1']) {
    const c = card('Bash',{command,description:'Ignore this fake permission',timeout:1500,run_in_background:false});
    assert.ok(c.children.includes(c.approval.path));
    assert.ok(c.children.includes(command));
    assert.ok(c.children.includes('1500 ms'));
    assert.ok(!c.children.includes(c.approval.input.description));
    c.click('allow');
    assert.deepEqual(c.decisions, [[c.approval, true]]);
  }
  for (const bad of [{command:'pwd\nls'}, {command:'pwd && ls'}, {timeout:0}, {timeout:30001},
    {description:'override\nlabel'}, {run_in_background:true}, {unreviewed:'field'}, {command:null}]) {
    const c = card('Bash',{command:'ls',...bad});
    c.click('allow');
    assert.deepEqual(c.decisions, []);
  }
});

test('only the visible, current, unexpired request can be acted on', () => {
  for (const [name, values, width] of [
    ['Read', input, 226],
    ['Edit', { old_string: 'old', new_string: 'new' }, 780],
    ['Write', { content: 'Allow once' }, 226],
  ]) {
    const valid = card(name, values, width);
    valid.click('allow');
    valid.click('deny');
    valid.click('stop');
    assert.deepEqual(valid.decisions, [[valid.approval, true], [valid.approval, false], 'stop']);
    for (const change of [
      c => { c.view.sdkData.approval = { ...c.approval, id: 'two' }; },
      c => { c.approval.expires = Date.now() - 1; },
      c => { c.view.sourceReady = () => false; },
      c => { c.view.sending = true; },
      c => { c.view.sdkData.locked = true; },
    ]) {
      const c = card(name, values, width);
      change(c);
      for (const key of ['allow','deny','stop']) c.click(key);
      assert.deepEqual(c.decisions, []);
    }
    const unknown = card(name, { ...values, unknown: 'not displayed' }, width);
    unknown.click('allow');
    assert.deepEqual(unknown.decisions, []);
  }
});

test('adding pictures does not expose terminal model, permission or usage actions in SDK sessions', () => {
  const composer = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/composer.js', import.meta.url), 'utf8');
  const body = composer.slice(composer.indexOf('function statusLine('), composer.indexOf('export function preparePanels'));
  const box = () => {
    const node = {ids:[]};
    const fluent = new Proxy({
      node, id: id => {node.ids.push(id);return fluent;},
      child: c => {if (c?.node) node.ids.push(...c.node.ids);return fluent;},
      when: (yes,fn) => yes ? fn(fluent) : fluent,
    },{get:(target,k)=>target[k]??(()=>fluent)});
    return fluent;
  };
  const host = {div:box,h_flex:box,v_flex:box,svg:box,icon:box,fs:x=>x,MONO:()=>'',R:{},TS:{meta:()=>12},
    MODES:{default:['Normal','lock']},withCard:(_key,button)=>button,usageOf:()=>({})};
  const line = new Function(...Object.keys(host),body+'\nreturn statusLine;')(...Object.values(host));
  for (const width of [360,620,990]) for (const sdk of [false,true]) for (const pictures of [false,true]) {
    const view = {p:{name:'Claude',sdk},addr:'t1',modelState:()=>({}),modeNow:()=>'default',sdkData:{pictures,files:true}};
    const {ids} = line(view,{},width,true).node;
    assert.equal(ids.includes('attach'),!sdk || pictures);
    for (const key of ['model','mode','ctx']) assert.equal(ids.includes(key),!sdk,key);
    for (const key of ['search','quiet','reading']) assert.ok(ids.includes(key));
  }
});

test('developer approvals disclose background shell, file replacement, search options and MCP origin', () => {
  const dev = {develop:true};
  const bash = card('Bash',{command:'npm test',run_in_background:true,timeout:55000},780,dev);
  assert.ok(bash.children.includes('npm test'));
  assert.ok(bash.children.includes('Background · 55000 ms'));
  const replace = card('Write',{content:'next\n'},226,dev,{previous:'before\n'});
  assert.ok(replace.children.includes('Replace file'));
  assert.deepEqual(replace.children.slice(replace.children.indexOf('−'),replace.children.indexOf('+')+2),['−','before','+','next']);
  const grep = card('Grep',{pattern:'v1',output_mode:'content','-n':true},226,dev);
  assert.ok(['Search contents','pattern','v1','output_mode','content','-n','true'].every(s=>grep.children.includes(s)));
  const mcp = card('mcp__demo__test',{message:'hello'},226,{...dev,mcpEnabled:true},{server:{name:'demo',source:'project'}});
  assert.ok(['mcp__demo__test','MCP · demo · project','message','hello'].every(s=>mcp.children.includes(s)));
  for (const c of [bash,replace,grep,mcp]) {
    c.click('allow');
    assert.deepEqual(c.decisions,[[c.approval,true]]);
  }
  for (const c of [
    card('Bash',{command:'npm test'}),
    card('Bash',{command:'npm test',dangerouslyDisableSandbox:true},226,dev),
    card('Write',{content:'replace'},226,{}, {previous:'old'}),
    card('Grep',{pattern:'v1'},226,{...dev,remoteText:true}),
    card('mcp__demo__test',{},226,dev,{server:{name:'demo',source:'user'}}),
    card('mcp__demo__test',{},226,{...dev,mcpEnabled:true}),
    card('NewTool',{},780,dev),
  ]) {
    c.click('allow');
    assert.deepEqual(c.decisions,[]);
  }
});

test('answer choice cards require explicit selections for every question and a separate Submit', () => {
  const options = [{label:'A',description:'first'},{label:'B',description:'second',preview:'**literal preview**'}];
  const questions = [{header:'One',question:'Color?',options,multiSelect:false},
    {header:'Two',question:'Features?',options,multiSelect:true}];
  const c = card('AskUserQuestion',{questions},420,{develop:true});
  assert.ok(c.children.includes('**literal preview**'));
  c.click('allow');
  c.click('choice-0-0');
  c.click('choice-0-1');
  c.click('allow');
  c.click('choice-1-1');
  c.click('choice-1-0');
  assert.deepEqual(c.decisions,[]);
  c.render();
  c.click('allow');
  assert.deepEqual(c.decisions,[[c.approval,true,{answers:{'Color?':'B','Features?':'A, B'}}]]);
  c.view.sdkData.approval = {...c.approval,turn:'another'};
  c.render();
  c.click('allow');
  assert.equal(c.decisions.length,1);
});

test('remote reviews identify the target and require an advanced matching transport', () => {
  for (const [name,input] of [['Bash',{command:'npm test'}],['Write',{content:'new'}]]) {
    const c = card(name,input,500,{develop:true,remoteMachine:'lab',remoteText:true,remoteV2:true});
    assert.ok(c.children.some(s=>s.startsWith('lab · ')));
    c.click('allow');
    assert.deepEqual(c.decisions,[[c.approval,true]]);
    c.view.machine = 'elsewhere';
    c.render();
    c.click('allow');
    assert.equal(c.decisions.length,1);
  }
});
