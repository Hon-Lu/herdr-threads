"""Exercise the local mailbox with real SDK messages while a second thread reads snapshots."""
import json
import os
from pathlib import Path
import threading
import time
from fixture import fixture
from sandbox import Core, HERE, guard_settings

def exercise(c, server):
    root = Path(c.env['HERDR_APP_HOME'])
    worker = json.loads(c.run('text',c.node,HERE/'alpha.mjs','--offline','--app-home',root))['address']
    c.await_output(worker,'READY')
    path = next((root/'data/timeline-terminal-chat/sdk').glob('*.json'))
    retries = []
    def snapshot():
        for i in range(3):
            try:
                return json.loads(path.read_text(encoding='utf8'))
            except PermissionError:
                if i == 2:
                    raise
                retries.append(i)
                time.sleep(.001)
    stop = threading.Event()
    errors = []
    def watch():
        revision = 0
        while not stop.wait(.002):
            try:
                d = snapshot()
                assert d['revision'] >= revision
                revision = d['revision']
            except Exception as e:
                errors.append(str(e)[:100])
    watcher = threading.Thread(target=watch)
    watcher.start()
    def submit(text, seq, expired=False):
        d = snapshot()
        assert d['sequence'] == seq-1
        request = dict(type='send',address=worker,session=d['session'],pid=d['pid'],at=int(time.time()*1000),
                       sequence=seq,id=f'stress-request-{seq}',text=text)
        if expired:
            request['at'] -= 45000
        file = path.parent / f"{path.stem}-{d['session']}-{seq}.request"
        tmp = path.with_suffix('.staged')
        tmp.write_text(json.dumps(request),encoding='utf8')
        tmp.replace(file)
        for _ in range(200):
            time.sleep(.04)
            state=snapshot()
            assert not state.get('locked'), state.get('reason')
            if state['sequence']==seq and state['state']!='working':
                break
        assert state['sequence']==seq and state['receipt']['id']==(None if expired else request['id'])
        assert state['receipt']['accepted'] is not expired
        if not expired:
            turn=state['turns'][-1]
            assert state['state']=='done' and turn['status']=='done' and turn['uuid']==state['receipt']['uuid']
            assert turn['answer']=='ACK_LAB_NEXT',turn
    try:
        submit('expired',1,True)
        assert not server.prompts
        for i in range(2,32):
            submit('整合測試 LAB_NEXT',i)
            if i%5==1:
                print('turns',i-1,'requests',len(server.prompts))
            assert len(server.prompts)==i-1
        assert len({x['uuid'] for x in snapshot()['turns']})==30
        assert not errors,errors[:2]
        print('PASS 30/30, expired request rejected, no incomplete reads. Retried reads:',len(retries))
        # Trigger the real client's recovery behavior, counting even requests that fail.
        def issue(seq,text):
            d=snapshot()
            tmp=path.with_suffix('.staged')
            request=dict(type='send',address=worker,session=d['session'],pid=d['pid'],at=int(time.time()*1000),
                         sequence=seq,id=f'stress-request-{seq}',text=text)
            tmp.write_text(json.dumps(request),encoding='utf8')
            tmp.replace(path.parent / f"{path.stem}-{d['session']}-{seq}.request")
            for _ in range(300):
                time.sleep(.06)
                state=snapshot()
                if state['sequence']==seq and state['state']!='working':
                    return state
            raise RuntimeError('No failure state')
        failed=issue(32,'LAB_FAIL')
        assert failed['locked'] and failed['turns'][-1]['status']=='error'
        attempts=len(server.prompts)-30
        assert attempts>=1 and all('LAB_FAIL' in text for text in server.prompts[30:])
        refused=issue(33,'LAB_RECOVER')
        assert not refused['receipt']['accepted'] and len(server.prompts)==30+attempts
        assert len(refused['turns'])==31 and refused['locked']
        print('PASS isolated failure. HTTP attempts under one SDK turn:',attempts,'follow-up blocked')
    except Exception:
        print(c.read(worker)[-700:])
        raise
    finally:
        stop.set()
        watcher.join()

if __name__=='__main__':
    if os.name!='nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    with guard_settings(),Core() as core,fixture(core) as provider:
        exercise(core,provider)
