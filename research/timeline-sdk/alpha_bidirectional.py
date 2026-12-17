"""Private Core only. An approved SDK Bash invokes HC, then a synthetic peer replies."""
import json
import re
import time
from pathlib import Path
from alpha_controls import Client, wait
from fixture import fixture
from sandbox import Core, guard_settings


# Neither end takes an address or content from the model. Each paste targets only
# a fresh sibling created by this test, checked by Core, process and command line.
GUARD = r"""
import {spawnSync} from 'node:child_process';
import {basename} from 'node:path';
import {strict as assert} from 'node:assert';
assert.match(session,/^tslab[a-f0-9]{11}$/);
assert(basename(root).startsWith(session+'-'));
assert.equal(process.env.HC_SESSION,session);
assert.match(process.env.HC_TERMINAL_ID,/^t[a-z0-9]+$/);
assert.match(target,/^t[a-z0-9]+$/);
assert.notEqual(target,process.env.HC_TERMINAL_ID);
function core(...args) {
  const p = spawnSync(hc,args,{encoding:'utf8',timeout:10000,windowsHide:true});
  assert.equal(p.status,0);
  return p.stdout;
}
function verify() {
  const t = JSON.parse(core('get',target,'--json'));
  assert.equal(t.address,target);
  assert.equal(t.cwd,root);
  assert.equal(t.state,'live');
  assert.equal(t.pid,pid);
  assert.equal(t.foreground.pid,pid);
  assert.deepEqual(t.argv,argv);
}
"""

RECEIVER = r"""
verify();
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let received = '';
process.stdin.on('data', text=>{
  received += text;
  if (!received.includes('PRIVATE_HELLO_'+session)) return;
  process.stdin.pause();
  verify();
  core('send',target,'LAB_DEV_TEST');
  process.stdout.write('REPLIED_'+session+'\n');
  setInterval(()=>{},10000);
});
process.stdout.write('\x1b[?2004h\x1b]7501;state=idle:app=test-peer\x1b\\PRIVATE_RECEIVER_'+session+'\n');
"""

SENDER = r"""
verify();
assert.equal(process.cwd(),root+'\\synthetic-project');
assert.equal(process.env.HC_TERMINAL_ID,worker);
assert(core('read',target,'--lines','0').includes('PRIVATE_RECEIVER_'+session));
core('send',target,'PRIVATE_HELLO_'+session);
console.log('SENT_TO_PRIVATE_PEER');
"""


def bound(c, target, worker, script):
    deadline=time.monotonic()+5
    t = c.get(target)
    while not t.get('foreground') and time.monotonic()<deadline:
        time.sleep(.08)
        t=c.get(target)
    assert re.fullmatch('tslab[a-f0-9]{11}', c.session) and c.env['HC_SESSION']==c.session
    assert c.root.name.startswith(c.session+'-') and t['address']==target and re.fullmatch('t[a-z0-9]+',target)
    assert Path(t['cwd'])==c.root and t['pid']==t.get('foreground',{}).get('pid') and t['state']=='live',t
    assert Path(t['argv'][0])==Path(c.node)
    if target==worker:
        assert '--offline' in t['argv'] and str(c.root / 'HERDR_APP_HOME') in t['argv']
    else:
        assert t['argv'][1:]==[str(c.root / 'receiver.mjs')]
    args=dict(session=c.session,root=str(c.root),target=target,worker=worker,
              pid=t['pid'],argv=t['argv'],hc=str(c.hc))
    return 'const {session,root,target,worker,pid,argv,hc}='+json.dumps(args)+';\n'+GUARD+script


def exercise(c,server):
    cl=Client(c,'--develop','--project-settings','--mcp','--allow-peers')
    worker=cl.worker
    assert c.get(worker)['pid']==cl.read()['pid'] and cl.read()['offline']
    receiver=c.root / 'receiver.mjs'
    receiver.write_text(bound(c,worker,worker,RECEIVER), encoding='utf8')
    other=json.loads(c.run('synthetic-receiver',c.node,receiver))['address']
    deadline=time.monotonic()+10
    while 'PRIVATE_RECEIVER_'+c.session not in c.read(other):
        if time.monotonic()>deadline:
            raise TimeoutError(c.read(other)[-400:])
        time.sleep(.08)
    (server.project / 'relay.mjs').write_text(bound(c,other,worker,SENDER),encoding='utf8')
    cl.send('send',text='LAB_DEV_HC')
    a=wait(cl.read,lambda d:d['state']=='blocked','approve Bash')['approval']
    assert a['name']=='Bash' and a['input']['command']=='node relay.mjs' and not a.get('agent')
    assert 'REPLIED_' not in c.read(other)
    cl.send('decide',uuid=a['turn'],approval=a['id'],toolId=a['toolId'],allow=True)
    try:
        d=wait(cl.read,lambda s:len(s['turns'])==2 and s['state'] in ('done','blocked'),'peer returned',15)
        first,peer=d['turns']
        assert first['role']=='user' and first['tools'][0]['status']=='ok'
        assert 'SENT_TO_PRIVATE_PEER' in first['tools'][0]['output']
        assert 'REPLIED_'+c.session in c.read(other)
        print('PASS one approved SDK Bash → verified private HC terminal → original Timeline')
        assert peer['role']=='peer' and 'LAB_DEV_TEST' in peer['text']
        assert peer['status']=='done' and not d.get('approval') and peer['tools'][0]['status']=='denied'
        assert len(server.prompts)==4 and not d['queue']
        print('PASS peer request could not run Bash or raise a permission card')
    except Exception:
        print(c.read(worker)[-500:], c.read(other)[-500:])
        print(str(cl.read()['turns'])[-1100:])
        raise


if __name__=='__main__':
    with guard_settings(), Core() as core, fixture(core) as server:
        exercise(core,server)
