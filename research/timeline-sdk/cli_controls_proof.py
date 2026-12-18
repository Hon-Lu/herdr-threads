"""Verify native dialog actions and task lifecycle on a disposable Claude CLI.
No account or upstream requests. Only our synthetic workspace accepts keys.
"""
from cli_proof import CLI, setup, capture
from alpha_failover import await_value
from fixture import fixture
from sandbox import Core, guard_settings
import time


def run(c, server):
    launcher = setup(c)
    w = CLI(c, launcher, 'controls')
    t = w.address
    controls = w.read()['controls']
    names = [x['name'] for x in controls['commands']]
    assert 'lab-ship' in names and 'model' not in names
    print('Available native skills',names,flush=True)
    assert set(controls['panels'])=={'model','permissions','tasks','effort','status','mcp','skills','usage','config','help'}
    assert 'haiku' in controls['model'] and controls['effort']=='low'
    assert controls['mode']=='default'
    before = len(server.prompts)
    last = 0
    for panel in ['model','permissions','tasks','effort','status','skills','usage','config','help']:
        w.issue('panel',panel=panel)
        await_value(lambda:w.read().get('nativeWait'),'embedded '+panel)
        s = w.read()
        assert s['nativePanel']==panel and s['nativeWaitId']>last and not s['turns']
        last = s['nativeWaitId']
        time.sleep(.5)
        if panel!='config':
            capture(c,t,'native-'+panel)
        w.issue('panel',panel=panel,accept=False)
        # Some built-in panels first dismiss a focused field on Escape.
        # Send keys only while this synthetic request is still the one open.
        for _ in range(3):
            s = w.read()
            if s.get('nativePanel')!=panel or s.get('nativeWaitId')!=last or not s.get('nativeWait'):
                break
            c.call('keys',t,'escape')
            time.sleep(.9)
        await_value(lambda:not w.read().get('nativeWait') and not w.read().get('nativePanel'),panel+' closed')
        assert not w.read().get('notice'),w.read().get('notice')
        print('PASS panel without a chat turn:',panel,flush=True)
    # --strict-mcp-config leaves no server in this fixture. Claude closes
    # this panel itself and reports the empty list in its own workspace.
    w.issue('panel',panel='mcp')
    await_value(lambda:not w.read().get('nativePanel') and not w.read().get('nativeWait'),'MCP status')
    assert not w.read().get('notice') and len(server.prompts)==before and not w.read()['turns']
    print('PASS MCP with no configured servers',flush=True)
    w.issue('panel',panel='exit',accept=False)
    w.issue('panel',panel='model',text='not an argument',accept=False)
    c.call('keys',t,'shift+tab')
    await_value(lambda:w.read()['controls']['mode']=='acceptEdits','permission mode event')
    print('PASS mode tracking and no model requests for menus',flush=True)
    for tag,kind in [('LAB_DEV_BG_SHELL','shell'),('LAB_DEV_BG','agent')]:
        w.issue('send',text=tag)
        def launched():
            return next((job for job in w.read()['controls']['tasks']
                         if job['summary']==kind and job['status']=='running'),None)
        job=await_value(launched,kind+' job')
        print('PASS running',kind,job['description'],flush=True)
        def finished():
            return any(row['id']==job['id'] and row['status']=='completed'
                       for row in w.read()['controls']['tasks'])
        await_value(finished,kind+' completion')
        await_value(lambda:w.read()['state']=='done' and w.read()['turns'][-1]['role']=='note',
                    'background turn')
        assert w.read()['turns'][-1]['text']=='Background task update'
        print('PASS completed',kind,'attributed to a native task, never the user',flush=True)


if __name__=='__main__':
    with guard_settings(), Core() as c, fixture(c) as server:
        run(c,server)
