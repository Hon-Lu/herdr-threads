"""Live SDK, synthetic HTTP endpoint and private Core. No external credentials."""
import json
import time
from pathlib import Path
from fixture import fixture
from sandbox import Core, HERE, guard_settings


def wait(read, check, label, seconds=25):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        state = read()
        if state.get('locked'):
            raise RuntimeError(label + ': ' + state['reason'])
        if check(state):
            return state
        time.sleep(.05)
    raise TimeoutError((label, state.get('state'), state.get('controlError'), state.get('receipt')))


class Client:
    def __init__(self, core, *options):
        self.core = core
        self.home = Path(core.env['HERDR_APP_HOME'])
        self.worker = json.loads(core.run('local', core.node, HERE/'alpha.mjs', '--offline',
                                          '--app-home', self.home, *options))['address']
        core.await_output(self.worker, 'READY')
        self.path = next((self.home/'data/timeline-terminal-chat/sdk').glob(self.worker + '-*.json'))

    def read(self):
        for _ in range(4):
            try:
                return json.loads(self.path.read_text(encoding='utf8'))
            except PermissionError:
                time.sleep(.02)
        raise RuntimeError('No snapshot')

    def send(self, kind, accepted=True, **fields):
        data = self.read()
        seq = data['sequence'] + 1
        request = dict(type=kind, address=self.worker, session=data['session'], pid=data['pid'],
                       at=int(time.time()*1000), sequence=seq, id=f'local-request-{seq}', **fields)
        temp = self.path.with_suffix('.staged')
        temp.write_text(json.dumps(request), encoding='utf8')
        temp.replace(self.path.parent / f"{self.path.stem}-{data['session']}-{seq}.request")
        state = wait(self.read, lambda s: s['sequence']==seq and not s.get('configuring'), kind)
        assert state['receipt']['accepted']==accepted, (kind, state['receipt'])
        return state

    def done(self):
        return wait(self.read, lambda d: d['state'] in ('done','idle'), 'done')


def exercise(c, server):
    cl = Client(c, '--save')
    try:
        for change in [dict(model='haiku'), dict(effort='low'), dict(mode='default')]:
            state = cl.send('configure', change=change)
            assert not state.get('controlError'), state.get('controlError')
        assert not server.prompts
        print('PASS Haiku + low, session-only changes, no model turns')
        first = cl.send('send', text='LAB_DELAY')
        wait(cl.read, lambda _: bool(server.prompts), 'model started')
        cl.send('steer', False, uuid='wrong', text='LAB_UNEXPECTED')
        sent = cl.send('steer', uuid=first['receipt']['uuid'], text='LAB_NEXT')
        state = cl.done()
        turns = state['turns']
        assert [t['uuid'] for t in turns] == [first['receipt']['uuid'], sent['receipt']['uuid']]
        assert turns[-1]['answer']=='ACK_LAB_NEXT' and not state.get('steering')
        assert len(server.prompts)==2 and state['controls']['usage']['output']>0
        print('PASS steer, correlated receipts, distinct turns, usage', [t['status'] for t in turns])
        cl.send('send',text='LAB_RECOVER')
        assert cl.done()['turns'][-1]['answer']=='ACK_LAB_RECOVER' and len(server.prompts)==3
        print('PASS next message accepted once')
    except Exception:
        print(c.read(cl.worker)[-800:])
        raise


if __name__ == '__main__':
    with guard_settings(), Core() as core, fixture(core) as server:
        exercise(core, server)
