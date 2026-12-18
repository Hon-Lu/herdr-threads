import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as sdk from '../../threads/mods/timeline-terminal-chat/sdk-controls.js';
import * as menu from '../../threads/mods/timeline-terminal-chat/menus.js';
import * as meter from '../../threads/mods/timeline-terminal-chat/meter.js';
import { LOOK } from '../../threads/mods/timeline-terminal-chat/look.js';

function fixture() {
  const cx = { notify() {}, stop_propagation() {} };
  const calls = [], sends = [];
  const c = {
    model: 'haiku', effort: 'low', mode: 'default', modes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'],
    models: [
      { value: 'haiku', displayName: 'Haiku', supportedEffortLevels: ['low', 'medium', 'high'] },
      { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['low', 'medium'] },
      { value: 'opus', displayName: 'Opus', supportedEffortLevels: ['high'] },
    ],
    commands: [{ name: 'ui:lint' }, { name: 'inspect', argumentHint: '<file>' }],
    steer: true,
  };
  let draft = '未送出的草稿';
  const view = {
    p: { sdk: true, name: 'Claude' }, status: 'idle', H: 600, mw: 920, addr: 't1', images: [],
    sdkData: { session: 'worker-1', controls: c, queue: [], pictures: true, files: true },
    text: () => draft, setText(text) { draft = text; }, submit() { sends.push(draft); },
    sdkConfigure(change) { calls.push(change); }, held: () => false,
    modeNow: () => 'default', modelState: () => ({}), sourceReady: () => true, justShut: () => false,
    closeMenu() { this.menu = null; }, showDrawer(kind) { this.drawerOn = kind; }, focusInput() {},
    pickMenu(index, context) { sdk.sdkPick(this, index, context); },
    chooseModelSetting(m, key, index, context) { sdk.sdkChoose(this, m, key, index, context); },
    modelPage(page) { this.menu.page = page; this.menu.slider = page === 'slider'; },
  };
  return { view, cx, calls, sends, c };
}

// Exercise Timeline's existing native chip and popup callbacks without opening a terminal.
const source = readFileSync(new URL('../../threads/mods/timeline-terminal-chat/composer.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
function render(view) {
  const buttons = new Map(), text = [];
  const box = () => {
    let rec = {};
    const node = new Proxy({
      id(key) { buttons.set(key, rec); return node; },
      when(yes, cb) { return yes ? cb(node) : node; },
      child(c) { if (typeof c === 'string') text.push(c); return node; },
      children() { return node; },
      on_click(cb) { rec.click = cb; return node; },
      tooltip(hint) { rec.hint = hint; return node; },
    }, { get: (api, prop) => api[prop] ?? (() => node) });
    return node;
  };
  const host = { ...menu, ...meter, ...sdk, LOOK, settings: () => ({}), mix: () => '#fff',
    div: box, icon: box, svg: box, v_flex: box, h_flex: box, Popup: { new: box },
    shortPath: path => path, lh: n => n, fs: n => n, MONO: () => 'mono', TS: { tiny: () => 11, meta: () => 12, ui: () => 13, body: () => 14 } };
  const draw = new Function(...Object.keys(host), source + '\nreturn { statusLine, slashMenu, workingActions, sdkTerminalPrompt };')(...Object.values(host));
  draw.statusLine(view, {}, view.mw, true);
  draw.sdkTerminalPrompt(view, {}, view.mw);
  if (view.menu?.kind === 'slash') draw.slashMenu(view, {});
  if (view.status === 'working') draw.workingActions(view, {}, view.mw, true);
  return { buttons, text };
}

test('SDK chips reuse the two-page picker and set one current worker control without touching a draft', () => {
  const { view, cx, calls, sends } = fixture();
  const click = key => render(view).buttons.get(key).click({}, cx);
  assert.ok(render(view).text.includes('Haiku · Low'));
  click('sdk-model');
  const old = render(view).buttons.get('model-effort-high');
  click('mdl-head');
  assert.equal(render(view).buttons.get('model-option-2').click, undefined);
  click('model-option-1');
  old.click({}, cx);
  assert.deepEqual(calls, [{ model: 'sonnet' }]);
  click('sdk-model');
  click('model-effort-medium');
  assert.deepEqual(calls.at(-1), { effort: 'medium' });
  click('sdk-mode');
  assert.ok(!view.menu.items.some(x => x.value === 'bypassPermissions'));
  click('md-' + view.menu.items.findIndex(x => x.value === 'plan'));
  assert.deepEqual(calls.at(-1), { mode: 'plan' });
  assert.equal(view.text(), '未送出的草稿');
  assert.deepEqual(sends, []);
});

test('keyboard previews require confirmation and stale settings cannot retarget a different model or session', () => {
  const { view, cx, calls, c } = fixture();
  assert.equal(sdk.sdkKey(view, 'shift-tab', cx), true);
  assert.equal(calls.length, 0);
  const mode = view.menu.items[view.menu.at].value;
  assert.equal(sdk.sdkEnter(view, cx), true);
  assert.deepEqual(calls, [{ mode }]);
  for (const change of [() => { c.effort = 'medium'; }, () => { view.sdkData.session = 'worker-2'; },
    () => { view.status = 'working'; }]) {
    sdk.openSDK(view, 'model', cx);
    view.menu.eff = 2;
    change();
    assert.equal(sdk.sdkEnter(view, cx), true);
    assert.equal(view.menu, null);
  }
  assert.equal(calls.length, 1);
});

test('no CLI write, local settings change or approval crossover on offline, remote and blocked snapshots', () => {
  for (const block of [
    v => { v.machine = 'home'; }, v => { v.sdkData.remoteText = true; }, v => { v.sdkData.remoteMachine = 'home'; },
    v => { v.sdkData.locked = true; }, v => { v.sdkData.approval = {}; }, v => { v.sdkData.controls = null; },
    v => { v.sdkData.configuring = true; }, v => { v.sending = true; }, v => { v.readError = 'unavailable'; },
    v => { v.sdkData.queue = [{ text: 'pending' }]; }, v => { v.sourceReady = () => false; },
  ]) {
    const { view, cx, calls } = fixture();
    sdk.openSDK(view, 'model', cx);
    block(view);
    sdk.sdkChoose(view, view.menu, 'model', 1, cx);
    sdk.openSDK(view, 'mode', cx);
    assert.equal(view.menu, null);
    assert.deepEqual(calls, []);
    const { buttons } = render(view);
    assert.equal(buttons.get('sdk-mode')?.click, undefined);
    for (const key of ['model', 'mode', 'ctx']) assert.equal(buttons.has(key), false);
  }
});

test('SDK slash commands support Tab completion, arguments and explicit submit only from the live catalog', () => {
  const { view, cx, sends, c } = fixture();
  const type = text => { view.setText(text); sdk.sdkTyped(view, cx); };
  type('/li');
  assert.ok(!render(view).text.includes('Opens in terminal'));
  sdk.sdkPick(view, 0, cx, false);
  assert.equal(view.text(), '/ui:lint ');
  type('/ins');
  sdk.sdkEnter(view, cx);
  assert.equal(view.text(), '/inspect ');
  type('try /lint');
  assert.equal(view.menu, null);
  type('/li');
  c.commands.shift();
  sdk.sdkEnter(view, cx);
  assert.deepEqual(sends, []);
  c.commands.push({ name: 'ui:lint' });
  type('/li');
  if (!sdk.sdkEnter(view, cx)) view.submit(cx);
  assert.deepEqual(sends, ['/ui:lint']);
  view.images = ['image.png'];
  type('/li');
  assert.equal(view.menu, null);
});

test('a synchronous native change and rapid Enter cannot resubmit a selected command', () => {
  for (const click of [true, false]) {
    const { view, cx, sends } = fixture();
    const set = view.setText;
    view.setText = text => { set(text); sdk.sdkTyped(view, cx); };
    view.submit = () => {
      if (sdk.sdkEnter(view, cx) || view.sending || !view.text().trim()) return;
      view.sending = true;
      sends.push(view.text());
      view.setText('');
    };
    view.setText('/li');
    if (click) sdk.sdkPick(view, 0, cx);
    else view.submit();
    view.submit();
    assert.deepEqual(sends, ['/ui:lint']);
    assert.equal(view.menu, null);
    assert.equal(view.text(), '');
  }
});

test('SDK usage, MCP and task controls stay available in split panes, absent or expired limits stay hidden', () => {
  const { view, c, cx, calls } = fixture();
  c.usage = { input: 1000, output: 200, cacheRead: 300, cacheWrite: 40, context: 1540, window: 20000, estimated: true };
  c.tasks = [{ id: 'job', run: '1', description: 'Build', status: 'running' }];
  c.mcp = [{ name: 'sample-server', status: 'connected' }];
  c.limits = [{ type: 'seven_day', utilization: .4, resetsAt: Date.now()/1000 - 1 },
    { type: 'five_hour', utilization: .15, resetsAt: Date.now()/1000 + 3600 }];
  sdk.openSDK(view, 'sdkUsage', cx);
  for (view.mw of [230, 360, 900]) {
    const { text } = render(view);
    assert.ok(text.includes('5h 15%'));
    assert.ok(text.includes('Estimated context'));
    assert.ok(text.includes('8%'));
    assert.ok(text.includes('sample-server'));
    assert.ok(!text.includes('7d limit'));
  }
  sdk.openSDK(view, 'sdkTasks', cx);
  const stale = render(view).buttons.get('sdk-stop-task-0');
  c.tasks[0].run = '2';
  stale.click({}, cx);
  assert.deepEqual(calls, []);
  render(view).buttons.get('sdk-stop-task-0').click({}, cx);
  assert.deepEqual(calls, [{ stopTask: 'job' }]);
});

test('Steer now only targets an active local SDK user turn with plain text', () => {
  const { view, cx, sends } = fixture();
  view.status = 'working';
  view.sdkData.turns = [{ role: 'user' }];
  render(view).buttons.get('steer-now').click({}, cx);
  assert.deepEqual(sends, [view.text()]);
  for (const draft of ['/command', '!echo', '   ']) {
    view.setText(draft);
    assert.equal(render(view).buttons.get('steer-now').click, undefined);
  }
  view.setText('Please wait');
  view.images = ['image.png'];
  assert.equal(sdk.sdkCanSteer(view), false);
  view.images = [];
  view.sdkData.turns[0].role = 'peer';
  assert.equal(sdk.sdkCanSteer(view), false);
});

test('native Claude dialogs use the embedded sheet without switching views or submitting the draft', () => {
  const {view, cx, sends, calls, c} = fixture();
  let terminals = 0;
  view.toTerminal = () => assert.fail('Unexpected switch to terminal mode');
  view.openClaudePanel = () => { terminals++; };
  Object.assign(c, { model: 'claude-haiku-4-5-20251001', models: [], modes: [], mcp: [], limits: [] });
  Object.assign(view.sdkData, { harness:'cli', pictures:false, nativeWait:'Review permissions in Claude Code.' });
  for (view.mw of [230, 385, 910]) {
    const {buttons,text} = render(view);
    assert.ok(text.includes(view.sdkData.nativeWait));
    assert.ok(text.includes('Needs you'));
    assert.ok(buttons.get('sdk-terminal').click);
    assert.ok(buttons.get('sdk-open-terminal').click);
    assert.ok(!buttons.has('attach') && !buttons.has('sdk-usage'));
    assert.equal(terminals, 0);
  }
  const {buttons,text} = render(view);
  assert.ok(text.includes('Haiku 4.5 · Low'));
  buttons.get('sdk-open-terminal').click({},cx);
  assert.equal(terminals,1);
  delete view.sdkData.nativeWait;
  assert.equal(render(view).buttons.has('sdk-open-terminal'),false);
  buttons.get('sdk-terminal').click({},cx);
  assert.equal(terminals,2);
  assert.equal(view.text(),'未送出的草稿');
  assert.deepEqual([sends,calls],[[],[]]);
  const stale = buttons.get('sdk-open-terminal');
  view.sdkData = {...view.sdkData,session:'another-worker'};
  stale.click({},cx);
  assert.equal(terminals,2);
});

test('native decline recovery requires the current prompt, restores once and does not retry', () => {
  const {view,cx,sends} = fixture();
  Object.assign(view.sdkData,{harness:'cli', notice:'Command declined'});
  view.sdkPrompt = {message:'Not sent',restore:'previous'};
  view.restore = draft => view.setText(draft.text + ' / ' + view.text());
  const stale = render(view).buttons.get('sdk-restore-draft');
  view.sdkPrompt = {...view.sdkPrompt,restore:'latest'};
  stale.click({},cx);
  assert.equal(view.text(),'未送出的草稿');
  const current = render(view).buttons.get('sdk-restore-draft');
  current.click({},cx);
  current.click({},cx);
  assert.equal(view.text(),'latest / 未送出的草稿');
  assert.deepEqual(sends,[]);
  render(view).buttons.get('sdk-prompt-dismiss').click({},cx);
  assert.ok(!render(view).buttons.has('sdk-open-terminal'));
  view.sdkData.locked = true;
  assert.ok(render(view).buttons.has('sdk-open-terminal'));
  assert.ok(!render(view).buttons.has('sdk-prompt-dismiss'));
});

test('only a matching advanced SSH worker exposes its catalog and steer, stale controls never dispatch', () => {
  const {view,cx,calls} = fixture();
  Object.assign(view,{machine:'home',addr:'home/t1'});
  Object.assign(view.sdkData,{remoteText:true,remoteV2:true,remoteMachine:'home'});
  render(view).buttons.get('sdk-model').click({},cx);
  render(view).buttons.get('mdl-head').click({},cx);
  const active = render(view).buttons.get('model-option-1');
  view.sdkData.remoteMachine = 'elsewhere';
  active.click({},cx);
  assert.deepEqual(calls,[]);
  view.sdkData.remoteMachine = 'home';
  view.closeMenu();
  view.sdkData.turns = [{role:'user'}];
  view.status = 'working';
  assert.equal(sdk.sdkCanSteer(view),true);
  view.sdkData.nativeWait = 'Read the terminal.';
  assert.equal(sdk.sdkCanSteer(view),false);
  delete view.sdkData.nativeWait;
  view.sdkData.remoteV2 = false;
  assert.equal(sdk.sdkCanSteer(view),false);
  view.readError = 'Cannot reach worker';
  assert.ok(render(view).buttons.get('sdk-open-terminal').click);
});

test('the native menu uses advertised panels only and drops clicks on a stale session',()=>{
  const {view,cx,sends,c}=fixture(), opened=[];
  Object.assign(view.sdkData,{harness:'cli'});
  Object.assign(c,{panels:['tasks','help','model','unknown'],models:[],modes:[]});
  view.openClaudePanel=(_,name)=>opened.push(name);
  const original=view.text();
  for(const name of ['tasks','model','input']){
    render(view).buttons.get('sdk-terminal').click({},cx);
    const {buttons}=render(view);
    assert.ok(!buttons.has('native-unknown'));
    const item=buttons.get('native-'+name);
    item.click({},cx);
    item.click({},cx);
  }
  render(view).buttons.get('sdk-terminal').click({},cx);
  const item=render(view).buttons.get('native-help');
  view.sdkData.session='different';
  item.click({},cx);
  assert.deepEqual(opened,['tasks','model','']);
  assert.equal(view.text(),original);
  assert.deepEqual(sends,[]);
});
