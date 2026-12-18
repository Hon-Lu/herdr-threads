"""Exercise explicit --remote over a paired Core, with the production relay and receiver."""
import base64
import json
from pathlib import Path
import random
import shutil
import struct
import subprocess
import tempfile
import time
from uuid import uuid4
import zlib

from alpha_remote import pipe_test
from fixture import fixture
from sandbox import HERE, FLAGS

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=')


def stress_photo(total=None):
    # A high-entropy PNG exercises the actual relay and Core stdin limits.
    def chunk(kind, value):
        return struct.pack('>I',len(value))+kind+value+struct.pack('>I',zlib.crc32(kind+value))
    rng = random.Random(17)
    data = b''.join(b'\x00'+rng.randbytes(640*3) for _ in range(600))
    body = b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',640,600,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(data))
    if total:
        # A private ancillary chunk pads a valid image to an exact edge case.
        body += chunk(b'laBs',rng.randbytes(total-len(body)-24))
    return body+chunk(b'IEND',b'')


class Remote:
    def __init__(self, c, server):
        self.c = c
        self.home = c.root / 'HERDR_APP_HOME'
        self.base = self.home / 'data/timeline-terminal-chat/sdk'
        self.machine = 'rtpeer'
        self.folder = Path(tempfile.mkdtemp(prefix='tslab-view-',dir=c.root.parent))
        self.local = self.folder/'data/timeline-terminal-chat'
        (self.local/'sdk').mkdir(parents=True)
        source = HERE.parents[1]/'threads/mods/timeline-terminal-chat'
        self.mod = self.folder/'mods'/source.name
        shutil.copytree(source,self.mod)
        self.route = dict(home=self.home.as_posix(), receiver=(HERE/'ssh-deliver.mjs').as_posix(),
                          node=Path(c.node).as_posix())
        (self.local/'sdk-remotes.json').write_text(json.dumps({self.machine:self.route}),encoding='utf8')
        self.server = server
        self.target = None

    def start(self, *opts):
        result = self.c.call('run','--on',self.machine,'--bg','--cwd',self.c.root,
                             '--',self.c.node,HERE/'alpha.mjs','--offline','--remote','--app-home',self.home,*opts)
        self.address = json.loads(result.stdout)['address'].split('/')[-1]
        self.target = self.machine+'/'+self.address
        self.c.await_output(self.target,'READY')
        self.pid = self.c.get(self.target)['foreground']['pid']
        self.snapshot = self.base/f'{self.address}-{self.pid}.json'
        self.session = self.read()['session']
        self.data = self.wait(lambda s:s['state']=='idle')
        assert self.data['remoteV2'] and self.data['remoteText'] and self.data['pictures']

    def close(self):
        if self.target:
            self.c.call('kill',self.target,check=False)
            self.c.call('rm',self.target,check=False)
            self.target = None

    def read(self):
        return json.loads(self.c.call('file','read','--on',self.machine,self.snapshot,timeout=8).stdout)

    def wait(self, condition, seconds=18):
        end = time.monotonic()+seconds
        while time.monotonic()<end:
            s = self.read()
            assert s['address']==self.address and s['session']==self.session and s['pid']==self.pid
            if condition(s):
                self.data = s
                return s
            time.sleep(.15)
        raise AssertionError((s['state'],s.get('receipt'),s.get('reason'),s['turns'][-1:][0].get('status') if s['turns'] else None))

    def request(self, op, **props):
        return dict(type=op,id=str(uuid4()),address=self.address,session=self.session,pid=self.pid,
                    at=int(time.time()*1000),sequence=self.data['sequence']+1,**props)

    def stage(self, r, picture=None):
        ticket = self.local/f"sdk-out-{r['id']}.json"
        profile = {key:self.data[key] for key in ('remoteV2','pictures','harness','pictureMode') if key in self.data}
        ticket.write_text(json.dumps(dict(machine=self.machine,address=self.target,route=self.route,
                                          key=self.data['remoteKey'],profile=profile,req=r)),encoding='utf8')
        photo = self.local/'sdk'/f"{r['session']}-{r['id']}-0.png"
        if picture:
            photo.write_bytes(picture)
        try:
            result = subprocess.run([self.c.node,self.mod/'providers/sdk-relay.mjs',r['id']],env=self.c.env,
                                    cwd=self.folder,timeout=14,capture_output=True,text=True,creationflags=FLAGS)
            assert not ticket.exists()
            return result
        finally:
            ticket.unlink(missing_ok=True)
            photo.unlink(missing_ok=True)

    def send(self, op, picture=None, accept=True, **props):
        req = self.request(op,**props)
        result = self.stage(req,picture)
        assert result.returncode==0, (op,result.stderr[:350])
        s = self.wait(lambda s:s['sequence']>=req['sequence'] and not s.get('configuring'))
        assert s['receipt']['accepted'] is accept and s['receipt']['id']==req['id'],s['receipt']
        return s

    def done(self):
        return self.wait(lambda s:s['state']=='done')

    def review(self, text, name):
        self.send('send',text=text)
        s = self.wait(lambda s:s['state']!='working')
        assert s['state']=='blocked' and s['approval']['name']==name,(name,s['turns'][-1])
        a = s['approval']
        return dict(uuid=a['turn'],approval=a['id'],toolId=a['toolId'])


def peer_roundtrip(view, server):
    from alpha_bidirectional import bound, RECEIVER, SENDER
    worker = view.address
    assert server.get(worker)['pid']==view.pid and view.data['offline']
    receiver = server.root/'receiver.mjs'
    receiver.write_text(bound(server,worker,worker,RECEIVER),encoding='utf8')
    other = json.loads(server.run('synthetic-receiver',server.node,receiver))['address']
    server.await_output(other,'PRIVATE_RECEIVER_'+server.session)
    relay = view.server.project/'relay.mjs'
    relay.write_text(bound(server,other,worker,SENDER),encoding='utf8')
    card = view.review('LAB_DEV_HC','Bash')
    assert view.data['approval']['input']['command']=='node relay.mjs'
    assert 'REPLIED_' not in server.read(other)
    view.send('decide',**card,allow=True)
    state = view.wait(lambda s:len(s['turns'])==2 and s['state'] in ('done','blocked'))
    first,reply = state['turns']
    assert first['role']=='user' and first['tools'][0]['status']=='ok'
    assert 'SENT_TO_PRIVATE_PEER' in first['tools'][0]['output']
    assert 'REPLIED_'+server.session in server.read(other)
    assert reply['role']=='peer' and 'LAB_DEV_TEST' in reply['text']
    assert reply['status']=='done' and reply['tools'][0]['status']=='denied'
    assert not state.get('approval') and not state['queue']
    print('PASS approved SDK command reached a host HC peer. Its reply could not run a tool or approve one.')


def exercise(c, remote_session, disconnect, reconnect, *, server):
    assert c.env['HC_SESSION'] != remote_session and c.root.name.startswith(remote_session+'-')
    assert server.session==remote_session and c.root==server.root
    with fixture(c) as service:
        view = Remote(c,service)
        p = service.project
        project = p/'shipping.md'
        p.mkdir(exist_ok=True)
        try:
            view.start('--develop','--save')
            session = view.data['nativeId']
            assert not service.prompts
            route_file = view.local/'sdk-remotes.json'
            original = route_file.read_bytes()
            try:
                changed = view.route|{'node':'C:/different/node.exe'}
                route_file.write_text(json.dumps({view.machine:changed}),encoding='utf8')
                ticket = view.request('send',text='[Image 1]',formats=['png'])
                assert view.stage(ticket,PNG).returncode==2
                assert view.read()['sequence']==0 and not service.prompts
            finally:
                route_file.write_bytes(original)
            print('PASS changed alias route rejected before Core received the image')
            for mode in ('plan','default'):
                result = view.send('configure',change={'mode':mode})
                assert result['controls']['mode']==mode and not result.get('controlError')
            card = view.review('LAB_FILE_WRITE','Write')
            assert not project.exists()
            view.send('decide',**(card|dict(approval=str(uuid4()))),allow=True,accept=False)
            assert not project.exists() and view.data['state']=='blocked'
            disconnect()
            assert not c.call('file','read','--on',view.machine,view.snapshot,check=False).returncode==0
            reconnect()
            assert view.read()['approval']['id']==card['approval']
            view.send('decide',**card,allow=True)
            assert view.done()['turns'][-1]['tools'][0]['status']=='ok'
            assert 'pending' in project.read_text()
            print('PASS remote mode change, stale approval refusal, reconnect and scoped Write')
            for tag,tool in [('LAB_FILE_READ','Read'),('LAB_FILE_EDIT','Edit'),('LAB_DEV_TEST','Bash')]:
                a = view.review(tag,tool)
                view.send('decide',**a,allow=True)
                op = view.done()['turns'][-1]['tools'][0]
                assert op['status']=='ok',op
            assert 'complete' in project.read_text()
            decline = view.review('LAB_FILE_DENY','Write')
            view.send('decide',**decline,allow=False)
            assert view.done()['turns'][-1]['tools'][0]['status']=='denied'
            assert not (p/'denied.md').exists()
            ask = view.review('LAB_DEV_ASK','AskUserQuestion')
            question = view.data['approval']['input']['questions'][0]
            view.send('decide',**ask,allow=True,answers={question['question']:question['options'][1]['label']})
            assert view.done()['turns'][-1]['tools'][0]['status']=='ok'
            print('PASS remote Read, Edit, Bash, declined Write and Chinese question')
            view.send('send',text='[Image 1]',formats=['png'],picture=PNG)
            image = view.done()['turns'][-1]
            assert len(image['images'])==1 and Path(image['images'][0]).read_bytes()==PNG
            assert Path(image['images'][0]).parent==view.base and str(view.local) not in service.prompts[-1]
            assert service.prompts[-1].count('"type": "image"')==1
            count = len(service.prompts)
            old = view.request('send',text='LAB_DUPLICATE')
            view.close()
            time.sleep(.5)
            view.start('--develop','--resume',session)
            assert view.data['nativeId']==session and len(service.prompts)==count
            assert view.data['turns'][-1]['images']==image['images']
            assert view.stage(old).returncode!=0 and len(service.prompts)==count
            print('PASS one photo, native session reopened with saved photo, stale packet rejected')
            for n in range(8):
                before = len(service.prompts)
                req = view.request('send',text=f'LAB_REMOTE_{n}')
                assert view.stage(req).returncode==0
                if n%2==0:
                    disconnect()
                    reconnect()
                final = view.wait(lambda s:s['state']=='done' and s['sequence']>=req['sequence'])
                assert final['receipt']['id']==req['id'] and final['receipt']['accepted']
                assert final['turns'][-1]['answer']=='ACK_'+req['text']
                assert view.stage(req).returncode!=0 and len(service.prompts)==before+1
            print('PASS eight acknowledged sends, four reconnects, no duplicates after explicit replay attempts')
            limit = 4*1024*1024
            full = stress_photo(limit)
            assert len(full)==limit
            held = view.send('send',text='LAB_HOLD')['receipt']['uuid']
            queued = view.send('queue',uuid=held,text='[Image 1] LAB_MUST_NOT_SEND',formats=['png'],picture=full)['queue'][0]
            file = Path(queued['images'][0])
            assert file.parent==view.base and file.read_bytes()==full
            removed = view.send('remove',uuid=queued['uuid'])
            assert not removed['queue'] and not file.exists()
            assert all('LAB_MUST_NOT_SEND' not in prompt for prompt in service.prompts)
            sent = view.send('steer',uuid=held,text='LAB_NEXT')
            result = view.done()
            assert [r['uuid'] for r in result['turns'][-2:]]==[held,sent['receipt']['uuid']]
            assert result['turns'][-1]['answer']=='ACK_LAB_NEXT' and not result.get('steering')
            print('PASS exact 4 MiB queued photo, removal cleans the unsent file, steering reaches Claude')
            large = stress_photo()
            assert len(large)>1024*1024
            view.send('send',text='[Image 1] LAB_PHOTO',formats=['png'],picture=large)
            final = view.done()['turns'][-1]
            assert len(final['images'])==1 and Path(final['images'][0]).read_bytes()==large
            assert final['answer']=='ACK_LAB_PHOTO'
            print('PASS large transfer through Core and agent receipt. PNG bytes:',len(large))
            view.close()
            view.start('--develop','--allow-peers')
            peer_roundtrip(view,server)
        finally:
            view.close()


if __name__=='__main__':
    if not __debug__:
        raise SystemExit('Assertions required')
    pipe_test(exercise,with_server=True)
