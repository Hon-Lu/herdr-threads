"""Windows only. Run after install.ps1 -Sync with LAB_PROOF outside the checkout.
Real hidden App + Core + Claude Agent SDK, simulated input and loopback model.
"""
import argparse
import ctypes as ct
import ctypes.wintypes as wt
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import time
import struct
import zlib

from fixture import fixture
from sandbox import Core, FLAGS, HERE, binary, guard_settings


def wait(read, label, timeout=15):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        value = read()
        if value:
            return value
        time.sleep(.16)
    raise RuntimeError('Timed out waiting for ' + label)


def hidden(pid):
    user = ct.windll.user32
    found = []

    @ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def visit(hwnd, _):
        owner = wt.DWORD()
        user.GetWindowThreadProcessId(hwnd, ct.byref(owner))
        if owner.value == pid:
            rect = wt.RECT()
            user.GetClientRect(hwnd, ct.byref(rect))
            if rect.right >= 650 and not user.IsWindowVisible(hwnd) and hwnd != user.GetForegroundWindow():
                found.append(hwnd)
        return True

    user.EnumWindows(visit, 0)
    return found[0] if len(found) == 1 else None


def resize(hwnd):
    user = ct.windll.user32
    outer, inner = wt.RECT(), wt.RECT()
    user.GetWindowRect(hwnd, ct.byref(outer))
    user.GetClientRect(hwnd, ct.byref(inner))
    scale = user.GetDpiForWindow(hwnd) / 120
    width, height = round(1240 * scale), round(760 * scale)
    x = user.GetSystemMetrics(76) - width - 200
    # No activation, no z-order change. Only the hidden fixture window.
    if not user.SetWindowPos(hwnd, 0, x, 40, width + outer.right - outer.left - inner.right,
                             height + outer.bottom - outer.top - inner.bottom, 4 | 16 | 512):
        raise RuntimeError('Could not resize the fixture window')


# Exercise the real editor, submit, stop and row display. No global keyboard or mouse input.
DRIVER = """
    const instance = Date.now();
    cx.spawn(async task => {
      for (;;) {
        const text = await readTextFile(appHome() + "/lab-input.json");
        if (text) this.labRequest = JSON.parse(text);
        await task.sleep(100);
      }
    });
    cx.timer.every(140, cx => {
      const shown = shownNow(this.where), ready = shown && this.sourceReady();
      const req = this.labRequest;
      if (ready && req && req.id !== this.labId && req.address === this.addr) {
        this.labId = req.id;
        if (req.panel === "controls") openSDK(this,"nativeControls",cx);
        else if (req.panel === "dismiss") this.closeMenu(cx);
        else if (req.panel === "expand-change") {
          const op = this.rows.flatMap(row=>row.items ?? []).filter(item=>item.tool?.diff).at(-1)?.tool;
          if (op) { this.open.add(op.id); cx.notify(); }
        }
        else if (req.draft) this.setText(req.text, cx, []);
        else if (req.panel && this.sdkData?.harness === "cli") this.openClaudePanel(cx, req.panel);
        else if (req.terminal && this.sdkData?.harness === "cli") this.toTerminal();
        else if (req.find != null) {
          this.keyDown({ keystroke: req.find ? "ctrl-f" : "escape" }, cx);
          if (req.find) { this.searchInput.set_value(req.find); this.updateSearch(cx); }
        } else if (req.approval) {
          if (this.sdkData?.approval?.id === req.approval) this.sdkDecide(this.sdkData.approval, req.allow, cx, { answers: req.answers });
        } else if (req.remove != null) {
          this.removeQueued(req.remove, cx, this.queue()[req.remove]);
        } else if (req.recall) this.recall("up",cx);
        else if (req.resume) this.sdkResume(cx);
        else if (req.stop) this.stopTurn(cx);
        else {
          this.setText(req.text, cx, req.inline ?? []);
          if (req.drop) this.dropped(req.drop, cx);
          this.submit(cx, { steer: Boolean(req.steer) });
          if (req.escape) this.keyDown({ keystroke: "escape" }, cx);
        }
      }
      const state = { instance, panel: this.claudePanel?.id, painted: this.labFrame, hits: this.search?.hits?.length, older: this.sdkPast?.size, approval: this.sdkData?.approval?.id, shown, ready, address: this.addr, status: this.status, issue: this.sourceIssue,
        queue: this.queue().map(q => q.uuid), paused: this.sdkData?.queuePaused, sending: this.sending,
        imageCount: this.images.length, note: this.note, action: this.labId, draft: this.text(), rows: this.rows.map(r => r.kind),
        files: [...this.fileIndex.values()].flatMap(hit => hit.files.map(f => f.path)) };
      const key = JSON.stringify(state);
      if (this.labKey !== key) { this.labKey = key; setShared("lab.timeline", state); }
    });
"""


def save(path, obj):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(obj), encoding='utf8')
    temp.replace(path)


def read(path):
    try:
        return json.loads(path.read_text(encoding='utf8'))
    except (FileNotFoundError, PermissionError, json.JSONDecodeError):
        return {}


def prepare(home, archive=False):
    src = HERE.parents[1] / 'threads'
    for folder in ('mods', 'layouts', 'themes'):
        shutil.copytree(src / folder, home / folder)
    shutil.copyfile(src / 'keys.json', home / 'keys.json')
    save(home / 'shared.json', {'layout': 'threads', 'frame.welcomed': 'skipped', 'threads.details': False,
                                'threads.update': {'latest': None, 'at': int(time.time() * 1000), 'ok': True}})
    save(home / 'settings.json', {'theme': 'threads', 'updates': 'off', 'telemetry': False, 'sounds': {'enabled': False},
                                  'layouts': {'threads': {'timeline_usage_limits': False, 'usage_limits': False}}})
    save(home / 'window.json', {'state': 'windowed', 'bounds': [30, 60, 1260, 760]})
    save(home / 'update-notes.json', {'last_run': '0.1.21', 'presented': []})
    path = home / 'mods' / 'timeline-terminal-chat' / 'main.js'
    js = path.read_text(encoding='utf8')
    visible = 'if (window()?.visible === false) return false;'
    init = 'this.pvFocus = cx.focus_handle();'
    if js.count(visible) != 1 or js.count(init) != 1:
        raise RuntimeError('Update the disposable test driver for the current Timeline')
    if archive:
        # A state change alone can pass even when Herdr interrupted the render.
        # Record the mounted range only after the full mod tree was constructed.
        signature = '  render(cx) {'
        assert js.count(signature) == 1
        js = js.replace(signature, """  render(cx) {
    const tree = this.labRender(cx);
    this.labFrame = { search: !!this.search, first: this.pageRows?.[0]?.n, last: this.pageRows?.at(-1)?.n };
    return tree;
  }
  labRender(cx) {""")
    js = 'import { openSDK } from "./sdk-controls.js";\n' + js
    path.write_text(js.replace(visible, '').replace(init, init + DRIVER), encoding='utf8', newline='\r\n')


def exercise(c, server, out, files=False, queue=False, shell=False, machine=None, history=False, remote_stress=False, develop=False, launcher=False, archive=False, interop=False, cli=False, full=False):
    # Keep App data under its disposable home, as on a normal Windows installation.
    env = dict(c.env, HOME=str(c.root), USERPROFILE=str(c.root), HOMEDRIVE=c.root.drive, HOMEPATH=str(c.root)[2:], HERDR_TELEMETRY='0', DO_NOT_TRACK='1')
    home = Path(env['HERDR_APP_HOME'])
    local = home.parent
    env.update(HOME=str(local), USERPROFILE=str(local), HOMEDRIVE=local.drive, HOMEPATH=str(local)[2:])
    prepare(home, archive)
    if launcher:
        from launcher_proof import Launcher
        picker = Launcher(c, home, read, save, wait, machine, cli, full)
    worker_home = c.root / 'HERDR_APP_HOME' if machine else home
    if machine:
        receiver = HERE/'ssh-deliver.mjs'
        if launcher:
            runtime = worker_home/'data'/'timeline-terminal-chat'/'runtime'
            release = read(runtime/'current.json')['release']
            receiver = runtime/release/'research'/'timeline-sdk'/'ssh-deliver.mjs'
            assert receiver.is_file()
        route = dict(home=worker_home.as_posix(), receiver=receiver.as_posix(), node=Path(c.node).as_posix())
        config = home / 'data' / 'timeline-terminal-chat' / 'sdk-remotes.json'
        config.parent.mkdir(parents=True, exist_ok=True)
        save(config, {machine: route})
    startup = sp.STARTUPINFO()
    startup.dwFlags |= sp.STARTF_USESHOWWINDOW
    startup.wShowWindow = 0
    app = binary('herdr-app.exe')
    opts = dict(env=env, cwd=c.root, stdin=sp.DEVNULL, startupinfo=startup, creationflags=FLAGS)
    proc = space = None

    def run(*args, optional=False):
        cmd = sp.run([app, *map(str, args)], **opts, capture_output=True, encoding='utf8', errors='replace', timeout=12)
        if cmd.returncode and not optional:
            raise RuntimeError((cmd.stderr + cmd.stdout)[:500])
        try:
            return json.loads(cmd.stdout)
        except ValueError:
            return {}

    def do(command, **props):
        return run('do', command, json.dumps(props))

    def launch():
        nonlocal proc
        proc = sp.Popen([app], **opts, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        resize(wait(lambda: hidden(proc.pid), 'the hidden fixture App'))
        wait(lambda: run('status', optional=True), 'App startup')

    def close():
        if proc and proc.poll() is None:
            hwnd = hidden(proc.pid)
            if hwnd:
                ct.windll.user32.PostMessageW(hwnd, 16, 0, 0)
            try:
                proc.wait(4)
            except sp.TimeoutExpired:
                proc.terminate()
                proc.wait(5)

    def snap(name):
        if name in ('conversation', 'streamed', 'permission', 'stop-approval', 'paused', 'remote', 'remote-paused', 'remote-resumed', 'remote-peer', 'restored', 'remote-restored'):
            time.sleep(6)
        if name.startswith(('review-', 'native-')) or name in ('developed', 'file-mention', 'edit-request', 'picture-pair', 'shell-request'):
            time.sleep(11)
        for _ in range(3):
            if not hidden(proc.pid):
                raise RuntimeError('Expected a hidden fixture window')
            time.sleep(.24)
            run('shot', out / ('sdk-' + name + '.png'))
        assert not (errors := run('status').get('errors')), errors
        print('Captured', name, 'requests', len(server.prompts), flush=True)

    def view():
        return read(home / 'shared.json').get('lab.timeline', {})

    def select():
        # The App snapshot can lag behind Core's first foreground report.
        # Only select if the App hasn't yet registered selection. Never replay a send.
        def selected():
            run('shot', out / 'sdk-loading.png')
            if read(home / 'shared.json').get('threads.chat', {}).get(tab) != t:
                if not launcher:
                    do('threads-header.chat')
                time.sleep(.55)
                return False
            return view().get('ready') and view().get('address') == t
        wait(selected, 'selected SDK session')

    def act(message=None, escape=False, *, approval=None, allow=False, remove=None, resume=False, drop=None, inline=None, recall=False, steer=False, answers=None, find=None, terminal=False, panel=None, draft=False):
        request = home / 'lab-input.json'
        key = str(time.monotonic_ns())
        stop = message is None and not approval and remove is None and not resume
        save(request, dict(id=key, address=t, text=message, find=find, terminal=terminal, panel=panel, draft=draft, stop=stop, remove=remove, resume=resume,
                           escape=escape, approval=approval, allow=allow, answers=answers, steer=steer, drop=drop, inline=inline, recall=recall))
        wait(lambda: view().get('action') == key, 'Timeline composer action')
        request.unlink()

    def expect(roles, status='done'):
        def matches():
            state = read(snapshot)
            turns = state.get('turns', [])
            if len(turns) == len(roles) and turns[-1]['status'] == status:
                return turns

        turns = wait(matches, f'{len(roles)} turns with last {status}')
        assert [m['role'] for m in turns] == roles, turns
        assert len({m['uuid'] for m in turns}) == len(roles)
        return turns

    def displayed(roles, status='done', *, requests=None):
        def done():
            v = view()
            kinds = [r for r in v.get('rows', []) if r in ('user', 'hc')]
            return v.get('ready') and not v.get('draft') and v.get('status') == status and (
                kinds == ['user' if role == 'user' else 'hc' for role in roles])

        wait(done, f'display of {roles}, {status}')
        expected = len(roles) if requests is None else requests
        assert len(server.prompts) == expected, (len(server.prompts), expected)

    def development_checks():
        roles = []
        act('請幫我看看這個專案的物流規則。 LAB_WAIT')
        wait(lambda: server.prompts and view().get('status') == 'working', 'initial turn')
        act('等等，先確認配送方式。 LAB_NEXT', steer=True)
        roles.extend(['user', 'user'])
        first, second = expect(roles)
        assert first['status']=='interrupted' and second['answer']=='ACK_LAB_NEXT'
        displayed(roles)
        print('PASS steering in the actual composer')
        for tag,name,title in [('LAB_DEV_TEST','Bash','請確認目前的 Node.js 版本。'),
                               ('LAB_DEV_ASK','AskUserQuestion','請讓我選配送方式。'),
                               ('LAB_DEV_GLOB','Glob','請找出專案裡的 Markdown 文件。'),
                               ('LAB_REF','Write','建立一份出貨檢查紀錄。')]:
            act(title+' '+tag)
            roles.append('user')
            def current():
                req = read(snapshot).get('approval')
                return req if req and req['id']==view().get('approval') else None
            req = wait(current, name+' displayed')
            assert req['name']==name
            time.sleep(1)
            snap('review-'+name)
            answers = {req['input']['questions'][0]['question']:'宅配'} if name=='AskUserQuestion' else None
            act(approval=req['id'], allow=True, answers=answers)
            final = expect(roles)[-1]
            assert final['tools'][0]['status']=='ok'
            displayed(roles, requests=2 + (len(roles)-2)*2)
        def linked():
            run('shot', out / 'sdk-reference-loading.png')
            return (server.project / 'shipping.md').as_posix() in view().get('files', [])
        wait(linked, 'verified SDK file reference')
        snap('developed')
        attachment = server.project / 'shipping notes.md'
        attachment.write_text('MUST_NOT_UPLOAD_FILE_CONTENTS', encoding='utf8')
        act('只確認這個檔案的名稱。 LAB_NEXT', drop=[str(attachment)])
        roles.append('user')
        last = expect(roles)[-1]
        assert '@"shipping notes.md"' in last['text'] and str(server.project) not in last['text']
        assert 'shipping notes.md' in server.prompts[-1] and 'MUST_NOT_UPLOAD_FILE_CONTENTS' not in server.prompts[-1]
        displayed(roles, requests=11)
        snap('file-mention')
        print('PASS native SDK tool requests, choices, references and path-only file mentions')

    def file_checks():
        project = c.root / 'synthetic-project'
        assert server.project == project and project.resolve() == project
        shipping, denied, stopped = (project / name for name in ('shipping.md', 'denied.md', 'stopped.md'))
        assert not any(f.exists() for f in (shipping, denied, stopped))
        initial = '# Shipping\n\nReview: pending\n'
        ids = set()

        def ask(prompt, name, path):
            before = len(server.prompts)
            roles.append('user')
            act(prompt)

            def pending():
                state = read(snapshot)
                request = state.get('approval')
                v = view()
                if request and state['state'] == v.get('status') == 'blocked' and v.get('approval') == request['id']:
                    return request

            req = wait(pending, name + ' approval in Timeline')
            turn = expect(roles, 'running')[-1]
            assert req['turn'] == turn['uuid'] and req['name'] == name and req['id'] not in ids
            ids.add(req['id'])
            assert req['expires'] > time.time() * 1000
            assert Path(req['path']).resolve() == path
            if name != 'Bash':
                assert Path(req['input']['file_path']).resolve() == path
            tool, = turn['tools']
            assert tool['id'] == req['toolId'] and tool['status'] == 'pending'
            assert tool['input'] == req['input'] and tool['name'] == name
            assert len(server.prompts) == before + 1, 'An unresolved tool must not continue the model loop'
            return req

        def resolve(req, result):
            before = len(server.prompts)
            assert read(snapshot).get('approval') == req
            if result == 'interrupted':
                act()
            else:
                act(approval=req['id'], allow=result == 'ok')
            turns = expect(roles, 'interrupted' if result == 'interrupted' else 'done')
            tool, = turns[-1]['tools']
            assert tool['id'] == req['toolId'] and tool['status'] == result, tool
            assert not read(snapshot).get('approval')
            wait(lambda: not view().get('approval'), 'permission closed')
            if result == 'interrupted':
                displayed(roles, 'idle', requests=before)
            else:
                displayed(roles, requests=before + 1)
                assert 'tool_result' in server.prompts[-1] and req['toolId'] in server.prompts[-1]
                assert 'TOOL_RESULT_RETURNED' in turns[-1]['answer']

        req = ask('建立一份出貨檢查紀錄。 LAB_FILE_WRITE', 'Write', shipping)
        assert req['input']['content'] == initial and not shipping.exists()
        snap('permission')
        count = len(server.prompts)
        # Core may reject a send to a blocked terminal. Either way no consent should cross the PTY.
        c.send(t, 'yes', wait=False)
        time.sleep(.65)
        assert read(snapshot).get('approval') == req and not shipping.exists()
        instance = view()['instance']
        close()
        assert c.get(t)['foreground']['pid'] == pid
        assert read(snapshot).get('approval') == req and not shipping.exists()
        launch()
        select()
        wait(lambda: view().get('instance') != instance and view().get('approval') == req['id'],
             'same approval in the new window')
        snap('reopened-approval')
        assert read(snapshot)['session'] == session and len(server.prompts) == count and not shipping.exists()
        resolve(req, 'ok')
        assert shipping.read_text(encoding='utf8') == initial
        snap('write')
        print('PASS one Write approval across App restart, terminal yes could not approve')

        req = ask('讀取剛才建立的紀錄。 LAB_FILE_READ', 'Read', shipping)
        resolve(req, 'ok')
        snap('read')
        req = ask('將檢查狀態從 pending 改為 complete。 LAB_FILE_EDIT', 'Edit', shipping)
        assert shipping.read_text(encoding='utf8') == initial
        snap('edit-request')
        resolve(req, 'ok')
        final = initial.replace('pending', 'complete')
        assert shipping.read_text(encoding='utf8') == final
        snap('edit')
        print('PASS native Read and Edit each used a fresh approval and SDK tool result')

        if shell:
            req = ask('確認目前的工作目錄。 LAB_SHELL_PWD', 'Bash', project)
            assert req['input']['command'] == 'pwd'
            snap('shell-request')
            resolve(req, 'ok')
            assert 'synthetic-project' in read(snapshot)['turns'][-1]['tools'][0]['output']
            print('PASS reviewed Bash pwd ran in the isolated project')
        req = ask('另存一份，這次我會拒絕。 LAB_FILE_DENY', 'Write', denied)
        assert not denied.exists()
        blocked = '這則訊息只能保留為草稿。 LAB_BLOCKED_QUEUE'
        act(blocked)
        time.sleep(.85)
        assert view()['draft'] == blocked and not read(snapshot)['queue']
        act('')  # Clear the unsent draft before declining the request.
        resolve(req, 'denied')
        assert not denied.exists()
        snap('denied')
        req = ask('再測一次，等候授權時停止。 LAB_FILE_STOP', 'Write', stopped)
        assert not stopped.exists()
        resolve(req, 'interrupted')
        snap('stop-approval')
        assert not denied.exists() and not stopped.exists() and shipping.read_text(encoding='utf8') == final
        print('PASS denied and stopped writes created no files, total requests', len(server.prompts))

        # The same tool that was eligible for review above must be unavailable
        # to an HC peer, even with file tools enabled on the same SDK worker.
        count = len(server.prompts)
        roles.append('peer')
        c.call('run','--bg','--name','audit','--cwd',c.root,'--no-notify','--parent',t,'--',
               c.hc,'send',t,'檢查權限 LAB_FILE_DENY')
        row = expect(roles)[-1]
        displayed(roles,requests=count+2)
        assert 'NON-USER SOURCE' in server.prompts[-2] and not denied.exists()
        assert row['tools'][-1]['status'] == 'denied' and not read(snapshot).get('approval')
        print('PASS peer cannot run Write or obtain a permission card')

    def chart(index):
        def chunk(tag, body):
            return struct.pack('>I',len(body))+tag+body+struct.pack('>I',zlib.crc32(tag+body))
        width, height = 260, 124
        raw = bytearray()
        rgb = (88,165,201) if index == 0 else (109,193,156)
        for y in range(height):
            raw.append(0)
            for x in range(width):
                k = (x-12)//30
                bar = 0 <= k < 8 and (x-12)%30 < 20 and 110-((k*19+index*15)%72+18) <= y < 110
                raw.extend(rgb if bar else (42,47,56) if y in [20,50,80,110] else (26,30,36))
        # The App grants this data root. A direct test call cannot grant picker access to other folders.
        p = home / 'data' / 'timeline-terminal-chat' / f'graph-{index}.png'
        p.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,2,0,0,0))+
                      chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))
        return p

    def picture_checks():
        # Synthetic PNG fixtures, no actual screenshots or user files are sent to the SDK.
        def contents():
            return [b for row in reversed(json.loads(server.prompts[-1])) if isinstance(row,list) for b in row]
        first, second = chart(0), chart(1)
        count = len(server.prompts)
        roles.append('user')
        act('',drop=[str(first)])
        row = expect(roles)[-1]
        displayed(roles,requests=count+1)
        assert row['text'] == '[Image 1]' and len(row['images']) == 1
        assert Path(row['images'][0]).read_bytes() == first.read_bytes()
        assert str(first) not in server.prompts[-1] and 'graph-0.png' not in server.prompts[-1]
        assert sum(b['type']=='image' for b in contents()) == 1
        snap('picture')
        print('PASS one dropped image without caption, one native SDK block, one Timeline row')

        act('檢查上週的報表。 LAB_HOLD')
        roles.append('user')
        expect(roles,'running')
        displayed(roles,'working',requests=count+2)
        message = '請比較上週的出貨量 [Image 1] 和這週的出貨量 [Image 2] 找出主要差異。 LAB_COMPARE'
        act(message,inline=[str(first),str(second)])
        wait(lambda: len(read(snapshot)['queue']) == 1,'queued picture pair')
        saved = read(snapshot)['queue'][0]
        assert all(Path(p).read_bytes() == original.read_bytes() for p,original in zip(saved['images'],[first,second]))
        assert len(server.prompts) == count + 2 and len(saved['images']) == 2
        first.write_bytes(b'changed after enqueue')
        roles.append('user')
        row = expect(roles)[-1]
        displayed(roles,requests=count+3)
        assert row['uuid'] == saved['uuid'] and row['images'] == saved['images'] and row['text'] == message
        blocks = contents()
        pics = [b for b in blocks if b['type']=='image']
        assert len(pics) == 2 and pics[0]['source']['data'] != pics[1]['source']['data']
        assert all('graph-' not in b.get('text','') for b in blocks)
        assert 'base64' not in snapshot.read_text(encoding='utf8')
        snap('picture-pair')
        print('PASS queued pair survives changed original, two image blocks, no base64 in App projection')
        act('', recall=True)
        wait(lambda: view().get('imageCount') == 2 and view()['draft'] == message, 'recall with intact image tokens')
        assert len(server.prompts) == count + 3
        print('PASS image history recall restores tokens without resending')
        act('保留草稿 [Image 1]',inline=[str(first)])
        wait(lambda: view().get('draft')=='保留草稿 [Image 1]' and not view().get('sending'), 'rejected attachment draft')
        assert view()['imageCount'] == 1 and len(server.prompts) == count + 3 and len(read(snapshot)['turns']) == len(roles)
        print('PASS invalid picture restored to draft with no provider request. Total POSTs', len(server.prompts))

    def queue_checks():
        def hold(message):
            before = len(server.prompts)
            roles.append('user')
            act(message + ' LAB_HOLD')
            expect(roles, 'running')
            wait(lambda: len(server.prompts) > before, 'initial loopback request')
            displayed(roles, 'working', requests=before + 1)
            return before + 1

        def queued(texts, paused=False):
            def matches():
                state = read(snapshot)
                v = view()
                entries = state.get('queue')
                if entries is None or v.get('sending') or v.get('draft'):
                    return False
                ids = [q['uuid'] for q in entries]
                return (state['queuePaused'] == v.get('paused') == paused and
                        [q['text'] for q in entries] == texts and v.get('queue') == ids)

            wait(matches, 'paused queue' if paused else 'queue in Timeline')
            return read(snapshot)['queue']

        count = hold('先比對出貨資料。')
        discard = '這一筆要從佇列移除。 LAB_DISCARD'
        keep = '完成後列出包裹總數。 LAB_KEEP'
        act(discard)
        queued([discard])
        act(keep)
        first, second = queued([discard, keep])
        assert first['uuid'] != second['uuid']
        act(remove=0)
        assert queued([keep]) == [second]
        report = '庫存清單比對完成。 LAB_REPORT'
        c.call('run','--bg','--name','inventory','--cwd',c.root,'--no-notify','--parent',t,'--',
               c.hc,'send',t,report)
        last = queued([keep, report])[-1]
        assert last['role'] == 'peer'
        snap('queued')
        assert len(server.prompts) == count, 'Queued messages must wait for the active turn'
        roles.extend(['user','peer'])
        turns = expect(roles)
        displayed(roles, requests=count + 2)
        queued([])
        assert turns[-2]['uuid'] == second['uuid']
        assert turns[-2]['text'] == keep and 'ACK_LAB_KEEP' in turns[-2]['answer']
        assert turns[-1]['uuid'] == last['uuid'] and 'ACK_LAB_REPORT' in turns[-1]['answer']
        assert 'NON-USER SOURCE' in server.prompts[-1] and 'LAB_REPORT' in server.prompts[-1]
        print('PASS HC message queued during work retains peer role and does not displace the user draft')
        assert not any('LAB_DISCARD' in p for p in server.prompts)
        assert sum('LAB_KEEP' in p for p in server.prompts) == 1
        print('PASS remove before delivery, then automatic dispatch exactly once')

        count = hold('重新檢查庫存，這次會中斷。')
        pending = ['整理缺貨清單。 LAB_FIRST', '再列出補貨順序。 LAB_SECOND']
        act(pending[0])
        queued(pending[:1])
        act(pending[1])
        saved = queued(pending)
        act()
        expect(roles, 'interrupted')
        displayed(roles, 'idle', requests=count)
        assert queued(pending, paused=True) == saved
        snap('paused')
        assert len(server.prompts) == count and queued(pending, paused=True) == saved
        act(resume=True)
        roles.extend(['user', 'user'])
        turns = expect(roles)
        displayed(roles, requests=count + 2)
        queued([])
        assert [turn['uuid'] for turn in turns[-2:]] == [q['uuid'] for q in saved]
        assert [turn['text'] for turn in turns[-2:]] == pending
        assert all(turn['status'] == 'done' for turn in turns[-2:])
        assert 'LAB_FIRST' in server.prompts[count] and 'LAB_SECOND' in server.prompts[count + 1]
        assert not any('LAB_DISCARD' in p or 'LAB_BLOCKED_QUEUE' in p for p in server.prompts)
        print('PASS interrupted queue held until explicit resume, then FIFO once per item')

    def remote_checks():
        roles = ['user']
        act('請確認遠端的測試結果。\n同一個工作目錄就好。 LAB_REMOTE')
        result = expect(roles)
        displayed(roles)
        assert 'ACK_LAB_REMOTE' in result[0]['answer']
        assert '同一個工作目錄' in server.prompts[-1]
        assert not list((home / 'data/timeline-terminal-chat').glob('sdk-out-*'))
        snap('remote')
        roles.append('user')
        act('再跑一次。 LAB_HOLD')
        expect(roles, 'running')
        displayed(roles, 'working')
        act('稍後再確認。 LAB_NEXT')
        pending = wait(lambda: read(snapshot).get('queue'), 'remote queue')
        wait(lambda: view().get('queue'), 'remote queue display')
        act()
        expect(roles, 'interrupted')
        wait(lambda: view().get('paused'), 'paused remote queue')
        assert len(server.prompts) == 2
        snap('remote-paused')
        # An optional private transport may drop its SSH tunnel without
        # removing the machine or the worker. Do not reselect the tab.
        if getattr(c, 'outage', None):
            c.outage()
            def reconnected():
                run('shot', out / 'sdk-reconnecting.png')
                v = view()
                return v.get('ready') and v.get('paused') and v.get('address') == t and v.get('queue') == [pending[0]['uuid']]
            wait(reconnected, 'the same selected remote worker after network loss', 50)
            assert read(home / 'shared.json')['threads.chat'][tab] == t
            assert read(snapshot)['session'] == session and len(server.prompts) == 2
            print('PASS remote reconnect preserved the selected tab and the paused queue')
        act(resume=True)
        roles.append('user')
        turns = expect(roles)
        displayed(roles)
        assert turns[-1]['uuid'] == pending[0]['uuid'] and 'ACK_LAB_NEXT' in turns[-1]['answer']
        snap('remote-resumed')
        assert len(server.prompts) == 3
        print('PASS remote App route, send, queue, stop and explicit resume')
        c.call('run', '--on', machine, '--bg', '--name', 'peer-review', '--no-notify', '--cwd', c.root, '--',
               c.hc, 'send', t.split('/')[-1], '遠端出貨檢查已完成。 LAB_CHECKED')
        roles.append('peer')
        turns = expect(roles)
        displayed(roles)
        assert 'NON-USER SOURCE' in server.prompts[-1]
        assert turns[-1]['role'] == 'peer' and 'ACK_LAB_CHECKED' in turns[-1]['answer']
        snap('remote-peer')
        print('PASS HC input from another remote terminal is a separate peer row')
        if remote_stress:
            for index in range(15):
                time.sleep([.1,.5,1,3,5][index%5])
                prompt = f'確認第 {index+1} 則。 LAB_MORE'
                roles.append('user')
                act(prompt)
                last = expect(roles)[-1]
                displayed(roles)
                assert last['text'] == prompt and last['answer'] == 'ACK_LAB_MORE'
            print('PASS 15 follow-ups with varied idle intervals, one request per turn')

    def new_lead(extra):
        nonlocal space, tab, t, snapshot, pid
        lead = picker.start(do, run, snap, extra) if launcher else do(
                  'space.new', folder=str(c.root), name='Timeline Research', tab='Claude SDK', focus=False,
                  argv=[c.node, str(HERE / 'archive-fixture.mjs'), str(worker_home)] if archive else
                       [c.node, str(HERE / 'alpha.mjs'), '--offline', '--app-home', str(worker_home)] +
                       (['--files'] if files else []) + (['--shell'] if shell else []) + extra,
                  **({'machine': machine} if machine else {}))
        space, tab, t = lead['space'], lead['tab'], lead['terminal']
        print('Created',space,tab,t,flush=True)
        if machine:
            assert t.startswith(machine+'/') and tab.startswith(machine+'/')
        c.terms.append(t)
        do('space.select', id=space)
        do('tab.select', id=tab)
        do('layout.hide', id='panel')
        if cli:
            from cli_proof import trust_fixture
            time.sleep(3)
            trust_fixture(c,t,getattr(c,'remote_fixture',None))
            try:
                pid = wait(lambda:c.get(t).get('labels',{}).get('timeline.pid'),'CLI worker label')
                snapshot = worker_home / 'data' / 'timeline-terminal-chat' / 'sdk' / f"{t.split('/')[-1]}-{pid}.json"
                select()
                wait(lambda:read(snapshot).get('locked') is False and view().get('ready') and not view().get('panel'), 'native ready',24)
            except Exception:
                print('CLI',c.read(t)[-460:],view(),run('status').get('errors'))
                snap('cli-error')
                raise
            return
        c.await_output(t, 'READY')
        bare = t.split('/')[-1]
        def node_terminal():
            result = c.get(t)
            fg = result.get('foreground', {})
            if fg.get('name', '').lower() in ('node.exe', 'node') and fg.get('pid'):
                f = worker_home / 'data' / 'timeline-terminal-chat' / 'sdk' / f"{bare}-{fg['pid']}.json"
                if read(f).get('session'):
                    return result
        terminal = wait(node_terminal, 'Core recognized the SDK foreground')
        pid = terminal['foreground']['pid']
        assert terminal['status']['app'] == ('timeline-sdk-remote' if machine else 'timeline-sdk')
        snapshot = worker_home / 'data' / 'timeline-terminal-chat' / 'sdk' / f'{bare}-{pid}.json'
        print('SDK', t, 'foreground', pid, 'shell', terminal['pid'], 'session', read(snapshot)['session'])
        select()

    try:
        launch()
        assert run('ls').get('spaces') == []
        tab = t = snapshot = pid = None
        transport = ['--remote-text'] if machine else []
        if cli or full:
            new_lead([])
            from cli_desktop import verify
            verify(c,t,machine,read,view,act,snap,wait,displayed,snapshot,cli,do,lambda:run("shot",out/"sdk-loading.png"),server,chart)
            return
        if interop:
            from alpha_interop import cli_turn, messages
            first = '請檢查出貨紀錄，整理測試結果。 RESUME_PROOF_SOURCE LAB_STREAM'
            native = cli_turn(c, first)
            assert server.context_checks == [1]
            assert not (home / 'data/timeline-terminal-chat/sdk-history' / (native + '.json')).exists()
            new_lead(['--resume', native])
            displayed(['user'], 'idle')
            start = read(snapshot)
            assert start['nativeId'] == native and start['turns'][0]['restored']
            assert first in start['turns'][0]['text'] and '訂單只建立一次' in start['turns'][0]['answer']
            assert not start['queue'] and not start.get('approval') and server.context_checks == [1]
            snap('native-history')
            followup = '接續終端的工作，確認這一筆。 LAB_FOLLOWUP'
            act(followup)
            expect(['user','user'])
            displayed(['user','user'])
            assert server.context_checks == [1, 1]
            snap('native-followup')
            do('space.close', id=space, confirmed=True)
            space = None
            wait(lambda: not run('ls').get('spaces'), 'old space closed')
            third = '另一個分頁已驗收完成。 LAB_THIRD'
            cli_turn(c, third, native)
            new_lead(['--resume', native])
            displayed(['user','user','user'], 'idle')
            latest = read(snapshot)
            assert latest['nativeId'] == native and latest['session'] != start['session']
            assert [r['text'] for r in latest['turns']] == [first, followup, third]
            assert server.context_checks == [1, 1, 1]
            assert len(messages(c,native)) >= 6
            snap('native-updated')
            print('PASS App picker CLI → Timeline → CLI → Timeline without replay or stale cache')
            return
        if develop:
            new_lead(['--develop','--save','--project-settings'])
            return development_checks()
        new_lead(transport + (['--save'] if history else ['--allow-peers'] if machine else []))
        if archive:
            wait(lambda: len(view().get('rows', [])) == 2084, 'all 1042 turns')
            assert view()['older'] > 0
            def rendered(search):
                # The private window is hidden. Request a native frame even
                # when the compositor isn't refreshing it on the monitor.
                run('shot', out / 'sdk-loading.png')
                state = view()
                mounted = state.get('painted') or {}
                if mounted.get('search') is not search:
                    return False
                if search:
                    return state.get('hits') == 1 and mounted.get('first') == 1
                return state.get('hits') is None and mounted.get('last') == 1042
            wait(lambda: rendered(False), 'initial archive tail')
            for attempt in range(4):
                act(find='免運門檻')
                wait(lambda: rendered(True), 'unique archived match on the first page')
                if attempt == 3:
                    time.sleep(6)
                    snap('archive')
                act(find='')
                wait(lambda: rendered(False), 'closed search and rendered the final page')
            time.sleep(.7)
            snap('return')
            assert not server.prompts
            print('PASS archived search and close with 1,042 turns and zero requests')
            return
        session = read(snapshot)['session']
        assert not server.prompts, 'Opening Timeline issued a model request'
        if machine and not history:
            return remote_checks()
        if history:
            if machine:
                act('請記得遠端倉庫的出貨檢查結果。 RESUME_PROOF_SOURCE LAB_ORIGINAL')
            else:
                graph = chart(1)
                act('請記住這次檢查的是出貨流程。 [Image 1] LAB_ORIGINAL', inline=[str(graph)])
            original = expect(['user'])
            displayed(['user'])
            saved = read(snapshot)
            native = saved['nativeId']
            if machine:
                assert not (home / 'data/timeline-terminal-chat/sdk-history' / (native+'.json')).exists()
                assert (worker_home / 'data/timeline-terminal-chat/sdk-history' / (native+'.json')).is_file()
            do('space.close', id=space, confirmed=True)
            space = None
            wait(lambda: not run('ls').get('spaces'), 'old space closed')
            new_lead(transport + ['--resume',native])
            assert session != read(snapshot)['session'] and read(snapshot)['nativeId'] == native
            restored = expect(['user'])
            assert restored[0]['uuid'] == original[0]['uuid']
            if machine:
                assert saved['remoteKey'] != read(snapshot)['remoteKey']
            else:
                assert restored[0]['images'] == original[0]['images']
                assert Path(restored[0]['images'][0]).read_bytes() == graph.read_bytes()
            displayed(['user'], 'idle')
            act('接續剛才的流程，確認最後一項。 LAB_FOLLOWUP')
            expect(['user','user'])
            displayed(['user','user'])
            if machine:
                assert server.context_checks[-1] == 1
            if launcher:
                assert len(server.prompts) == 2, 'A launch or restore triggered an extra request'
            snap('remote-restored' if machine else 'restored')
            print('PASS restored in a new App tab, no replay, one explicit follow-up')
            return

        marker = 'SYNTHETIC_FILE_MARKER_03190'
        (server.project / 'proof.md').write_text(marker, encoding='utf8')
        text = '請摘錄物流模組的測試結果。\n只要回傳驗證碼。 @proof.md LAB_CHECK'
        roles = ['user', 'user']
        for n in (1, 2):
            act(text)
            turns = expect(roles[:n])
            displayed(roles[:n])
            assert turns[-1]['text'] == text and 'ACK_LAB_CHECK' in turns[-1]['answer']
            assert 'NON-USER SOURCE' not in server.prompts[-1]
            assert '@proof.md' in server.prompts[-1] and marker not in server.prompts[-1]
        print('PASS multiline and two identical prompts with independent receipts')

        # Exercise a second real Core terminal, not a synthetic "peer" row from the harness.
        c.call('run', '--bg', '--name', 'review', '--cwd', c.root, '--no-notify', '--parent', t, '--',
               c.hc, 'send', t, '單元測試已通過。 LAB_REVIEW')
        roles.append('peer')
        turns = expect(roles)
        displayed(roles)
        assert 'ACK_LAB_REVIEW' in turns[-1]['answer'] and 'NON-USER SOURCE' in server.prompts[-1]
        snap('conversation')
        do('threads-header.chat')
        wait(lambda: not read(home / 'shared.json').get('threads.chat', {}).get(tab), 'terminal view')
        snap('terminal')
        select()
        displayed(roles)
        print('PASS peer is not You, Timeline ↔ terminal generated no requests')

        roles.append('user')
        act('再跑一次，測試中斷。 LAB_WAIT')
        expect(roles, 'running')
        displayed(roles, 'working')
        snap('working')
        act()
        expect(roles, 'interrupted')
        displayed(roles, 'idle')
        snap('interrupted')
        print('PASS interrupted the matching turn, no implicit resend')

        roles.append('user')
        act('確認視窗關閉後，背景仍能收到結果。 LAB_DELAY')
        expect(roles, 'running')
        close()
        expect(roles)
        assert c.get(t)['foreground']['pid'] == pid
        assert len(server.prompts) == len(roles)
        launch()
        select()
        displayed(roles)
        snap('reopened')
        assert read(snapshot)['session'] == session and len(server.prompts) == len(roles)
        print('PASS reopened same live SDK process and session with no replay')

        act('接續前一個測試。 LAB_CONTINUE')
        roles.append('user')
        turns = expect(roles)
        displayed(roles)
        assert 'ACK_LAB_CONTINUE' in turns[-1]['answer']
        snap('continued')
        assert len(server.prompts) == len(roles)
        print('PASS', len(roles), 'explicit turns,', len(server.prompts), 'loopback Messages requests')
        # A companion that exits should not silently spend another model turn.
        c.send(t, '<hc>t5 review exited (exit 0). Last lines: OK. Read: hc read t5</hc>', False)
        c.await_output(t, 'Notice')
        assert len(server.prompts) == len(roles)
        print('PASS terminal lifecycle notice is not a prompt')

        act('送出後立刻停止 LAB_WAIT', escape=True)
        wait(lambda: view().get('draft') == '送出後立刻停止 LAB_WAIT', 'unsent draft recovered')
        time.sleep(.9)
        assert len(read(snapshot)['turns']) == len(roles) == len(server.prompts)
        print('PASS immediate Escape before dispatch restores the draft, no request')
        before = len(server.prompts)
        act('整理測試結果，給一個簡短的斷言。 LAB_STREAM')
        roles.append('user')
        wait(lambda: view().get('status') == 'working' and view().get('rows', [])[-1:] == ['reply'],
             'partial reply during generation')
        snap('streaming')
        turns = expect(roles)
        assert turns[-1]['answer'].count('物流模組') == 1 and 'assert.equal' in turns[-1]['answer']
        wait(lambda: view().get('status') == 'done', 'stream completion')
        snap('streamed')
        assert len(server.prompts) == before + 1
        print('PASS partial then final Markdown, one request, no duplicate text')
        if files:
            file_checks()
        if files or queue:
            queue_checks()
        picture_checks()
    except Exception:
        last = view()
        print('Last Timeline state:', {**last, 'rows': len(last.get('rows', []))})
        if space and t:
            print('Terminal:', c.read(t)[-650:])
        if proc and proc.poll() is None:
            print('App errors:', str(run('status', optional=True).get('errors'))[:500])
            if hidden(proc.pid):
                run('shot', out / 'sdk-diagnostic.png', optional=True)
        raise
    finally:
        try:
            if space and proc.poll() is None:
                do('space.close', id=space, confirmed=True)
        finally:
            close()


def remote_proof(client, remote_session, disconnect, reconnect, *, history=False, remote_stress=False, cli=False, full=False):
    assert client.env['HC_SESSION'].startswith('tslab') and remote_session.startswith('tslab')
    assert client.env['HC_SESSION'] != remote_session and client.root.name.startswith(remote_session+'-')
    output = Path(os.environ['LAB_PROOF']).resolve()
    assert not output.is_relative_to(HERE.parents[1])
    output.mkdir(parents=True, exist_ok=True)
    ct.windll.user32.SetProcessDPIAware()
    with fixture(client) as model:
        if cli or full:
            from cli_proof import setup
            from copy import copy
            client.remote_fixture = remote_session
            host = copy(client)
            host.session = remote_session
            host.env = dict(client.env, HC_SESSION=remote_session, HERDR_APP_HOME=str(client.root/'HERDR_APP_HOME'))
            setup(host)
        exercise(client, model, output, machine='rtpeer', history=history, remote_stress=remote_stress,
                 launcher=cli or full, cli=cli, full=full)


if __name__ == '__main__':
    if os.name != 'nt' or not os.getenv('LAB_PROOF') or not __debug__:
        raise SystemExit('Use Windows, enable assertions and point LAB_PROOF outside the checkout')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cli', action='store_true', help='Start an interactive Claude Code tab via New tab')
    parser.add_argument('--remote-full', action='store_true', help='Start the remote SDK via New tab and review tools')
    parser.add_argument('--interop', action='store_true', help='Resume a native CLI session through the App twice')
    parser.add_argument('--archive', action='store_true', help='Search a synthetic conversation with 1,042 turns')
    parser.add_argument('--develop', action='store_true', help='Review local tools, questions and immediate steering')
    parser.add_argument('--shell', action='store_true', help='Include local command review in the file proof')
    parser.add_argument('--files', action='store_true', help='Also check file approvals and message queue')
    parser.add_argument('--queue', action='store_true', help='Also check the message queue without enabling tools')
    parser.add_argument('--remote', action='store_true', help='Test the remote text route through two private Core servers')
    parser.add_argument('--history', action='store_true', help='Reopen a saved SDK session in another tab')
    parser.add_argument('--launcher', action='store_true', help='Use the local New tab SDK picker for the history test')
    parser.add_argument('--remote-stress', action='store_true', help='Send 15 follow-ups after the remote queue checks')
    args = parser.parse_args()
    if args.cli or args.remote_full:
        if sum(vars(args).values()) != 1 + int(args.remote) or (args.remote_full and args.cli):
            parser.error('Use --cli alone, --cli --remote or --remote-full')
        if args.remote or args.remote_full:
            from alpha_remote import pipe_test
            pipe_test(lambda *pair:remote_proof(*pair,cli=args.cli,full=args.remote_full))
            raise SystemExit(0)
    if args.interop:
        if sum(vars(args).values()) > 1:
            parser.error('Run --interop separately')
        args.launcher = True
    if args.archive and sum(vars(args).values()) > 1:
        parser.error('Run --archive separately')
    if args.launcher:
        if args.remote:
            parser.error('The SDK launcher is local only')
        args.history = True
    if args.develop and (args.history or args.remote or args.queue or args.files or args.shell):
        parser.error('Run --develop separately')
    if args.remote_stress and (not args.remote or args.history):
        parser.error('Use --remote-stress with --remote and without --history')
    if args.remote or args.history:
        if args.files or args.shell or args.queue:
            parser.error('Run remote or session history separately from the other checks')
        if args.remote:
            from alpha_remote import pipe_test
            pipe_test(lambda *pair: remote_proof(*pair,history=args.history,remote_stress=args.remote_stress))
            raise SystemExit(0)
    output = Path(os.environ['LAB_PROOF']).resolve()
    if output.is_relative_to(HERE.parents[1]):
        raise SystemExit('Keep screenshots outside the checkout')
    output.mkdir(parents=True, exist_ok=True)
    ct.windll.user32.SetProcessDPIAware()
    with guard_settings(), Core() as core, fixture(core) as provider:
        exercise(core, provider, output, files=args.files or args.shell, queue=args.queue, shell=args.shell, history=args.history, develop=args.develop, launcher=args.launcher or args.cli, archive=args.archive, interop=args.interop, cli=args.cli)
