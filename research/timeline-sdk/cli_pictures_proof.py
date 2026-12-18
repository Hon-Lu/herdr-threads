"""Offline native Claude picture checks using a synthetic PNG and a real CLI Read."""
import base64
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from alpha_failover import await_value
from cli_proof import CLI, narrow, setup
from fixture import fixture
from sandbox import Core, guard_settings

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJYkAAAAASUVORK5CYII=')


def remote_photo(view):
    assert view.data.get('pictureMode')=='reference'
    before = len(view.data['turns'])
    view.send('send', text='[Image 1]', formats=['png'], picture=PNG)
    ready = view.wait(lambda s: s['state']=='done' and len(s['turns']) == before+1)
    row = ready['turns'][-1]
    assert row['text']=='[Image 1]' and len(row['images'])==1
    saved = Path(row['images'][0])
    assert saved.parent == view.base and saved.name.startswith(ready['nativeId']+'-')
    assert saved.read_bytes() == PNG and saved.as_posix() in view.server.prompts[-1]
    assert not any(view.local.glob('sdk/*.png'))
    print('PASS native picture-only SSH upload once, verified exact bytes on Claude host')


def run(core, service):
    launcher = setup(core)
    worker = CLI(core, launcher, 'photos')
    state = worker.read()
    assert state['pictures'] and state['pictureMode'] == 'reference'
    native = state['nativeId']
    receipt = str(uuid4())
    staged = worker.file.parent / f'{worker.session}-{receipt}-0.png'
    saved = worker.file.parent / f'{native}-{receipt}-0.png'
    assert staged.is_relative_to(core.root) and saved.is_relative_to(core.root)
    assert not staged.exists() and not saved.exists()
    staged.write_bytes(PNG)
    prompt = 'LAB_FILE_READ [Image 1]'

    def read_picture(tag, project):
        assert tag == 'LAB_FILE_READ' and project == core.root / 'synthetic-project'
        assert saved.as_posix() in service.prompts[-1] and saved.read_bytes() == PNG
        return 'Read', {'file_path': str(saved)}

    with patch('fixture.file_request', read_picture):
        worker.issue('send', text=prompt, formats=['png'], overrides=dict(id=receipt))
        await_value(lambda: worker.read().get('nativeWait') or worker.read()['state']=='done',
                    'Read picture or request approval', 16)
        if worker.read()['state'] != 'done':
            # Only approve the exact staged PNG inside the disposable Core.
            def expected():
                screen = core.read(worker.address)
                return '❯ 1. Yes' in screen and receipt in screen.replace('\n','').replace(' ', '')
            await_value(expected, 'review Read for the staged picture', 8)
            core.call('keys', worker.address, 'enter')
        worker.ready()
        turns = worker.read()['turns']
        assert len(turns) == 1 and turns[0]['text']==prompt, turns
        assert turns[0]['images'] == [saved.as_posix()] and not staged.exists()
        assert turns[0]['tools'][0]['status']=='ok', turns
        assert any('"type": "image"' in request and 'image/png' in request for request in service.prompts)
        print('PASS native desktop prompt once, Claude Read returned an actual PNG to the loopback model')

    # A second, narrow Herdr client sends a path as a native terminal paste.
    # Its original location must never be reused as a Timeline preview path.
    phone = narrow(core,worker.address,'phone',42)
    phone_input = service.project/'mobile.png'
    phone_input.write_bytes(PNG)
    core.send(phone, str(phone_input), False)
    await_value(lambda: len(worker.read()['turns'])==2, 'native photo paste')
    worker.ready()
    row = worker.read()['turns'][-1]
    assert row['text']=='[Image 1]' and len(row['images'])==1, row
    preview = Path(row['images'][0])
    assert preview.parent==saved.parent and preview.read_bytes()==PNG
    print('PASS picture sent through 42-column native terminal appears in the same Timeline')
    core.send(phone, '/exit', False)
    await_value(lambda: core.get(worker.address)['state']!='live', 'native exit')
    assert saved.read_bytes() == PNG and not preview.exists()
    again = CLI(core, launcher, 'continued', native)
    history = again.read()['turns']
    assert len(history)==2 and history[0]['text']==prompt and history[0]['images']==[saved.as_posix()], history
    assert history[1]['text']=='[Image 1]' and Path(history[1]['images'][0]).read_bytes()==PNG, history[1]
    print('PASS native picture and clean prompt restored together')


if __name__ == '__main__':
    with guard_settings(), Core() as c, fixture(c) as service:
        run(c, service)
