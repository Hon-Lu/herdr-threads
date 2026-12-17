"""Private Herdr session for offline protocol probes (Windows, Python 3.11+)."""
import contextlib
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
FLAGS = getattr(sp, 'CREATE_NO_WINDOW', 0)
RUN_ENV = {'systemdrive','systemroot','windir','comspec','os','path','pathext','number_of_processors',
           'processor_architecture','programfiles','programfiles(x86)','commonprogramfiles','programdata','username','userdomain','computername'}

def binary(name):
    result = shutil.which(name)
    if not result:
        raise RuntimeError(f'{name} is required')
    return result

@contextlib.contextmanager
def guard_settings():
    # No agent process should see this profile. Do not copy account data.
    path = Path.home()/'.claude'/'settings.json'
    before = path.read_bytes() if path.exists() else None
    try:
        yield
    finally:
        after = path.read_bytes() if path.exists() else None
        if after != before:
            raise RuntimeError('External profile changed; check concurrent edits before restoring')
        print('Global Claude settings unchanged.', flush=True)

class Core:
    def __init__(self):
        self.hc = binary('hc')
        self.node = binary('node')
        self.session = 'tslab'+uuid.uuid4().hex[:11]
        self.root = Path(tempfile.mkdtemp(prefix=self.session+'-',dir=os.getenv('LAB_SCRATCH')))
        self.env = {k:v for k,v in os.environ.items() if k.lower() in RUN_ENV}
        for k in ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP','XDG_CONFIG_HOME',
                  'XDG_RUNTIME_DIR','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME','CLAUDE_CONFIG_DIR',
                  'HERDR_APP_HOME','CODEX_HOME']:
            d = self.root/k
            d.mkdir()
            self.env[k] = str(d)
        self.env.update(HC_SESSION=self.session,HTTP_PROXY='http://127.0.0.1:1',
                        HTTPS_PROXY='http://127.0.0.1:1',NO_PROXY='localhost,127.0.0.1')
        self.terms = []
    def call(self,*args,input=None,timeout=35,check=True):
        p = sp.run([self.hc,*map(str,args)],env=self.env,cwd=self.root,input=input,timeout=timeout,
                   encoding='utf-8',errors='replace',capture_output=True,creationflags=FLAGS)
        if check and p.returncode:
            raise RuntimeError(f'{args[0]} exited {p.returncode}: {p.stdout[:250]} {p.stderr[:250]}')
        return p
    def api(self,method,**props):
        line = json.dumps(dict(jsonrpc='2.0',id=1,method=method,params=props))+'\n'
        out = self.call('connect','--session',self.session,input=line).stdout
        return next(o for o in map(json.loads,out.splitlines()) if o.get('id')==1)
    def __enter__(self):
        prev = self.call('server','status','--json',check=False)
        if prev.returncode == 0 and 'false' not in prev.stdout:
            raise RuntimeError('Session collision')
        self.call('server','start','--json')
        print('Fresh Core',self.root,flush=True)
        return self
    def __exit__(self,*err):
        if self.session.startswith('tslab') and self.env['HC_SESSION']==self.session:
            for t in self.terms[::-1]:
                self.call('kill',t,check=False)
                self.call('rm',t,check=False)
            self.call('server','stop','--json',check=False)
    def run(self,name,*args,parent=None):
        self.terms.append(name)
        opts = ['--parent',parent] if parent else ['--no-parent']
        return self.call('run','--bg','--name',name,'--cwd',self.root,*opts,'--',*args).stdout.strip()
    def read(self,name):
        return self.call('read',name,'--lines','0',check=False).stdout.strip()
    def get(self,name):
        return json.loads(self.call('get',name).stdout)
    def send(self,name,text,wait=True):
        args = ['--wait','--timeout','12'] if wait else []
        return self.call('send',*args,name,text,check=False)
    def await_output(self,name,token):
        # HC output waits only match new output. Recheck on the timeout race.
        if token not in self.read(name):
            self.call('wait',name,'--output',token,'--timeout','11',check=False)
            if token not in self.read(name):
                raise RuntimeError(f'{name} did not print {token}: '+self.read(name)[-420:])
