"""Offline integration checks. A real Claude terminal and a second, narrow
Herdr client, with no account or model traffic outside the loopback fixture."""
import json
import os
from pathlib import Path
import subprocess as sp
import time

from alpha_failover import Worker, await_value
from fixture import fixture
from sandbox import Core, FLAGS, HERE, guard_settings


def seed(c):
    assert c.session.startswith('tslab') and c.root.name.startswith(c.session+'-')
    profile = c.root/'profile-saved'
    profile.mkdir(exist_ok=True)
    project = c.root/'synthetic-project'
    project.mkdir(exist_ok=True)
    assert not any((d/h).exists() for d in project.parents for h in ['.claude','CLAUDE.md'])
    prefs = profile/'.claude.json'
    if not prefs.exists():
        prefs.write_text(json.dumps(dict(
            hasCompletedOnboarding=True, theme='dark', hasSeenTasksHint=True,
            projects={str(project):dict(hasTrustDialogAccepted=True)},
            customApiKeyResponses=dict(approved=['offline-lab-only'], rejected=[]))), encoding='utf8')
    skill = profile/'skills'/'lab-ship'
    skill.mkdir(exist_ok=True,parents=True)
    (skill/'SKILL.md').write_text('---\nname: lab-ship\ndescription: Check shipping in this fixture.\ndisable-model-invocation: true\n---\nReturn LAB_SKILL_NATIVE.',encoding='utf8')


def setup(c):
    seed(c)
    home = Path(c.env['HERDR_APP_HOME'])
    out = sp.check_output([c.node,HERE/'setup-sdk.mjs','--app-home',home,'--fixture','--sdk-root',
                           c.config['sdkRoot'],'--claude',c.config['claude']],
                          cwd=c.root,env=c.env,creationflags=FLAGS,timeout=18)
    marker = json.loads(out)
    assert marker['healthy'] and marker['fixture'] and marker['cli']
    return home/'data'/'timeline-terminal-chat'/'runtime'/marker['release']/'research'/'timeline-sdk'/'launcher.mjs'


def trust_fixture(c, address, host_session=None):
    project = c.root/'synthetic-project'
    screen = c.read(address)
    if 'Yes, I trust this folder' not in screen:
        return
    session = host_session or c.session
    assert session.startswith('tslab') and c.root.name.startswith(session+'-')
    assert str(project) in screen and not any(project.iterdir())
    time.sleep(2)
    if '❯ No, exit' in c.read(address):
        c.call('keys',address,'down')
        time.sleep(.6)
    assert '❯ Yes, I trust this folder' in c.read(address), c.read(address)[-540:]
    c.call('keys',address,'enter')


class CLI(Worker):
    def __init__(self,c,launcher,name,resume=None):
        probe = json.loads(sp.check_output([c.node,launcher,'--probe'],cwd=c.root,env=c.env,
                                           creationflags=FLAGS,timeout=15))
        assert probe['fixture'] and (not resume or resume in [r['id'] for r in probe['sessions']])
        args = ['--resume',resume] if resume else []
        t = self.address = json.loads(c.run(name,c.node,launcher,'--run',probe['key'],'--cli',*args))['address']
        def labels():
            info = c.get(t)
            if info.get('state')!='live':
                raise AssertionError(c.read(t)[-600:])
            return info.get('labels',{}).get('timeline.pid')
        time.sleep(2)
        trust_fixture(c,t)
        try:
            pid = await_value(labels,'worker identity',15)
        except AssertionError:
            print('Worker info',c.get(t))
            print('Terminal',c.read(t)[-500:])
            raise
        self.file = Path(c.env['HERDR_APP_HOME'])/'data'/'timeline-terminal-chat'/'sdk'/f'{t}-{pid}.json'
        await_value(lambda:not self.read().get('starting'),'native startup completed',18)
        data = self.read()
        self.session = data['session']
        assert data['offline'] and data['harness']=='cli' and data['pid']==int(pid)
        assert c.get(t)['labels']['timeline.session']==self.session
        print('PASS native launch',t, data['nativeId'],data['state'],data['controls']['commands'][:2],flush=True)

    def ready(self):
        return await_value(lambda:self.read()['state']=='done','turn finished',16)


def narrow(c,t,name,cols=40):
    c.terms.append(name)
    result = c.api('terminal.run',name=name,cwd=str(c.root),no_parent=True,env=dict(HC_SESSION=c.session),
                   argv=[c.hc,'attach',t],size=dict(cols=cols,rows=32))
    addr = result['result']['address']
    await_value(lambda:c.get(t)['cols']==cols,'narrow terminal attached')
    return addr


def capture(c,addr,key):
    text = '\n'.join(line.rstrip() for line in c.read(addr).splitlines() if line.strip())
    (c.root/(key+'.txt')).write_text(text, encoding='utf8')
    return text


def run(c,service):
    launcher=setup(c)
    worker=CLI(c,launcher,'host')
    t=worker.address
    sid=worker.read()['nativeId']
    worker.issue('send',text='RESUME_PROOF_SOURCE LAB_STREAM')
    await_value(lambda:'物流模組' in worker.read()['turns'][-1]['answer'],'partial text')
    assert worker.read()['state']=='working'
    worker.ready()
    assert 'submissions' in worker.read()['turns'][0]['answer']
    print('PASS streaming in desktop snapshot',flush=True)
    first=narrow(c,t,'phone1',42)
    worker.issue('send',text='LAB_BLOCK')
    await_value(lambda:worker.read().get('nativeWait'),'pending permission')
    card=worker.read()['turns'][-1]
    assert card['tools'][0]['name']=='Write'
    await_value(lambda:'must-not-exist.txt' in c.read(first),'native file card')
    capture(c,first,'approval')
    c.call('kill',first)
    assert c.get(t)['state']=='live'
    second=narrow(c,t,'phone2',38)
    await_value(lambda:'must-not-exist.txt' in c.read(second),'native approval after reconnect')
    print('PASS original approval survived reconnect',flush=True)
    worker.issue('queue',text='LAB_QUEUED',uuid=card['uuid'])
    assert worker.read()['nativeWait']
    c.call('keys',second,'esc')
    await_value(lambda:not worker.read().get('nativeWait'),'write rejection')
    if worker.read()['queuePaused']:
        worker.issue('resume',uuid=worker.read()['queue'][0]['uuid'])
    await_value(lambda:worker.read()['turns'][-1]['answer']=='ACK_LAB_QUEUED','queued reply')
    worker.ready()
    assert not (service.project/'must-not-exist.txt').exists()
    assert len(worker.read()['turns'])==3
    print('PASS refusal, queue, no duplicate rows',flush=True)
    worker.issue('send',text='LAB_DEV_ASK')
    await_value(lambda:'超商取貨' in c.read(second),'question')
    await_value(lambda:worker.read().get('nativeWait'),'question in Timeline')
    capture(c,second,'question')
    c.call('keys',second,'down')
    await_value(lambda:'❯ 2. 超商取貨' in c.read(second),'question choice')
    c.call('keys',second,'enter')
    worker.ready()
    assert worker.read()['turns'][-1]['answer']=='TOOL_RESULT_RETURNED'
    c.send(second,'LAB_FROM_PHONE',False)
    await_value(lambda:worker.read()['turns'][-1]['answer']=='ACK_LAB_FROM_PHONE','mobile input')
    worker.ready()
    assert worker.read()['turns'][-1]['text']=='LAB_FROM_PHONE'
    print('PASS native Chinese question and mobile input',flush=True)
    worker.issue('send',text='/lab-ship')
    await_value(lambda:worker.read()['turns'][-1]['answer']=='ACK_LAB_SKILL_NATIVE','skill')
    worker.ready()
    assert len(worker.read()['turns'])==6 and worker.read()['turns'][-1]['skill']=='lab-ship'
    capture(c,second,'skill')
    print('PASS desktop skill',flush=True)
    c.send(second,'/lab-ship',False)
    await_value(lambda:len(worker.read()['turns'])==7 and worker.read()['turns'][-1]['answer']=='ACK_LAB_SKILL_NATIVE','mobile Skill')
    worker.ready()
    assert worker.read()['turns'][-1]['text']=='/lab-ship'
    capture(c,second,'native-skill')
    worker.issue('send',text='LAB_FILE_WRITE')
    path=service.project/'shipping.md'
    assert path.parent==c.root/'synthetic-project' and not path.exists()
    await_value(lambda:worker.read().get('nativeWait') and 'shipping.md' in c.read(second),'native approval')
    preview=capture(c,second,'create')
    assert 'Review: pending' in preview and '❯ 1. Yes' in preview
    c.call('keys',second,'enter')
    worker.ready()
    assert path.read_text(encoding='utf8')=='# Shipping\n\nReview: pending\n'
    assert worker.read()['turns'][-1]['tools'][0]['status']=='ok'
    print('PASS native Skill and scoped approval from the 38-column client',flush=True)
    worker.issue('send',text='LAB_HOLD')
    await_value(lambda:any('LAB_HOLD' in x for x in service.prompts),'hold')
    time.sleep(.5)
    worker.issue('stop',uuid=worker.read()['turns'][-1]['uuid'])
    await_value(lambda:worker.read()['turns'][-1]['status']=='interrupted','interrupted')
    print('PASS native cancel',flush=True)
    c.send(second,'LAB_RESUME',False)
    await_value(lambda:worker.read()['turns'][-1]['answer']=='ACK_LAB_RESUME','manual resume')
    worker.ready()
    completed=worker.read()['turns']
    n=len(completed)
    c.send(second,'/exit',False)
    await_value(lambda:c.get(t)['state']!='live','native exit')
    assert not worker.file.exists()
    w=CLI(c,launcher,'continued',sid)
    assert sid==w.read()['nativeId'] and any('LAB_FROM_PHONE' in r['text'] for r in w.read()['turns'])
    restored=w.read()['turns']
    expected=[r['text'] for r in completed]
    assert [r['text'] for r in restored]==expected, [r['text'][:64] for r in restored]
    assert restored[1]['status']=='interrupted' and restored[1]['tools'][0]['name']=='Write'
    print('PASS restored',len(w.read()['turns']),'rows after',n,'turns')
    w.issue('send',text='LAB_RETURN')
    w.ready()
    assert w.read()['turns'][-1]['answer']=='ACK_LAB_RETURN' and service.context_checks[-1]==1
    print('PASS same session resumed, prior context present exactly once')
    w.issue('send',text='LAB_WAIT')
    await_value(lambda:'LAB_WAIT' in service.prompts[-1] and
                not w.read()['turns'][-1].get('stagedAt'),'running steer target')
    w.issue('steer',uuid=w.read()['turns'][-1]['uuid'],text='LAB_CLARIFY')
    await_value(lambda:w.read()['turns'][-1]['answer']=='ACK_LAB_CLARIFY','next-turn steer',20)
    w.ready()
    assert sum(r['text']=='LAB_CLARIFY' for r in w.read()['turns'])==1
    assert not any(r.get('followups') for r in w.read()['turns'])
    print('PASS native steer following an ordinary running response appears exactly once')
    c.send(w.address,'LAB_HOLD',False)
    await_value(lambda:w.read()['state']=='working' and 'LAB_HOLD' in service.prompts[-1],'terminal turn')
    time.sleep(.3)
    c.call('keys',w.address,'esc')
    await_value(lambda:w.read()['state']=='done' and w.read().get('nativeWait'),'native Stop gate')
    w.issue('send',text='LAB_WOULD_REPLAY',accept=False)
    # Claude restores the cancelled prompt into its own composer. Only the
    # test operator clears that synthetic text. The Mod must leave it alone.
    time.sleep(.5)
    c.call('keys',w.address,'ctrl+u')
    time.sleep(.3)
    c.send(w.address,'LAB_MANUAL',False)
    await_value(lambda:w.read()['turns'][-1]['answer']=='ACK_LAB_MANUAL','terminal recovery')
    w.ready()
    w.issue('send',text='LAB_AFTER')
    await_value(lambda:w.read()['turns'][-1]['answer']=='ACK_LAB_AFTER','desktop recovery')
    assert not any('LAB_WOULD_REPLAY' in p for p in service.prompts)
    print('PASS terminal Stop requires manual input and then unlocks the desktop')
    home=Path(c.env['HERDR_APP_HOME'])
    native=home/'data'/'timeline-terminal-chat'/'native'
    bridge=next(b for b in native.glob('cli-*/bridge') if json.loads((b/'binding.json').read_text())['session']==w.session)
    assert native.is_relative_to(c.root) and c.root.name.startswith(c.session+'-')
    # Repeated clears rotate the worker's mailbox even before the first turn.
    for _ in range(2):
        old=w.read()
        c.send(w.address,'/clear',False)
        def rebound():
            try:
                fresh=w.read()
                return fresh['session']!=old['session'] and c.get(w.address)['labels']['timeline.session']==fresh['session']
            except (FileNotFoundError,KeyError,PermissionError):
                return False
        await_value(rebound,'new binding',15)
        fresh=w.read()
        assert fresh['nativeId']!=old['nativeId'] and fresh['pid']==old['pid']
        assert not fresh['turns'] and not fresh['queue'] and not fresh['receipts'] and not fresh.get('locked')
        w.session=fresh['session']
        w.issue('send',text='LAB_WOULD_REPLAY',accept=False,overrides=dict(session=old['session']))
    w.issue('send',text='LAB_NEXT')
    w.ready()
    assert len(w.read()['turns'])==1 and w.read()['turns'][0]['answer']=='ACK_LAB_NEXT'
    assert not any('LAB_WOULD_REPLAY' in p for p in service.prompts)
    print('PASS consecutive native clears reject stale submissions and resume without a new process')
    bridge.rename(bridge.with_name('gone'))
    await_value(lambda:w.read().get('locked'),'lost plugin connection',20)
    assert 'terminal' in w.read()['nativeWait']
    w.issue('send',text='LAB_WOULD_REPLAY',accept=False)
    c.send(w.address,'LAB_KEEP_NATIVE',False)
    await_value(lambda:'ACK_LAB_KEEP_NATIVE' in c.read(w.address),'terminal still usable')
    assert not any('LAB_WOULD_REPLAY' in p for p in service.prompts)
    print('PASS losing the bridge locks Timeline but leaves the actual CLI usable')


if __name__=='__main__':
    with guard_settings(),Core() as c,fixture(c) as service:
        run(c,service)
