"""Exercise the native Bash callback on synthetic input in a disposable Windows Core."""
import json
import os
from pathlib import Path

from alpha_failover import Worker, await_value, decision
from fixture import fixture
from sandbox import Core, HERE, guard_settings


class ShellWorker(Worker):
    def __init__(self, core):
        home = Path(core.env['HERDR_APP_HOME'])
        command = core.run('probe',core.node,HERE/'alpha.mjs','--offline','--shell','--app-home',home)
        self.address = json.loads(command)['address']
        core.await_output(self.address,'READY')
        self.file = next((home/'data/timeline-terminal-chat/sdk').glob(self.address+'-*.json'))
        state = self.read()
        self.session = state['session']
        assert state['offline'] and state['shell'] and not state['files']

    def review(self):
        def check():
            view = self.read()
            if view.get('approval'):
                return view['approval']
            if view['state'] != 'working':
                raise AssertionError(view['turns'][-1])
        return await_value(check, 'Timeline command review')


def exercise(core, server):
    worker = ShellWorker(core)
    project = server.project
    (project/'synthetic-item.md').write_text('Example',encoding='utf8')
    requests = [('LAB_SHELL_PWD','pwd','synthetic-project'),('LAB_SHELL_LIST','ls -1','synthetic-item.md')]
    for tag,command,marker in requests:
        count = len(server.prompts)
        worker.issue('send',text=tag)
        card = worker.review()
        assert [name for name in server.claude_tools if name!='DeferredToolPlaceholder']==['Bash'], server.claude_tools
        assert card['name']=='Bash' and card['input']['command']==command and Path(card['path'])==project
        assert len(server.prompts)==count+1
        worker.issue('decide',**decision(card))
        await_value(lambda:worker.read()['state']=='done','command result')
        op = worker.read()['turns'][-1]['tools'][-1]
        assert op['status']=='ok' and marker in op['output'],op
        assert len(server.prompts)==count+2 and marker in server.prompts[-1]
        print('PASS shell-only mode, per-command approval, native result for',command)
    worker.issue('send',text='LAB_SHELL_PWD')
    card = worker.review()
    worker.issue('decide',**(decision(card) | {'allow':False}))
    await_value(lambda:worker.read()['state']=='done','decline')
    denied = worker.read()['turns'][-1]['tools'][-1]
    assert denied['status']=='denied' and 'synthetic-project' not in denied['output']
    print('PASS rejected command did not run')
    core.send(worker.address,'LAB_SHELL_PWD',wait=False)
    await_value(lambda:worker.read()['turns'][-1]['role']=='peer' and worker.read()['state']=='done','peer rejection')
    assert worker.read()['turns'][-1]['tools'][-1]['status']=='denied'
    assert len(server.prompts)==8
    print('PASS peer denied, 4 turns and 4 tool results')


if __name__=='__main__':
    if os.name!='nt' or not __debug__:
        raise SystemExit('Requires Windows with assertions enabled')
    with guard_settings(),Core() as core,fixture(core) as provider:
        exercise(core,provider)
