"""Two isolated Herdr terminals, same project and App profile, different SDK owners.
Exercise loss of a worker and delayed decisions without a live model or real SSH server.
"""
import json
import os
from pathlib import Path
import time
from uuid import uuid4
from fixture import fixture
from sandbox import Core, HERE, guard_settings


def await_value(check, label, seconds=15):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if value := check():
                return value
        except (FileNotFoundError, PermissionError):
            pass
        time.sleep(.04)
    raise AssertionError('Timed out waiting for ' + label)


class Worker:
    def __init__(self, core, name, *flags):
        home = Path(core.env['HERDR_APP_HOME'])
        self.address = json.loads(core.run(name, core.node, HERE / 'alpha.mjs', '--offline',
                                          '--app-home', home, *(flags or ('--files',))))['address']
        core.await_output(self.address,'READY')
        base = home / 'data/timeline-terminal-chat/sdk'
        self.file = next(base.glob(self.address + '-*.json'))
        state = self.read()
        self.session = state['session']
        assert state['address'] == self.address and state['state'] == 'idle' and bool(state['turns']) == ('--resume' in flags)

    def read(self):
        return json.loads(self.file.read_text(encoding='utf8'))

    def issue(self, op, *, accept=True, overrides=None, **params):
        state = self.read()
        seq = state['sequence']+1
        command = dict(id=str(uuid4()), pid=state['pid'], session=state['session'], type=op,
                       address=self.address, sequence=seq, at=int(time.time()*1000), **params)
        command.update(overrides or {})
        tmp = self.file.with_suffix('.staged')
        tmp.write_text(json.dumps(command), encoding='utf8')
        tmp.replace(self.file.parent / f'{self.file.stem}-{self.session}-{seq}.request')
        def received():
            row = self.read()
            return row if row['sequence'] == seq else None
        row = await_value(received,op)
        assert row['receipt']['accepted'] is accept
        if accept:
            assert row['receipt']['id'] == command['id']
        return row

    def permission(self):
        return await_value(lambda:self.read().get('approval'), 'native file request')


def decision(card):
    return dict(uuid=card['turn'], approval=card['id'], toolId=card['toolId'], allow=True)


def exercise(core, server):
    file = server.project / 'shipping.md'
    old = Worker(core,'previous')
    old.issue('send', text='LAB_FILE_WRITE')
    first = old.permission()
    assert not file.exists() and len(server.prompts) == 1

    other = Worker(core,'parallel')
    assert other.session != old.session
    other.issue('send', text='LAB_FILE_WRITE')
    second = other.permission()
    assert len(server.prompts) == 2 and not file.exists()

    # Both workers are blocked on exactly the same target and contents.
    # A delayed decision must not apply, even inside a newly addressed envelope.
    assert first['input'] == second['input'] and first['id'] != second['id']
    other.issue('decide', accept=False, **decision(first))
    old.issue('decide', accept=False, **decision(second))
    assert old.permission() == first and other.permission() == second and not file.exists()
    print('PASS two simultaneous approvals for the same file cannot be swapped')
    core.call('kill', old.address)
    replacement = Worker(core,'replacement')
    assert replacement.session not in (old.session, other.session)
    replacement.issue('decide',accept=False,overrides={'session':old.session},**decision(first))
    replacement.issue('send',text='LAB_MUST_NOT_REPLAY',accept=False,overrides={'session':old.session})
    assert not file.exists() and not replacement.read()['turns'] and len(server.prompts) == 2
    print('PASS worker loss and fresh terminal reject stale delivery and consent with no replay')

    replacement.issue('send',text='LAB_FILE_WRITE')
    current = replacement.permission()
    replacement.issue('decide',accept=False,**decision(first))
    assert current == replacement.permission() and not file.exists()
    replacement.issue('decide', **decision(current))
    await_value(lambda:replacement.read()['state']=='done','write')
    assert file.read_text(encoding='utf8') == '# Shipping\n\nReview: pending\n'
    # The project changed while the other window was showing its approval.
    other.issue('decide',accept=False,**decision(second))
    await_value(lambda:other.read()['state']=='done','rejection')
    assert other.read()['turns'][-1]['tools'][-1]['status'] == 'denied'
    assert replacement.read()['turns'][-1]['tools'][-1]['status'] == 'ok'
    assert not any('LAB_MUST_NOT_REPLAY' in text for text in server.prompts)
    assert len(server.prompts)==5
    print('PASS one file created, concurrent stale approval refused, 3 turns + 2 tool follow-ups')


if __name__ == '__main__':
    if os.name != 'nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    with guard_settings(), Core() as core, fixture(core) as model:
        exercise(core, model)
