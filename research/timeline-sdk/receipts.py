"""Test client-issued command IDs and unacknowledged turns on the real SDK."""
import json
import uuid
from sandbox import Core, guard_settings
from fixture import fixture
from smoke import start, check


def log(c,t):
    path = c.root/(t+'.ndjson')
    return list(map(json.loads,c.call('file','read',path).stdout.splitlines()))


def test(c,s):
    t = start(c,'target')
    epoch = log(c,t)[0]['session']
    i,j,k = (str(uuid.uuid4()) for _ in range(3))
    first = f'TL1 {epoch} {i} LAB_ID'
    second = f'TL1 {epoch} {j} LAB_ID'
    check(c,t,first)
    check(c,t,second)
    for frame in [first,first+' mismatch',f'TL1 {uuid.uuid4()} {j} LAB_OLD']:
        # hc cannot tell whether the SDK consumed this input. Query our log.
        c.send(t,frame,False)
    data = log(c,t)
    seen = {e['command']:e['uuid'] for e in data if e['type']=='accepted'}
    assert set(seen)=={i,j} and seen[i]!=seen[j]
    assert [e['type'] for e in data if e['type'] in ['duplicate','conflict','stale']]==['duplicate','conflict','stale']
    assert [e['ids'] for e in data if e['type']=='result']==[[seen[i]],[seen[j]]]
    assert len(s.prompts)==2
    print('PASS same text / different ID, retry, conflict and stale epoch')
    frame = f'TL1 {epoch} {k} LAB_WAIT'
    c.send(t,frame,False)
    c.call('kill',t)
    old = log(c,t)
    unfinished = {e['uuid'] for e in old if e['type']=='submit'} - {uid for e in old if e['type']=='result' for uid in e['ids']}
    assert unfinished=={next(e['uuid'] for e in old if e.get('command')==k)}
    new = start(c,'replacement')
    before=len(s.prompts)
    c.send(new,frame,False)
    assert log(c,new)[-1]['type']=='stale' and len(s.prompts)==before
    print('PASS retained unresolved ID, no execution in replacement process')


if __name__=='__main__':
    with guard_settings(), Core() as core, fixture(core) as service:
        test(core,service)
