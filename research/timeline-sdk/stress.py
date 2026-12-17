"""Warm-path samples. Timing includes hc and the synthetic response delay, not model latency."""
from concurrent.futures import ThreadPoolExecutor
from statistics import median
import json
import math
import subprocess as sp
import time
from sandbox import Core, FLAGS, binary, guard_settings
from fixture import fixture
from smoke import check, entries, start


def processes(pid):
    # Read only a sandboxed terminal's process subtree.
    script = r"""
function Measure-Tree([int]$idToRead){
    $p=Get-Process -Id $idToRead -ErrorAction SilentlyContinue
    if ($p) {
        [PSCustomObject]@{process=$p.ProcessName;privateMiB=[Math]::Round($p.PrivateMemorySize64/1MB,1);workingMiB=[Math]::Round($p.WorkingSet64/1MB,1)}
        foreach($child in (Get-CimInstance Win32_Process -Filter "ParentProcessId=$idToRead")){
            Measure-Tree ($child.ProcessId)
        }
    }
}
Measure-Tree """+str(int(pid))+" | ConvertTo-Json -Compress"
    p = sp.run([binary('pwsh'),'-NoProfile','-Command',script],capture_output=True,timeout=12,creationflags=FLAGS)
    return json.loads(p.stdout) if p.returncode==0 else 'unavailable'


def load(c,server):
    then=time.perf_counter()
    t=start(c,'load')
    print('READY ms',int(1000*(time.perf_counter()-then)),flush=True)
    pid=c.get(t)['pid']
    check(c,t,'LAB_WARM')
    print('after first turn',processes(pid),flush=True)
    times=[]
    for i in range(20):
        then=time.perf_counter()
        check(c,t,f'LAB_SEQ{i:02}')
        times.append(round(1000*(time.perf_counter()-then)))
    print('20 serial ms',times,'median',median(times),'p95',sorted(times)[math.ceil(.95*len(times))-1],flush=True)
    for i in range(5):
        before=len(entries(c,t,'result'))
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses=list(pool.map(lambda j:c.send(t,f'LAB_PAIR{i}_{j}'),range(2)))
        turns=[json.loads(r.stdout).get('wait',{}).get('turn') if r.returncode==0 else r.returncode for r in responses]
        c.await_output(t,f'ACK_LAB_PAIR{i}_0')
        c.await_output(t,f'ACK_LAB_PAIR{i}_1')
        c.call('wait',t,'--timeout',4)
        print('pair',i,'hc turns',turns,'results',len(entries(c,t,'result'))-before,flush=True)
        assert len(entries(c,t,'result'))==before+2
    outgoing=[e['uuid'] for e in entries(c,t,'submit')]
    results=entries(c,t,'result')
    assert [e['ids'][0] for e in results]==outgoing and len(set(outgoing))==31
    print('31 correlated SDK results, post-run',processes(pid),flush=True)
    check(c,t,'LAB_FAIL','error')
    print('failed request state',c.get(t)['status'])
    check(c,t,'LAB_RECOVER')
    assert 'ACK_LAB_RECOVER' in c.read(t)
    print('PASS provider HTTP 400 -> next turn')
    c.send(t,'LAB_WAIT',False)
    c.call('kill',t)
    assert len(entries(c,t,'submit'))==len(entries(c,t,'result'))+1
    print('PASS one unfinished ID visible after termination. No replay.')


if __name__=='__main__':
    with guard_settings(),Core() as core,fixture(core) as service:
        load(core,service)
