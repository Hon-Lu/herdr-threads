"""Local cross-agent checks with the genuine interactive CLIs and loopback model."""
from smoke import start, check, entries
from fixture import fixture
from sandbox import HERE, Core, guard_settings
import json
import time


def exchange(c,server,name):
    addr = start(c,'sdk-'+name,name)
    (c.root/'fixture.json').write_text(json.dumps(dict(c.config,peer=addr)),encoding='utf8')
    peer = json.loads(c.run(name,c.node,HERE/'peer.mjs',name))['address']
    c.call('wait',peer,'--timeout',8,check=False)
    screen = c.read(peer)
    if name=='claude' and 'Yes, I trust this folder' in screen:
        # Only trust the fresh, empty synthetic directory created by this test.
        p = server.project
        if any(p.iterdir()) or any((d/h).exists() for d in [p,*p.parents] for h in ['.claude','CLAUDE.md']):
            raise RuntimeError('Use a clean scratch path outside the user profile')
        assert str(p) in screen and '❯ No, exit' in screen
        time.sleep(2.1)
        c.call('keys',peer,'down')
        time.sleep(.75)
        assert '❯ Yes, I trust this folder' in c.read(peer),c.read(peer)[-240:]
        c.call('keys',peer,'enter')
        time.sleep(1.9)
        c.await_output(peer,'Haiku')
    print('initial',name,c.get(peer)['status'],flush=True)
    assert (c.get(peer)['status'] or {}).get('state') in ('idle','done')
    check(c,addr,'LAB_RELAY')
    c.call('wait',peer,'--timeout',6,check=False)
    time.sleep(1.1)
    screen = c.read(peer)
    print('receive',name,c.get(peer)['status'],'tag', 'PEER_REPORT_OK' in screen,flush=True)
    assert 'PEER_REPORT_OK' in screen
    if (name=='codex' and 'Allow the lab MCP server to run tool "send_report"?' in screen and '› 1. Allow ' in screen):
        c.call('keys',peer,'enter')
        c.call('wait',peer,'--timeout',6,check=False)
        time.sleep(1.0)
        print('after',c.get(peer)['status'],flush=True)
    if name=='codex': assert any('PEER_REPORT_OK' in r for r in server.codex)
    marker = 'PEER_FROM_'+name.upper()
    c.await_output(addr,marker)
    c.call('wait',addr,'--timeout',8,check=False)
    assert any(marker in m and 'NON-USER SOURCE' in m for m in server.prompts)
    reports = [json.loads(r) for r in (c.root/'mcp-events.ndjson').read_text().splitlines()]
    assert [r for r in reports if r['source']==name] == [dict(source=name,target=addr,sawTask=True,status=0)]
    results = entries(c,addr,'result')
    assert len(results)==2 and not any(m['failed'] for m in results),results
    assert len(set(m['session'] for m in results))==1
    assert c.get(peer)['status']['state']=='done'
    print('return',c.read(addr)[-480:])
    if name=='claude':
        from stress import processes
        print('SDK processes',processes(c.get(addr)['pid']))
        print('CLI processes',processes(c.get(peer)['pid']))


if __name__=='__main__':
    with guard_settings(),Core() as core,fixture(core) as service:
        for cli in ['codex','claude']:
            exchange(core,service,cli)
