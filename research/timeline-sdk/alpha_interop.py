"""Offline interop in a private Core. CLI and Timeline share only Claude's native session."""
import json
import os
from pathlib import Path
import subprocess as sp
from uuid import uuid4

from alpha_failover import Worker, await_value, decision
from fixture import fixture
from sandbox import Core, FLAGS, HERE, guard_settings


def _native(core, command, *args):
    # Use the worker's own isolated environment and saved profile. Never pass
    # the user's Claude configuration or a real endpoint to CLI or SDK.
    setup = 'import {sandbox} from ' + json.dumps((HERE / 'environment.mjs').as_uri()) + ';\n'
    setup += 'const {work, config, require} = sandbox(true);\n'
    result = sp.run([core.node, '--input-type=module', '-e', setup + command, *args],
                    cwd=core.root, env=dict(core.env, HC_TERMINAL_ID='t1'),
                    creationflags=FLAGS, capture_output=True, encoding='utf8', timeout=35)
    if result.returncode:
        raise RuntimeError('Native fixture failed: ' + result.stderr[-500:])
    return json.loads(result.stdout)


def cli_turn(core, text, session_id=None, *, read=False, sibling=False):
    """Run one local Claude Code turn, wait for exit and return its native ID."""
    session = session_id or str(uuid4())
    reply = _native(core, """
        import {execFileSync} from 'node:child_process';
        import {mkdirSync} from 'node:fs';
        import path from 'node:path';
        const [text, action, session, tools, folder] = process.argv.slice(1);
        const cwd = folder === 'sibling' ? path.join(path.dirname(work), 'other project') : work;
        mkdirSync(cwd, {recursive:true});
        const args = ['-p', text, action, session, '--model', 'haiku', '--effort', 'low',
                      '--output-format', 'json', '--strict-mcp-config', '--setting-sources', '',
                      '--no-chrome', '--permission-mode', 'default', '--tools', tools];
        if (tools === 'Read') args.push('--allowedTools', 'Read');
        const output = execFileSync(config.claude, args, {
            cwd, env:process.env, windowsHide:true, timeout:27000,
            stdio:['ignore','pipe','pipe'], encoding:'utf8'
        });
        process.stdout.write(output);
    """, text, '--resume' if session_id else '--session-id', session, 'Read' if read else '',
        'sibling' if sibling else 'default')
    assert reply['session_id'] == session and not reply['is_error'], reply.get('subtype')
    return session


def messages(core, session_id):
    return _native(core, """
        import {pathToFileURL} from 'node:url';
        const {getSessionMessages} = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')));
        const messages = await getSessionMessages(process.argv[1], {dir:work, includeSystemMessages:true});
        console.log(JSON.stringify(messages));
    """, session_id)


def list_sessions(core, name):
    home = Path(core.env['HERDR_APP_HOME'])
    address = json.loads(core.run(name, core.node, HERE / 'alpha.mjs',
                                  '--offline', '--app-home', home, '--list'))['address']
    await_value(lambda: core.get(address).get('state') != 'live', 'native session listing')
    return core.read(address)


def stop(core, worker):
    core.call('kill', worker.address)
    await_value(lambda: core.get(worker.address).get('state') != 'live', 'stopped worker')


def restored(worker, session, texts):
    d = worker.read()
    assert d['nativeId'] == session and d['session'] != session
    assert not d.get('approval') and not d['queue'] and d['state'] == 'idle'
    assert [r['text'] for r in d['turns']] == texts
    assert all(r['role'] == 'user' and r['restored'] and r['status'] == 'done' for r in d['turns'])
    return d['turns']


def exercise(core, server):
    first = '請先記得物流設定。 RESUME_PROOF_SOURCE LAB_ORIGINAL'
    second = '請接續剛才的討論。 LAB_SECOND'
    third = '請查看今天的配送規則。 LAB_FILE_READ'
    fourth = '再檢查一次。 LAB_FILE_READ'
    session = cli_turn(core, first)
    assert server.context_checks == [1]
    home = Path(core.env['HERDR_APP_HOME'])
    assert not (home / 'data/timeline-terminal-chat/sdk-history' / (session + '.json')).exists()
    listing = list_sessions(core, 'list-cli')
    assert session in listing and 'native' in listing and 'RESUME_PROOF_SOURCE' not in listing, listing
    print('PASS session created by CLI appears without a Timeline checkpoint')

    sdk = Worker(core, 'resume-cli', '--resume', session)
    original, = restored(sdk, session, [first])
    assert original['answer'] == 'ACK_LAB_ORIGINAL' and server.context_checks == [1]
    sdk.issue('send', text=second)
    await_value(lambda: sdk.read()['state'] == 'done', 'SDK follow-up')
    assert sdk.read()['turns'][-1]['answer'] == 'ACK_LAB_SECOND'
    stop(core, sdk)
    assert server.context_checks == [1, 1]
    print('PASS Timeline opened without a request, then sent one explicit follow-up')

    # Advance the native history while the previous UI snapshot is stale.
    # The synthetic Read requires two model requests, one for each side of
    # the tool call. Neither is a second user turn in the projection.
    target = server.project / 'shipping.md'
    target.write_text('PRIVATE_FIXTURE_CONTENT', encoding='utf8')
    cli_turn(core, third, session, read=True)
    assert len(server.prompts) == 4 and 'PRIVATE_FIXTURE_CONTENT' in server.prompts[-1]
    target.write_text('FILE_CHANGED_AFTER_READ', encoding='utf8')
    assert session in list_sessions(core, 'list-updated')
    resumed = Worker(core, 'resume-updated', '--resume', session, '--develop')
    rows = restored(resumed, session, [first, second, third])
    assert sdk.session != resumed.session
    assert len(server.prompts) == 4
    assert [r['answer'] for r in rows] == ['ACK_LAB_ORIGINAL', 'ACK_LAB_SECOND', 'TOOL_RESULT_RETURNED']
    assert [(op['name'], op['status']) for op in rows[-1]['tools']] == [('Read', 'ok')]
    assert 'PRIVATE_FIXTURE_CONTENT' not in json.dumps(rows)
    assert 'FILE_CHANGED_AFTER_READ' not in json.dumps(rows)
    print('PASS CLI activity superseded the previous Timeline view and historical Read stayed inert')

    # The CLI allowed Read only for that invocation. This active SDK turn
    # must obtain a new local decision and cannot reuse historical consent.
    resumed.issue('send', text=fourth)
    card = resumed.permission()
    assert card['name'] == 'Read' and len(server.prompts) == 5
    assert card['toolId'] != rows[-1]['tools'][0]['id']
    resumed.issue('decide', **(decision(card) | {'allow': False}))
    await_value(lambda: resumed.read()['state'] == 'done', 'denied read')
    assert resumed.read()['turns'][-1]['tools'][0]['status'] == 'denied'
    assert 'FILE_CHANGED_AFTER_READ' not in server.prompts[-1]
    stop(core, resumed)
    assert server.context_checks == [1] * 6
    history = messages(core, session)
    assert all(row['session_id'] == session for row in history)
    assert len({row['uuid'] for row in history}) == len(history)
    content = json.dumps(history, ensure_ascii=False)
    assert all(content.count(text) == 1 for text in (first, second, third, fourth))
    print('PASS CLI → Timeline → CLI → Timeline. Four original prompts, no duplicates or inherited approval')

    # Native lookups may search other folders by ID. Neither the picker nor a
    # direct --resume should cross the selected project boundary.
    other = cli_turn(core, 'LAB_OTHER', sibling=True)
    listed = list_sessions(core, 'list-this-folder')
    assert other not in listed and session in listed
    address = json.loads(core.run('wrong-project', core.node, HERE / 'alpha.mjs',
                                  '--offline', '--app-home', home, '--resume', other))['address']
    await_value(lambda: core.get(address).get('state') != 'live', 'wrong folder rejection')
    output = core.read(address)
    assert 'READY' not in output and 'unavailable in this folder' in output, output[-300:]
    assert len(server.prompts) == 7
    print('PASS another project was excluded from the listing and refused by native ID')


def unavailable_cache(core, server):
    session = cli_turn(core, 'RESUME_PROOF_SOURCE LAB_FIRST')
    # A file in place of the view-cache directory forces real read and write
    # failures, without changing permissions or the native Claude profile.
    cache = Path(core.env['HERDR_APP_HOME']) / 'data/timeline-terminal-chat/sdk-history'
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text('not a directory', encoding='utf8')
    worker = Worker(core, 'no-cache', '--resume', session)
    restored(worker, session, ['RESUME_PROOF_SOURCE LAB_FIRST'])
    worker.issue('send', text='LAB_SECOND')
    await_value(lambda: worker.read()['state'] == 'done', 'send without a view cache')
    stop(core, worker)
    reopened = Worker(core, 'without-cache', '--resume', session)
    turns = restored(reopened, session, ['RESUME_PROOF_SOURCE LAB_FIRST', 'LAB_SECOND'])
    assert [r['answer'] for r in turns] == ['ACK_LAB_FIRST', 'ACK_LAB_SECOND']
    assert server.context_checks == [1, 1]
    print('PASS native resume, send and reopen work without a writable Timeline cache')


if __name__ == '__main__':
    if os.name != 'nt' or not __debug__:
        raise SystemExit('Run on Windows with assertions enabled')
    with guard_settings(), Core() as c, fixture(c) as endpoint:
        exercise(c, endpoint)
    with guard_settings(), Core() as c, fixture(c) as endpoint:
        unavailable_cache(c, endpoint)
