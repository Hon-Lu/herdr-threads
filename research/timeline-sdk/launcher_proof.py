"""New tab acceptance in alpha_proof.py's hidden, offline App only."""
import subprocess
import time

from sandbox import FLAGS, HERE


DRIVER = """
    cx.spawn(async task => {
      for (;;) {
        const text = await readTextFile(appHome() + "/lab-sdk-start.json");
        if (text) this.labStart = JSON.parse(text);
        await task.sleep(100);
      }
    });
    const instance = Date.now();
    cx.timer.every(140, cx => {
      if (this.runtime?.fixture && this.sdkTarget() && !this.sdk) this.openSDK(cx);
      const s = this.sdk;
      const req = this.labStart;
      if (s?.ready && s.runtime?.fixture && req?.space === this.space && req?.id !== this.labId) {
        this.labId = req.id;
        switch (req.mode) {
          case "cli": if (!s.cli) throw Error("Expected native Timeline by default"); break;
          case "save": s.cli = false; changeOption(s, "save"); break;
          case "tools":
            for (const key of ["develop", "trusted", "mcp"]) changeOption(s, key);
            break;
          case "history": if (!req.native) s.cli = false; s.history = true; break;
          case "resume": selectSession(s, s.sessions[0]); break;
          case "start":
            if (s.develop && !req.development) changeOption(s, "develop");
            if (s.cli || s.save || s.resume) this.start(false, cx);
            return;
        }
        cx.notify();
      }
      const state = {instance, space: this.space, fixture: this.runtime?.fixture, ready: s?.ready,
        failure: s?.failure, action: this.labId, selected: s?.resume?.id};
      const key = JSON.stringify(state);
      if (this.startKey !== key) { this.startKey = key; setShared("lab.start", state); }
    });
"""


class Launcher:
    def __init__(self, core, home, read, save, wait, machine=None, cli=False, development=False):
        self.machine, self.cli, self.development = machine, cli, development
        self.core, self.home, self.save, self.wait = core, home, save, wait
        self.state = lambda: read(home / 'shared.json').get('lab.start', {})
        assert core.session.startswith('tslab') and home.name == 'HERDR_APP_HOME'
        assert home.parent.name.startswith(core.session + '-')
        if machine:
            assert machine=='rtpeer' and core.root.name.startswith('tslab')
        else:
            assert home == core.root / 'HERDR_APP_HOME'
            if cli:
                from cli_proof import seed
                seed(core)
            subprocess.run([core.node, str(HERE / 'setup-sdk.mjs'), '--app-home', str(home),
                            '--sdk-root', core.config['sdkRoot'], '--claude', core.config['claude'], '--fixture'],
                           cwd=core.root, env=core.env, check=True, creationflags=FLAGS, timeout=15)
        marker = read(core.root / 'HERDR_APP_HOME' / 'data' / 'timeline-terminal-chat' / 'runtime' / 'current.json')
        assert marker['fixture']
        script = home / 'mods' / 'threads-new' / 'main.js'
        source = script.read_text(encoding='utf8')
        at = '    if (checking()) return;'
        assert source.count(at) == 1
        source = 'import { changeOption } from "./sdk-launch.js";\n' + source.replace(at, at + DRIVER)
        script.write_text(source, encoding='utf8', newline='\r\n')

    def start(self, do, run, snap, extra):
        previous = self.state().get('instance')
        initial = do('space.new', folder=str(self.core.root), name='Workspace', tab='Terminal', focus=True,
                     **({'machine':self.machine} if self.machine else {}))
        space = initial['space']

        def ready():
            state = self.state()
            if state.get('instance') == previous or state.get('space') != space:
                return False
            assert not state.get('failure'), state
            return state.get('ready') and state.get('fixture')

        def act(mode):
            req = dict(space=space, id=str(time.monotonic_ns()), mode=mode, native=self.cli, development=self.development)
            self.save(self.home / 'lab-sdk-start.json', req)
            if mode != 'start':
                self.wait(lambda: self.state().get('action') == req['id'], 'New tab ' + mode)

        def opened():
            spaces = run('ls')['spaces']
            if not spaces or spaces[0]['id'] != space or len(spaces[0]['tabs']) != 2:
                return None
            tab = spaces[0]['tabs'][-1]
            assert tab['active'] and tab['name'] == ('Claude Timeline' if self.cli else 'Claude SDK')
            return dict(space=space, tab=tab['id'], terminal=tab['terminals'][0]['terminal'])

        try:
            self.wait(lambda: run('ls').get('spaces'), 'App space')
            do('layout.hide', id='panel')
            do('mod.open', name='threads-new')
            self.wait(ready, 'Launcher preflight')
            # Also let Herdr populate its native agent chips and dismiss
            # the previous tab's completion toast before capturing this modal.
            time.sleep(8)
            if self.cli:
                act('cli')
                snap('ssh-cli-launch' if self.machine else 'cli-launch')
            if '--resume' in extra:
                act('history')
                snap('launcher-sessions')
                act('resume')
                assert self.state()['selected'] == extra[-1]
                snap('launcher-resume')
            elif not self.cli:
                act('save')
                snap('launcher-ready')
                if self.development:
                    act('tools')
                    snap('ssh-tools')
                elif not self.machine:
                    act('tools')
                    snap('launcher-tools')
            act('start')
            return self.wait(opened, 'SDK tab start')
        except Exception:
            do('space.close', id=space, confirmed=True)
            raise
