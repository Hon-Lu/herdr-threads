"""Native Claude resume after actual process loss, without replaying UI history."""
import json
import os
from pathlib import Path
import time
from alpha_failover import Worker, await_value, decision
from fixture import fixture
from sandbox import Core, HERE, guard_settings


def exercise(core, server):
    home = Path(core.env['HERDR_APP_HOME'])
    def rejected(name, session):
        addr = json.loads(core.run(name,core.node,HERE/'alpha.mjs','--offline','--app-home',home,'--resume',session))['address']
        def exited():
            g = core.get(addr)
            return g.get('state') != 'live'
        await_value(exited, 'refused resume',7)
        assert 'READY' not in core.read(addr)
    def listing(name, *mode):
        addr = json.loads(core.run(name,core.node,HERE/'alpha.mjs','--offline','--app-home',home,'--list',*mode))['address']
        await_value(lambda:core.get(addr).get('state') != 'live', 'session listing',7)
        return core.read(addr)
    def done(worker):
        await_value(lambda:worker.read()['state']=='done','finished')
        return worker.read()
    def kill(worker):
        core.call('kill',worker.address)
        time.sleep(.35)
    w = Worker(core,'saved','--save','--files')
    w.issue('send',text='先記住這筆訂單 RESUME_PROOF_SOURCE LAB_BEGIN')
    first = done(w)
    native = first['nativeId']
    assert first['session'] != native and len(server.prompts)==1
    print('PASS saved first turn, different SDK and App identities',native)
    view = listing('available')
    assert native in view and 'native' in view and 'RESUME_PROOF_SOURCE' not in view
    assert native not in listing('separate','--remote-text')
    print('PASS local --list returns metadata only and does not expose the session to remote mode')
    rejected('duplicate',native)
    assert len(server.prompts)==1
    print('PASS concurrent worker denied the same native session')
    w.issue('send',text='建立訂單檢查紀錄 LAB_FILE_WRITE')
    pending = w.permission()
    w.issue('decide',**decision(pending))
    finished = done(w)
    assert len(server.prompts)==3 and finished['turns'][-1]['tools'][0]['status']=='ok'
    core.send(w.address,'庫存確認 LAB_PEER',wait=False)
    await_value(lambda:len(w.read()['turns'])==3,'peer')
    first = done(w)
    assert first['turns'][-1]['role']=='peer' and len(server.prompts)==4
    kill(w)
    w = Worker(core,'resumed','--resume',native)
    recovered = w.read()
    assert recovered['nativeId']==native and recovered['session']!=first['session']
    assert not recovered['files'] and not recovered.get('approval') and not recovered['queue']
    assert len(server.prompts)==4 and all(x['restored'] for x in recovered['turns'])
    assert [row['uuid'] for row in first['turns']]==[row['uuid'] for row in recovered['turns']]
    assert recovered['turns'][1]['tools'][0]['status']=='ok'
    assert recovered['turns'][2]['role']=='peer'
    print('PASS no automatic requests, no inherited tool grant, recovered user, tool and HC identities')
    w.issue('decide',accept=False,**decision(pending))
    w.issue('send',text='接續剛才的工作 LAB_CONTINUE')
    assert done(w)['turns'][-1]['answer']=='ACK_LAB_CONTINUE'
    assert len(server.prompts)==5 and server.context_checks[-1]==1, server.context_checks
    print('PASS explicit follow-up has the original content once in native history')
    kill(w)
    w = Worker(core,'review','--resume',native,'--files')
    assert len(server.prompts)==5 and w.read()['nativeId']==native
    w.issue('send',text='讀取訂單 LAB_FILE_READ')
    card = w.permission()
    assert card['id']!=pending['id']
    kill(w)
    assert native in listing('unfinished')
    # Native history can recover an interrupted conversation. It must never
    # recover a grant or run the outstanding tool by reopening the tab.
    w = Worker(core,'reopen','--resume',native)
    state = w.read()
    assert state['nativeId'] == native and not state.get('approval') and not state['queue']
    assert all(t['restored'] and t['status'] != 'running' for t in state['turns'])
    assert all(op['status'] not in ('pending','running') for t in state['turns'] for op in t.get('tools', []))
    w.issue('decide',accept=False,**decision(card))
    assert len(server.prompts)==6
    print('PASS process loss while waiting for consent reopens history without replay or grants')


if __name__ == '__main__':
    if os.name != 'nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    with guard_settings(),Core() as core,fixture(core) as model:
        exercise(core,model)
