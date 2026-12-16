// The remote core can have a different OS, home and Claude config directory.
// Resolve all three on that machine. These helpers run without a shell or
// copying a mod, a transcript or a helper file to the other machine.
import { remoteExec } from "../../remote-exec.js";

const nodeConfig = String.raw`
const fs = require('fs'), path = require('path');
const home = process.env.HOME || require('os').homedir();
const root = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
if (!path.isAbsolute(root) || !path.isAbsolute(home)) throw Error('Missing absolute home or config directory');
`;

const pythonConfig = String.raw`
import json, os, re, sys
home = os.environ.get('HOME') or os.path.expanduser('~')
root = os.environ.get('CLAUDE_CONFIG_DIR') or os.path.join(home, '.claude')
if not os.path.isabs(root) or not os.path.isabs(home):
    raise ValueError('Missing absolute home or config directory')
`;

// The file may not exist before the first prompt. All other errors, including
// a directory in place of the transcript, must fail verification.
const nodeSession = nodeConfig + String.raw`
const pid = process.argv[1], file = path.join(root, 'sessions', pid + '.json');
const registration = fs.statSync(file);
if (!registration.isFile() || registration.size > 1048576) throw Error('Invalid registration');
const { pid: registered, sessionId, cwd, kind, name } = JSON.parse(fs.readFileSync(file, 'utf8'));
if (typeof cwd !== 'string' || typeof sessionId !== 'string' || !/^[\w-]{1,128}$/.test(sessionId)) throw Error('Invalid session');
const slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
const log = path.join(root, 'projects', slug, sessionId + '.jsonl');
let found = false;
try {
  found = fs.statSync(log).isFile();
  if (!found) throw Error('Invalid log');
} catch (e) { if (e.code !== 'ENOENT') throw e; }
const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
process.stdout.write(JSON.stringify({ home, root, platform, found, session: { pid: registered, sessionId, cwd, kind, name } }));
`;

const pythonSession = pythonConfig + String.raw`
import stat
file = os.path.join(root, 'sessions', sys.argv[1] + '.json')
st = os.stat(file)
if not stat.S_ISREG(st.st_mode) or st.st_size > 1048576:
    raise ValueError('Invalid registration')
with open(file, encoding='utf8') as f:
    doc = json.load(f)
session = {k:doc.get(k) for k in ('pid','sessionId','cwd','kind','name')}
sid, cwd = session['sessionId'], session['cwd']
if not isinstance(cwd, str) or not isinstance(sid, str) or not re.fullmatch('[A-Za-z0-9_-]{1,128}', sid):
    raise ValueError('Invalid session')
# projectSlug replaces each non-alphanumeric UTF-16 code unit separately.
slug = ''.join(c if ord(c) < 128 and c.isalnum() else '--' if ord(c) > 65535 else '-' for c in cwd)
log = os.path.join(root, 'projects', slug, sid + '.jsonl')
try:
    found = stat.S_ISREG(os.stat(log).st_mode)
    if not found:
        raise ValueError('Invalid log')
except FileNotFoundError:
    found = False
platform = 'windows' if os.name == 'nt' else 'macos' if sys.platform == 'darwin' else 'linux'
print(json.dumps(dict(home=home, root=root, platform=platform, found=found, session=session)))
`;

// Resolve on the agent host. No configuration file, model dictionary, path,
// credential or other project data is included in the response.
const nodeCompact = nodeConfig + String.raw`
const [key, cwd] = process.argv.slice(1);
if (!path.isAbsolute(cwd)) throw Error("Invalid project");
const files = [path.join(cwd,'.claude','settings.local.json'),path.join(cwd,'.claude','settings.json'),path.join(root,'settings.json')];
const canonical = name => {
  const id = name.toLowerCase().replace(/\[1m\]$/, '');
  return /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?\b/.exec(id)?.[0] ?? id;
};
function resolve() {
  for (const [i, file] of files.entries()) {
    let st;
    try { st = fs.statSync(file); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!st.isFile() || st.size > 1048576) return null;
    const doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/,''));
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
    const models = doc.modelSettings ?? {};
    const own = models[key] ?? Object.entries(models).find(([k]) => canonical(k) === key)?.[1];
    for (const v of [own?.autoCompactWindow, doc.autoCompactWindow]) {
      if (v === 'auto') return [i,null];
      if (Number.isFinite(v) && v >= 100000) return [i,v];
    }
  }
  return [3,null];
}
try { process.stdout.write(JSON.stringify(resolve())); } catch { process.stdout.write('null'); }
`;

const pythonCompact = pythonConfig + String.raw`
import stat, math
key, cwd = sys.argv[1:]
if not os.path.isabs(cwd): raise ValueError('Invalid project')
files = [os.path.join(cwd,'.claude','settings.local.json'),os.path.join(cwd,'.claude','settings.json'),os.path.join(root,'settings.json')]
def canonical(name):
    name = re.sub(r'\[1m\]$', '', name.lower())
    m = re.search(r'claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?\b', name, re.ASCII)
    return m.group(0) if m else name
def resolve():
    for i, file in enumerate(files):
        try: st = os.stat(file)
        except FileNotFoundError: continue
        if not stat.S_ISREG(st.st_mode) or st.st_size > 1048576: return None
        with open(file, encoding='utf-8-sig') as f: doc = json.load(f)
        if not isinstance(doc,dict): return None
        models = doc.get('modelSettings') or {}
        own = models.get(key) or next((v for k,v in models.items() if canonical(k) == key),{}) or {}
        for v in [own.get('autoCompactWindow'),doc.get('autoCompactWindow')]:
            if v == 'auto': return [i,None]
            if isinstance(v,(float,int)) and math.isfinite(v) and v >= 100000: return [i,v]
    return [3,None]
try: print(json.dumps(resolve()))
except Exception: print('null')
`;

export async function remoteCompact(machine, model, cwd) {
  const r = await remoteExec(machine, nodeCompact, pythonCompact, [model, cwd]);
  return r.code === 0 ? JSON.parse(r.stdout) : null;
}

export async function remoteSession(machine, pid) {
  const r = await remoteExec(machine, nodeSession, pythonSession, [pid]);
  if (r.code !== 0) return null;
  const info = JSON.parse(r.stdout);
  if (!["windows", "macos", "linux"].includes(info?.platform) || typeof info.found !== "boolean") return null;
  for (const key of ["root", "home"]) {
    const path = info[key];
    if (typeof path !== "string" || /[\x00-\x1f]/.test(path)) return null;
    if (info.platform === "windows") {
      if (!/^[A-Za-z]:[\\/]/.test(path)) return null;
      info[key] = path.replace(/\\/g, "/");
    } else if (!/^\/(?!\/)/.test(path)) return null;
    if (!/^[A-Za-z]:\/$/.test(info[key])) info[key] = info[key].replace(/\/+$/, "") || "/";
  }
  return info;
}

// Return complete lines and offsets into the original bytes, never the
// (usually much smaller) text after inline image data has been removed.
const nodeRange = String.raw`
const fs = require('fs');
const [file, mode, a, b, most] = process.argv.slice(1);
const fd = fs.openSync(file, 'r');
const size = fs.fstatSync(fd).size;
const end = Math.min(size, mode === 'before' ? +b : mode === 'after' ? +a + +most : size);
const start = mode === 'after' ? Math.min(size, +a) : Math.max(0, end - most);
const buf = Buffer.alloc(end - start);
if (fs.readSync(fd, buf, 0, buf.length, start) !== buf.length) throw Error('Short read');
fs.closeSync(fd);
const left = start && mode !== 'after' ? buf.indexOf(10) + 1 || buf.length : 0;
let right = buf.lastIndexOf(10) + 1;
if (mode === 'tail' && right < buf.length && left < buf.length) {
  try { JSON.parse(buf.toString('utf8', right)); right = buf.length; } catch {}
}
const text = buf.toString('utf8', left, right).replace(/"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"/g, '"data":""');
if (Buffer.byteLength(text) > 6 * 1048576) throw Error('Oversized record');
process.stdout.write([size, start + left, start + Math.max(left, right)].join(' ') + '\n' + text);
`;

const pythonRange = String.raw`
import json, os, re, sys
file, mode = sys.argv[1:3]
a, b, most = map(int, sys.argv[3:])
with open(file, 'rb') as f:
    size = os.fstat(f.fileno()).st_size
    end = min(size, b if mode == 'before' else a + most if mode == 'after' else size)
    start = min(size, a) if mode == 'after' else max(0, end - most)
    f.seek(start)
    buf = f.read(end - start)
    if len(buf) != end - start:
        raise ValueError('Short read')
left = (buf.find(b'\n') + 1 or len(buf)) if start and mode != 'after' else 0
right = buf.rfind(b'\n') + 1
if mode == 'tail' and right < len(buf) and left < len(buf):
    try:
        json.loads(buf[right:])
        right = len(buf)
    except ValueError:
        pass
text = re.sub(rb'"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"', b'"data":""', buf[left:right])
if len(text) > 6 * 1048576:
    raise ValueError('Oversized record')
sys.stdout.buffer.write(('%d %d %d\n' % (size, start + left, start + max(left, right))).encode() + text)
`;

export const remoteRange = (machine, args) => remoteExec(machine, nodeRange, pythonRange, args);
