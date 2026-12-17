"""Compare synthetic Claude requests in private Core sessions. Byte sizes are not token counts."""
import argparse
import io
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fixture import Handler, fixture
from sandbox import Core, guard_settings

MODES = ['interactive', 'print', 'default', 'preset']
PROMPTS = ['LAB_COST_ONE', 'LAB_COST_TWO']


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf8')


def measure(request, title):
    messages = request.get('messages', [])
    sizes = {key: len(compact(request[key])) if key in request else 0
             for key in ['system', 'tools', 'messages']}
    return {
        'title': title, 'model': request.get('model'),
        'tools_n': len(request.get('tools', [])),
        'has_ask': any(t.get('name') == 'AskUserQuestion' for t in request.get('tools', [])),
        **sizes, 'combined': sum(sizes.values()),
        'history': re.findall(r'(?:ACK_)?LAB_COST_(?:ONE|TWO)', compact(messages).decode('utf8')),
    }


class Meter(Handler):
    """Observe only the local fixture. The CLI also requests a structured session title."""
    def event(self, t, **data):
        if self.title and t == 'content_block_delta':
            # A non-JSON answer causes CLI title retries and skews the request count.
            data['delta']['text'] = '{"title":"Local fixture comparison"}'
        super().event(t, **data)

    def handle_post(self):
        size = int(self.headers.get('content-length', 0))
        if not 0 < size < 4_000_000:
            return self.send_error(400)
        raw = self.rfile.read(size)
        request = json.loads(raw)
        schema = request.get('output_config', {}).get('format', {}).get('schema', {})
        self.title = 'title' in schema.get('properties', {})
        if urlsplit(self.path).path == '/v1/messages':
            self.server.rows.append(measure(request, self.title))
        else:
            self.server.other += 1
        # Reuse the same deterministic text replies as the other SDK probes.
        original = self.rfile
        try:
            self.rfile = io.BytesIO(raw)
            super().handle_post()
        finally:
            self.rfile = original


def interactive(core, address, project):
    core.call('wait', address, '--timeout', 8, check=False)
    screen = core.read(address)
    if 'Yes, I trust this folder' in screen:
        if any(project.iterdir()) or str(project) not in screen or '❯ No, exit' not in screen:
            raise RuntimeError('Unexpected trust prompt')
        time.sleep(2.1)
        core.call('keys', address, 'down')
        time.sleep(.75)
        if '❯ Yes, I trust this folder' not in core.read(address):
            raise RuntimeError('Trust prompt changed')
        core.call('keys', address, 'enter')
        core.await_output(address, 'Haiku')
    # Observe short idle windows on each side of the two turns.
    time.sleep(2)
    if (core.get(address)['status'] or {}).get('state') not in ('idle', 'done'):
        raise RuntimeError('Client not ready')
    for text in PROMPTS:
        if core.send(address, text).returncode:
            raise RuntimeError('Core delivery failed')
        core.await_output(address, 'ACK_' + text)
    time.sleep(2)


def compare(mode, read_only):
    with guard_settings(), Core() as core, fixture(core) as service:
        service.rows, service.other = [], 0
        service.RequestHandlerClass = Meter
        client = Path(__file__).with_name('client.mjs').resolve()
        flags = ['--read-only'] if read_only else []
        address = json.loads(core.run(mode, core.node, client, mode, *flags))['address']
        if mode == 'interactive':
            interactive(core, address, service.project)
        else:
            core.call('wait', address, '--output', 'COST_PASS', '--timeout', 29, check=False)
            if 'COST_PASS' not in core.read(address):
                raise RuntimeError(f'{mode} client failed')
        core.call('kill', address, check=False)
    print(mode, 'other POSTs', service.other, 'messages POSTs', len(service.rows), flush=True)
    for row in service.rows:
        print(json.dumps(row), flush=True)
    main = [row for row in service.rows if not row['title']]
    expected = [[PROMPTS[0]], [PROMPTS[0], 'ACK_' + PROMPTS[0], PROMPTS[1]]]
    if [row['history'] for row in main] != expected:
        raise RuntimeError('Unexpected model call, missing history or duplicate input')
    if any('haiku' not in row['model'] for row in service.rows):
        raise RuntimeError('Unexpected model')
    return main


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--read-only', action='store_true', help='Match Read, Glob and Grep across all clients')
    parser.add_argument('modes', nargs='*', help='interactive, print, default, preset or preset-no-ask')
    args = parser.parse_args()
    modes = args.modes or MODES
    if not set(modes).issubset([*MODES, 'preset-no-ask']):
        parser.error('Unknown mode')
    scratch = Path(os.environ['LAB_SCRATCH']).resolve(strict=True)
    if scratch.is_relative_to(Path.home()) or any(
        (folder / name).exists() for folder in [scratch, *scratch.parents]
        for name in ['.git', '.claude', 'CLAUDE.md', 'CLAUDE.local.md']
    ):
        raise RuntimeError('Use a clean scratch folder outside the profile and repositories')
    results = {mode: compare(mode, args.read_only) for mode in modes}
    if args.read_only and 'print' in results and 'preset' in results:
        if results['print'] != results['preset']:
            raise RuntimeError('Matched-tool results diverged. Inspect request sizes before comparing.')
        print('PASS Both turns of CLI print and SDK preset have matching field sizes.')
