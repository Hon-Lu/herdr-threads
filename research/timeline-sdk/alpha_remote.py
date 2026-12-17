"""Transport assertions for a private, loopback-only Herdr machine pair on one test host.
The harness must provide a disposable Core client and disconnect/reconnect callbacks.
No live agent, personal machine alias or OS user SSH configuration is required.
"""
import concurrent.futures
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
import time
from uuid import uuid4
from fixture import fixture
from sandbox import HERE


def exercise(client, remote_session, disconnect, reconnect):
    assert __debug__ and client.env['HC_SESSION'].startswith('tslab') and remote_session.startswith('tslab')
    assert client.env['HC_SESSION'] != remote_session and client.root.name.startswith(remote_session+'-')
    machine = 'rtpeer'
    home = client.root / 'HERDR_APP_HOME'
    base = home / 'data/timeline-terminal-chat/sdk'
    app = Path(tempfile.mkdtemp(prefix='tslab-sdk-ui-',dir=client.root.parent))
    data = app/'data'/'timeline-terminal-chat'
    data.mkdir(parents=True)
    source = HERE.parents[1]/'threads'/'mods'/'timeline-terminal-chat'
    mod = app/'mods'/source.name
    shutil.copytree(source,mod)
    route = dict(home=home.as_posix(),receiver=(HERE/'ssh-deliver.mjs').as_posix(),
                 node=Path(client.node).as_posix())
    (data/'sdk-remotes.json').write_text(json.dumps({machine:route}),encoding='utf8')
    with fixture(client) as model:
        result = client.call('run','--on',machine,'--bg','--cwd',client.root,'--name','sdk-remote',
                             '--',client.node,HERE/'alpha.mjs','--offline','--remote-text','--app-home',home)
        address = json.loads(result.stdout)['address'].split('/')[-1]
        target = machine+'/'+address
        def fetch(file,check=True):
            return client.call('file','read','--on',machine,file,check=check,timeout=6)

        def wait(predicate, seconds=15):
            end = time.monotonic()+seconds
            while time.monotonic()<end:
                result = fetch(snapshot,False)
                if result.returncode == 0:
                    value = json.loads(result.stdout)
                    assert value['address']==address and value['pid']==pid and value['session']==session
                    if predicate(value):
                        return value
                time.sleep(.12)
            raise AssertionError('Timed out waiting for a remote SDK snapshot')

        def command(state, action, **fields):
            return dict(type=action,session=session,pid=pid,address=address,sequence=state['sequence']+1,
                        at=int(time.time()*1000),id=str(uuid4())) | fields

        def stage(req):
            # Use a local disposable installation of the exact relay launched by Timeline.
            ticket = data / f"sdk-out-{req['id']}.json"
            ticket.write_text(json.dumps(dict(machine=machine,address=target,route=route,
                                              key=state['remoteKey'],req=req),ensure_ascii=False),encoding='utf8')
            try:
                result = subprocess.run([client.node,mod/'providers'/'sdk-relay.mjs',req['id']],
                                        cwd=app,env=client.env,capture_output=True,text=True,encoding='utf8',
                                        timeout=12,creationflags=subprocess.CREATE_NO_WINDOW)
                assert not ticket.exists(), 'Relay left a local draft behind'
                return result
            finally:
                ticket.unlink(missing_ok=True)

        def accepted(state, req):
            return any(r['sequence']==req['sequence'] and r['id']==req['id'] and r['accepted'] for r in state['receipts'])

        try:
            client.await_output(target,'READY')
            pid = client.get(target)['foreground']['pid']
            stem = base/f'{address}-{pid}'
            snapshot = stem.with_suffix('.json')
            session = json.loads(fetch(stem.with_suffix('.head')).stdout)['session']
            state = wait(lambda s:s['state']=='idle')
            assert not model.prompts
            client.call('send',target,'LAB_UNINVITED')
            client.await_output(target,'peer input disabled')
            assert not model.prompts
            print('PASS a remote peer cannot trigger a turn by default')
            bad = command(state,'decide',uuid=str(uuid4()),allow=True)
            assert stage(bad).returncode != 0
            assert stage(command(state,'send',text='LAB_STALE',at=1)).returncode != 0
            delayed = command(state,'send',text='測試遠端回條 🌏\n第二行 LAB_DELAY')
            sent = stage(delayed)
            assert sent.returncode==0, sent.stderr[:240]
            # Disconnect after staging, before reading acceptance. No local snapshot fallback.
            disconnect()
            assert fetch(snapshot,False).returncode!=0
            time.sleep(2.7)
            reconnect()
            state = wait(lambda s:accepted(s,delayed) and s['state']=='done')
            assert state['turns'][-1]['text']==delayed['text'] and state['turns'][-1]['answer']=='ACK_LAB_DELAY'
            assert stage(delayed).returncode!=0 and len(model.prompts)==1
            print('PASS lost acknowledgement, recovered matching receipt after reconnect, no redelivery')

            candidates = [command(state,'send',text='同一個訊息 LAB_HOLD') for _ in range(2)]
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                results=list(pool.map(stage,candidates))
            assert any(r.returncode==0 for r in results)
            active = wait(lambda s:s['state']=='working')
            assert sum(accepted(active,r) for r in candidates)==1
            current = active['turns'][-1]['uuid']
            queued = command(active,'queue',uuid=current,text='待確認後執行 LAB_REMOTE')
            assert stage(queued).returncode==0
            waiting = wait(lambda s:accepted(s,queued))
            assert len(waiting['queue'])==1
            stop = command(waiting,'stop',uuid=current)
            assert stage(stop).returncode==0
            paused = wait(lambda s:s['state']=='idle' and s['queuePaused'])
            assert len(model.prompts)==2 and paused['turns'][-1]['status']=='interrupted'
            print('PASS simultaneous senders, one accepted turn, scoped Stop leaves the queued item paused')
            disconnect()
            time.sleep(.5)
            reconnect()
            after = wait(lambda s:s['queuePaused'])
            assert after['queue']==paused['queue'] and len(model.prompts)==2
            resume = command(after,'resume',uuid=after['queue'][0]['uuid'])
            assert stage(resume).returncode==0
            final = wait(lambda s:accepted(s,resume) and s['state']=='done')
            assert final['turns'][-1]['answer']=='ACK_LAB_REMOTE' and not final['queue']
            assert len(final['turns'])==len(model.prompts)==3
            print('PASS second reconnect preserved pause. Explicit resume completed one turn. Total requests 3')
        finally:
            client.call('kill',target,check=False)
            client.call('rm',target,check=False)


def direct_bridge(session, remote_root, protocol):
    # Reproducible pipe transport for two private Core sessions. Ignore the
    # invoking machine's shell command, connect only to this local fixture.
    import re
    from sandbox import binary
    root = Path(remote_root)
    if not (root.is_absolute() and re.fullmatch('tslab[a-f0-9]{11}', session) and
            root.name.startswith(session+'-') and session in protocol and
            re.fullmatch('tslab[a-f0-9]{11}',os.getenv('HC_SESSION',''))):
        raise ValueError('Expected a private loopback session')
    env = dict(os.environ,HC_SESSION=session)
    for key in ['HC_SOCKET','HC_TERMINAL_ID','SSH_AUTH_SOCK','SSH_AGENT_PID']:
        env.pop(key,None)
    for key in ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP','XDG_CONFIG_HOME',
                'XDG_RUNTIME_DIR','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME']:
        env[key]=str(root/key)
    return subprocess.call([binary('hc'),'connect','--session',session],cwd=root,env=env)


def pipe_test(run=exercise, *, transport=None, with_server=False):
    import sys
    from contextlib import nullcontext
    from sandbox import Core, guard_settings
    with (guard_settings(), Core() as client, Core() as server,
          (transport(client, server) if transport else nullcontext()) as connection):
        via = connection or f'"{sys.executable}" -B "{HERE / "alpha_remote.py"}" --bridge {server.session} "{server.root}"'
        def disconnect():
            client.call('machine','rm','rtpeer')
        def reconnect():
            # The App deliberately excludes temporary aliases. Both config roots belong to this private Core.
            assert Path(client.env['XDG_CONFIG_HOME']).parent == local
            client.call('machine','add','--name','rtpeer',*(['--temp'] if run is exercise else []),
                        '--session',server.session,'--via',via)
            time.sleep(.6)
        local = client.root
        reconnect()
        try:
            # Keep the local env and the remote terminal's project separate.
            client.root=server.root
            run(client,server.session,disconnect,reconnect,**({'server':server} if with_server else {}))
        finally:
            client.root=local
            client.call('machine','rm','rtpeer',check=False)


if __name__ == '__main__':
    import sys
    if os.name!='nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    if sys.argv[1:2] == ['--bridge']:
        raise SystemExit(direct_bridge(*sys.argv[2:]))
    pipe_test()
