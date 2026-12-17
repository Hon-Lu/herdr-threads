"""Run against real local Core + SDK, with deterministic network fixtures."""
import json
import subprocess as sp
from sandbox import Core, HERE, guard_settings
from fixture import fixture


def entries(c,t,kind):
    rows = (c.root/(t+'.ndjson')).read_text(encoding='utf8').splitlines()
    return [r for r in map(json.loads,rows) if r['type']==kind]


def start(c,name,peer=None,parent=None):
    (c.root/'fixture.json').write_text(json.dumps(dict(c.config,peer=peer)),encoding='utf8')
    t = json.loads(c.run(name,c.node,HERE/'runtime.mjs',parent=parent))['address']
    c.await_output(t,'READY')
    assert c.get(t)['status']=={'state':'idle','app':'timeline-sdk'}
    return t


def check(c,t,text,want='done'):
    p = c.send(t,text)
    assert p.returncode == 0, p.stderr
    data = json.loads(p.stdout)
    assert data['wait']['ended'] and data['wait']['status']==want, data
    return data['wait']['turn']


def test(c,server):
    a = start(c,'first')
    b = start(c,'helper',a,parent=a)
    assert c.get(b)['parent']==a
    print('SDKs',a,b,flush=True)
    msg = 'LAB_SAME 繁體中文 🟠\n第二行'
    repeat = [check(c,a,msg) for _ in range(2)]
    assert repeat[1] > repeat[0]
    assert c.read(a).count('ACK_LAB_SAME')==2, c.read(a)[-450:]
    logs = entries(c,a,'result')
    assert len({i['ids'][0] for i in logs}) == 2
    assert [r['ids'][0] for r in logs]==[r['uuid'] for r in entries(c,a,'submit')]
    assert all('NON-USER SOURCE' in m and '繁體中文 🟠' in m for m in server.prompts)
    print('PASS UTF-8, multiline, same text twice, independent UUIDs, non-user attribution')
    (server.project/'fixture.txt').write_text('SYNTHETIC_FILE_BODY',encoding='utf8')
    check(c,a,'/clear LAB_NOP @fixture.txt')
    assert '/clear LAB_NOP @fixture.txt' in server.prompts[-1] and 'SYNTHETIC_FILE_BODY' not in server.prompts[-1]
    check(c,a,'LAB_ESCAPE')
    assert c.get(a)['status']=={'state':'done','app':'timeline-sdk'} and 'untrusted' in c.read(a)
    print('PASS slash and @path are literal, no forged OSC status')
    check(c,b,'LAB_RELAY')
    assert entries(c,b,'report')[-1]['ok']
    c.await_output(a,'PEER_REPORT_OK')
    c.call('wait',a,'--timeout',6)
    assert sum('PEER_REPORT_OK' in m and 'NON-USER SOURCE' in m for m in server.prompts)==1
    print('PASS SDK child MCP tool -> hc send -> parent SDK')
    target = start(c,'review',b)
    check(c,target,'LAB_RELAY')
    c.await_output(b,'PEER_REPORT_OK')
    c.call('wait',b,'--timeout',6)
    assert sum('PEER_REPORT_OK' in m and 'NON-USER SOURCE' in m for m in server.prompts)==2
    print('PASS independent SDK -> SDK peer')
    check(c,a,'LAB_BLOCK','blocked')
    assert c.send(a,'approved',wait=False).returncode!=0
    c.call('keys',a,'enter')
    assert not (server.project/'must-not-exist.txt').exists()
    assert server.denied.wait(10), str(server.prompts[-1])[-220:]
    c.await_output(a,'TOOL_RESULT_RETURNED')
    assert entries(c,a,'denied') and not (server.project/'must-not-exist.txt').exists()
    print('PASS genuine SDK permission callback, no implicit approval')
    snapshot = sp.run([c.node,HERE/'history.mjs',a],env=c.env,cwd=c.root,capture_output=True,timeout=12,check=True)
    counts = json.loads(snapshot.stdout)
    print('History API probe',counts)
    assert counts['sent']==counts['raw']==6, counts
    first = len(entries(c,a,'submit'))
    c.send(a,'LAB_DELAY',wait=False)
    check(c,a,'LAB_QUEUED')
    c.await_output(a,'ACK_LAB_QUEUED')
    c.call('wait',a,'--timeout',6)
    assert len(entries(c,a,'submit'))==first+2
    assert [r['ids'][0] for r in entries(c,a,'result')]==[r['uuid'] for r in entries(c,a,'submit')]
    print('PASS serialized queue and receipts')
    c.send(a,'LAB_WAIT',wait=False)
    c.send(a,'LAB_DONT_RUN',wait=False)
    print('interrupt',c.call('interrupt',a,'--timeout',5,check=False).stdout.strip())
    print('interrupt state',c.get(a)['status'],c.read(a)[-460:])
    assert entries(c,a,'withdrawn') and not any('LAB_DONT_RUN' in s for s in server.prompts)
    assert entries(c,a,'interrupt')[-1]['queued']==0
    check(c,a,'LAB_AFTER')
    assert 'ACK_LAB_AFTER' in c.read(a)
    print('PASS interruption, queued item withdrawn and new turn completed')
    print('turns',[(t,len(entries(c,t,'result'))) for t in (a,b,target)])


if __name__=='__main__':
    with guard_settings(), Core() as core, fixture(core) as service:
        test(core,service)
