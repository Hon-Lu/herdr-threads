"""Resume one native CLI with more turns than fit in a desktop or SSH snapshot.
Runs against two test Cores and the local HTTP fixture. Never sends to a live provider."""
import json
import os

from alpha_failover import await_value
from alpha_remote import pipe_test
from alpha_remote_full import Remote
from alpha_ssh import loopback
from cli_proof import CLI, setup
from fixture import fixture


def verify(data, read, expected):
    assert data['harness']=='cli' and data['offline'] and data['omitted'] and len(data['turns'])<=120
    turns = []
    for index in data['pages']:
        page = read(data['nativeId']+'-page-'+index['id']+'.json')
        assert page['owner']==data['nativeId'] and page['id']==index['id']
        assert page['offset']==len(turns) and len(page['turns'])==index['count']
        turns.extend(page['turns'])
    assert len(turns)==data['omitted']
    turns.extend(data['turns'])
    assert [t['text'] for t in turns]==expected
    assert len({t['uuid'] for t in turns})==len(expected)
    assert all(t['status']=='done' and t['answer']=='ACK_'+t['text'].split()[-1] for t in turns)
    return [t['uuid'] for t in turns]


def exercise(c, remote_session, disconnect, reconnect, *, server):
    assert server.session==remote_session and c.session!=server.session and c.root==server.root
    with fixture(server) as service:
        launcher = setup(server)
        first = CLI(server,launcher,'original')
        sid = first.read()['nativeId']
        prompts = ['RESUME_PROOF_SOURCE LAB_HISTORY_0'] + [f'LAB_HISTORY_{n}' for n in range(1,125)]
        for i,text in enumerate(prompts):
            first.issue('send', text=text)
            first.ready()
            done = first.read()['turns'][-1]
            assert done['text']==text and done['status']=='done'
            if (i+1)%25==0:
                print('Original turns',i+1,flush=True)
        server.send(first.address,'/exit',False)
        await_value(lambda:server.get(first.address)['state']!='live','first exit')
        count = len(service.prompts)
        second = CLI(server,launcher,'resumed',sid)
        ids = verify(second.read(),lambda f:json.loads((second.file.parent/f).read_text(encoding='utf-8')),prompts)
        assert len(service.prompts)==count
        print('PASS local resume includes all 125 turns without a provider request',flush=True)
        server.send(second.address,'/exit',False)
        await_value(lambda:server.get(second.address)['state']!='live','second exit')
        view = Remote(c,service)
        view.route['receiver'] = launcher.with_name('ssh-deliver.mjs').as_posix()
        (view.local/'sdk-remotes.json').write_text(json.dumps({view.machine:view.route}),encoding='utf8')
        try:
            probe = c.call('exec','--on',view.machine,'--cwd',c.root,'--',c.node,launcher,'--probe','--remote')
            metadata = json.loads(probe.stdout)
            assert metadata['fixture'] and any(r['id']==sid for r in metadata['sessions'])
            result = c.call('run','--on',view.machine,'--bg','--cwd',c.root,
                            '--',c.node,launcher,'--run',metadata['key'],'--remote','--cli','--resume',sid)
            view.address = json.loads(result.stdout)['address'].split('/')[-1]
            view.target = view.machine+'/'+view.address
            labels = await_value(lambda:c.get(view.target).get('labels',{}).get('timeline.pid'),'remote worker',20)
            view.pid = int(labels)
            view.snapshot = view.base/f'{view.address}-{view.pid}.json'
            view.session = view.read()['session']
            data = view.wait(lambda s:not s.get('locked') and not s.get('nativeWait'))
            def page(file):
                return json.loads(c.call('file','read','--on',view.machine,view.base/file,timeout=8).stdout)
            assert verify(data,page,prompts)==ids
            disconnect()
            reconnect()
            assert verify(view.read(),page,prompts)==ids
            assert len(service.prompts)==count
            print('PASS same 125 UUIDs over SSH before and after reconnect',flush=True)
            view.send('send',text='LAB_RETURN')
            verify(view.done(),page,prompts+['LAB_RETURN'])
            assert service.context_checks[-1]==1
            print('PASS one new message with exactly one copy of the earliest context',flush=True)
        finally:
            view.close()


if __name__=='__main__':
    if os.name!='nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    pipe_test(exercise,transport=loopback,with_server=True)
