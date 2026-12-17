"""Real SDK background Agents and shell tasks, private Core and loopback model."""
from alpha_controls import Client, wait
from fixture import fixture
from sandbox import Core, guard_settings


def start(cl, server, name):
    before = cl.read()
    ids = {t['id'] for t in before['controls']['tasks']}
    calls = len(server.prompts)
    tag = 'LAB_DEV_BG' if name == 'Agent' else 'LAB_DEV_BG_SHELL'
    request = cl.send('send', text=tag)['receipt']['uuid']
    d = wait(cl.read, lambda s: s['state'] != 'working', name + ' approval')
    a = d.get('approval')
    assert a and a['name'] == name and a['turn'] == request and a['input']['run_in_background']
    if name == 'Agent':
        assert a['input']['model'] == 'haiku' and a['input']['effort'] == 'low'
    else:
        assert a['input']['command'] == 'sleep 3 && pwd'
    cl.send('decide', uuid=request, approval=a['id'], toolId=a['toolId'], allow=True)
    # The main SDK turn must finish while the child is still running.
    d = cl.done()
    [user] = d['turns'][len(before['turns']):]
    assert user['uuid'] == request and user['role'] == 'user' and user['status'] == 'done'
    assert user['answer'] == 'TOOL_RESULT_RETURNED'
    [task] = [t for t in d['controls']['tasks'] if t['id'] not in ids]
    assert task['background'] and task['id'] and task['run'] and task['status'] == 'running'
    if name == 'Agent':
        wait(cl.read, lambda _: any('LAB_BG_CHILD' in p for p in server.prompts[calls:]), 'child started')
    return request, task


def check_task(d, task, status):
    [finished] = [t for t in d['controls']['tasks'] if t['id'] == task['id']]
    assert finished['status'] == status and finished['run'] == task['run'], finished


def check_report(report, request, task):
    assert report['role'] == 'task' and report['status'] == 'done' and report['answer'] == 'ACK_PLAIN'
    assert report['runs'] == [task['run']] and report['origins'] == [request]


def exercise(cl, server, name, stop):
    n, calls = len(cl.read()['turns']), len(server.prompts)
    request, task = start(cl, server, name)
    if stop:
        change = cl.send('configure', change={'stopTask': task['id']})
        assert not change.get('controlError'), change.get('controlError')
    status = 'stopped' if stop else 'completed'
    # The SDK stops Bash silently, but stopping an Agent triggers a new assistant turn.
    report_expected = name == 'Agent' or not stop
    d = wait(cl.read, lambda s: s['state'] == 'done' and len(s['turns']) >= n+1+report_expected and
             any(t['id'] == task['id'] and t['status'] == status for t in s['controls']['tasks']), name + ' ' + status)
    check_task(d, task, status)
    if report_expected:
        check_report(d['turns'][n+1], request, task)
        assert task['id'] in server.prompts[-1]
        if name == 'Agent':
            assert ('Background review finished' in server.prompts[-1]) == (not stop)
    followup = cl.send('send', text='LAB_RECOVER')['receipt']['uuid']
    turns = cl.done()['turns'][n:]
    expected = ['user', 'task', 'user'] if report_expected else ['user', 'user']
    assert [t['role'] for t in turns] == expected
    assert turns[-1]['uuid'] == followup and turns[-1]['answer'] == 'ACK_LAB_RECOVER'
    assert len(server.prompts) == calls + 3 + (name == 'Agent') + report_expected
    print('PASS background', name, status, 'and one follow-up')


def during_permission(cl, server):
    # A task finished while a tool is still waiting can be handled inside the
    # original SDK turn. There need not be a separate notification result.
    n = len(cl.read()['turns'])
    request, task = start(cl, server, 'Bash')
    writer = cl.send('send', text='LAB_FILE_WRITE')['receipt']['uuid']
    d = wait(cl.read, lambda s: s.get('approval') and
             any(t['id'] == task['id'] and t['status'] == 'completed' for t in s['controls']['tasks']),
             'background task while reviewing')
    a = d['approval']
    assert a['name'] == 'Write' and a['turn'] == writer
    cl.send('decide', uuid=writer, approval=a['id'], toolId=a['toolId'], allow=False)
    cl.done()
    assert not (server.project / 'shipping.md').exists()
    followup = cl.send('send', text='LAB_RECOVER')['receipt']['uuid']
    d = wait(cl.read, lambda s: s['state'] == 'done' and s['turns'][-1]['uuid'] == followup, 'after tool denial')
    users = [t for t in d['turns'][n:] if t['role'] == 'user']
    assert [t['uuid'] for t in users] == [request, writer, followup]
    assert users[-1]['answer'] == 'ACK_LAB_RECOVER'
    print('PASS background shell finished during approval and one follow-up')


def overlap(cl, server, count):
    # Hold a foreground response across task completions. Each callback needs its
    # own result before the worker may hand the queued message to the SDK.
    n, calls = len(cl.read()['turns']), len(server.prompts)
    jobs = [start(cl, server, 'Bash') for _ in range(count)]
    active = cl.send('send', text='LAB_WAIT')['receipt']['uuid']
    queued = cl.send('queue', uuid=active, text='LAB_NEXT')['receipt']['queued']
    d = wait(cl.read, lambda s: s['state'] == 'done' and s['turns'][-1]['uuid'] == queued, 'queued follow-up')
    assert not d['queue'] and not d['queuePaused']
    foreground, *reports, followup = d['turns'][n+count:]
    assert foreground['uuid'] == active and foreground['answer'] == 'ACK_LAB_WAIT'
    assert len(reports) == count
    for request, task in jobs:
        check_task(d, task, 'completed')
        [report] = [t for t in reports if task['run'] in t['runs']]
        check_report(report, request, task)
    assert followup['role'] == 'user' and followup['answer'] == 'ACK_LAB_NEXT'
    assert len(server.prompts) == calls + 3*count + 2
    print(f'PASS background shell reports ({count}) during a foreground request and queued follow-up')


if __name__ == '__main__':
    with guard_settings(), Core() as core, fixture(core) as server:
        client = Client(core, '--develop', '--save')
        try:
            for name in ('Agent', 'Bash'):
                for stop in (False, True):
                    exercise(client, server, name, stop)
            for count in (1, 2):
                overlap(client, server, count)
            during_permission(client, server)
        except Exception:
            print(core.read(client.worker)[-800:])
            raise
