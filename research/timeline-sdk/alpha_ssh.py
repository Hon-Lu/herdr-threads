"""Temporary localhost SSH pair for the offline Herdr transport checks.

No account login, shell, forwarding, user SSH config or sshd service. The only
operation for the one generated public key is a private hc connect subprocess.
"""
import argparse
import contextlib
import json
import logging
import os
import socket
import subprocess
import threading
import time

import paramiko

from alpha_remote import pipe_test
from alpha_remote_full import Remote, exercise
from fixture import fixture
from sandbox import binary, FLAGS


class Endpoint(paramiko.ServerInterface):
    def __init__(self, key, session):
        self.key = key
        self.session = session
        self.ready = threading.Event()

    def get_allowed_auths(self, username):
        return 'publickey'

    def check_auth_publickey(self, username, key):
        if username=='lab' and key==self.key:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_channel_request(self, kind, chanid):
        if kind=='session' and chanid==0:
            return paramiko.OPEN_SUCCEEDED
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_exec_request(self, channel, command):
        if self.session.encode('ascii') not in command or b'connect' not in command:
            return False
        self.ready.set()
        return True


def pipe(server, channel):
    # Never run the client's shell line. Fix the executable, arguments,
    # environment and cwd to the temporary Core created for this test.
    p = subprocess.Popen([server.hc,'connect','--session',server.session],env=server.env,cwd=server.root,
                         stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=FLAGS)
    def output():
        try:
            while chunk := p.stdout.read1(65536):
                channel.sendall(chunk)
        except (EOFError,OSError):
            pass
        finally:
            channel.close()

    pump = threading.Thread(target=output,daemon=True)
    pump.start()
    try:
        while chunk := channel.recv(65536):
            p.stdin.write(chunk)
            p.stdin.flush()
    finally:
        with contextlib.suppress(OSError):
            p.stdin.close()
        if p.poll() is None:
            p.terminate()
        p.wait(timeout=3)
        pump.join(timeout=3)
        p.stdout.close()


@contextlib.contextmanager
def loopback(client, server):
    assert server.session.startswith('tslab') and server.root.name.startswith(server.session+'-')
    assert client.session.startswith('tslab') and client.root.name.startswith(client.session+'-')
    identity = client.root/'client-key'
    known = client.root/'known-hosts'
    host = paramiko.RSAKey.generate(2048)
    peer = paramiko.RSAKey.generate(2048)
    accepted = []
    closing = threading.Event()
    # Removing the test machine deliberately tears down its OpenSSH pipe.
    # Keep other errors and failures visible.
    logger = logging.getLogger('timeline.test.'+server.session)
    logger.addFilter(lambda entry:not entry.getMessage().endswith('(10054)'))
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0))
        listener.settimeout(.25)
        listener.listen(2)
        port = listener.getsockname()[1]
        # A scratch volume may grant inherited read access to other Windows
        # users. Restrict these two new, empty files before writing any key.
        user = os.environ['USERDOMAIN']+'\\'+os.environ['USERNAME']
        for f in [identity,known]:
            f.touch(exist_ok=False)
            subprocess.run([binary('icacls'),str(f),'/inheritance:r','/grant:r',user+':F'],
                           check=True,capture_output=True,creationflags=FLAGS)
        known.write_text(f'[127.0.0.1]:{port} {host.get_name()} {host.get_base64()}\n',encoding='ascii')
        def serve():
            while not closing.is_set():
                try:
                    conn,_ = listener.accept()
                except TimeoutError:
                    continue
                with conn, paramiko.Transport(conn) as link:
                    link.set_log_channel(logger.name)
                    link.add_server_key(host)
                    endpoint = Endpoint(peer,server.session)
                    try:
                        link.start_server(server=endpoint)
                        chan = link.accept(timeout=5)
                        if chan and endpoint.ready.wait(5):
                            accepted.append(True)
                            pipe(server,chan)
                    except (EOFError,OSError,paramiko.SSHException) as err:
                        if not closing.is_set():
                            print('SSH transport closed:',type(err).__name__)
        worker = threading.Thread(target=serve,daemon=True)
        worker.start()
        try:
            peer.write_private_key_file(str(identity))
            via = subprocess.list2cmdline([binary('ssh'),'-F','none','-T','-o','BatchMode=yes',
                '-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','StrictHostKeyChecking=yes',
                '-o','GlobalKnownHostsFile=none','-o','UserKnownHostsFile='+known.as_posix(),
                '-i',str(identity),'-p',str(port),'lab@127.0.0.1'])
            yield via
            assert accepted
            print('PASS authenticated SSH connections to the same private Core:',len(accepted))
        finally:
            closing.set()
            identity.unlink(missing_ok=True)
            known.unlink(missing_ok=True)
            worker.join(timeout=6)


def exercise_cli(c, remote_session, disconnect, reconnect, *, server):
    from cli_proof import setup, trust_fixture
    from alpha_failover import await_value
    assert server.session==remote_session and c.session!=server.session and c.root==server.root
    with fixture(server) as service:
        launcher = setup(server)
        view = Remote(c,service)
        view.route['receiver'] = launcher.with_name('ssh-deliver.mjs').as_posix()
        (view.local/'sdk-remotes.json').write_text(json.dumps({view.machine:view.route}),encoding='utf8')
        try:
            probe = c.call('exec','--on',view.machine,'--cwd',c.root,'--',c.node,launcher,'--probe','--remote')
            metadata = json.loads(probe.stdout)
            assert metadata['fixture']
            result = c.call('run','--on',view.machine,'--bg','--cwd',c.root,
                            '--',c.node,launcher,'--run',metadata['key'],'--remote','--cli')
            view.address = json.loads(result.stdout)['address'].split('/')[-1]
            view.target = view.machine+'/'+view.address
            time.sleep(2)
            trust_fixture(server,view.address)
            labels = await_value(lambda:c.get(view.target).get('labels',{}).get('timeline.pid'),'native worker',20)
            view.pid = int(labels)
            view.snapshot = view.base/f'{view.address}-{view.pid}.json'
            view.session = view.read()['session']
            s = view.wait(lambda s:not s.get('locked') and not s.get('nativeWait'))
            assert s['remoteV2'] and s['remoteText'] and s['harness']=='cli' and s['offline']
            assert not service.prompts
            view.send('send',text='LAB_BLOCK')
            card = view.wait(lambda s:s.get('nativeWait'))['turns'][-1]
            assert card['tools'][0]['name']=='Write'
            await_value(lambda:'must-not-exist.txt' in c.read(view.target),'native file card')
            disconnect()
            reconnect()
            assert view.read()['nativeWait'] and 'must-not-exist.txt' in c.read(view.target)
            view.send('queue',text='LAB_QUEUED',uuid=card['uuid'])
            c.call('keys',view.target,'esc')
            state = view.wait(lambda s:not s.get('nativeWait'))
            if state.get('queuePaused'):
                view.send('resume',uuid=state['queue'][0]['uuid'])
            done = view.wait(lambda s:s['state']=='done' and s['turns'][-1]['answer']=='ACK_LAB_QUEUED')
            assert not (service.project/'must-not-exist.txt').exists() and len(done['turns'])==2
            print('PASS remote native launch, real permission prompt after reconnect, Esc refusal, queue')
            c.call('send',view.target,'LAB_FROM_TERMINAL')
            sent = view.wait(lambda s:s['state']=='done' and s['turns'][-1]['answer']=='ACK_LAB_FROM_TERMINAL')
            assert sent['turns'][-1]['text']=='LAB_FROM_TERMINAL'
            view.send('send',text='/lab-ship')
            done = view.wait(lambda s:s['state']=='done' and s['turns'][-1]['answer']=='ACK_LAB_SKILL_NATIVE')
            assert len(done['turns'])==4
            print('PASS direct terminal input and desktop skill share one native CLI over SSH')
            from cli_pictures_proof import remote_photo
            remote_photo(view)
        finally:
            view.close()


if __name__=='__main__':
    if os.name!='nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    parser = argparse.ArgumentParser()
    parser.add_argument('--cli',action='store_true',help='Test Claude Code with the native Mod')
    parser.add_argument('--app',action='store_true',help='Capture the hidden Herdr App in LAB_PROOF')
    args = parser.parse_args()
    if args.app:
        from alpha_proof import remote_proof
        pipe_test(lambda *pair:remote_proof(*pair,cli=args.cli,full=not args.cli),transport=loopback)
    else:
        pipe_test(exercise_cli if args.cli else exercise,transport=loopback,with_server=True)
