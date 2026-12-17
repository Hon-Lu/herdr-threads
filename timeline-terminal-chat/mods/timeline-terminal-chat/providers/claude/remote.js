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
const [pid, direct, requested] = process.argv.slice(1), dir = path.join(root, 'sessions');
const read = name => {
  const file = path.join(dir, name), info = fs.lstatSync(file);
  if (!info.isFile() || info.size > 1048576) throw Error('Invalid registration');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};
const session = direct ? null : read(pid + '.json');
const { pid: registered, sessionId, cwd, kind, name, parkedJobId } = session || {};
function exists(cwd, id) {
  if (typeof cwd !== 'string' || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw Error('Invalid session');
  const log = path.join(root, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
  try {
    if (!fs.lstatSync(log).isFile()) throw Error('Invalid log');
    return true;
  } catch (e) { if (e.code !== 'ENOENT') throw e; return false; }
}
const found = !!session && exists(cwd, sessionId);
const workers = [];
const sameFolder = folder => typeof folder === 'string' && path.relative(folder, direct ? requested : cwd) === '';
if (direct || parkedJobId) for (const file of fs.readdirSync(dir)) {
  if (!/^[1-9]\d*\.json$/.test(file)) continue;
  try {
    const job = read(file);
    if (job.kind !== 'bg' || job.unwatched || file !== job.pid + '.json' ||
        !sameFolder(job.cwd) || (direct && ![job.jobId, job.sessionId].includes(direct))) continue;
    const { pid, kind, cwd: folder, jobId, sessionId: sid, name } = job;
    workers.push({ pid, kind, cwd: folder, jobId, sessionId: sid, name, found: exists(folder, sid) });
  } catch {}
}
const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
process.stdout.write(JSON.stringify({ home, root, platform, found, workers, session: session && { pid: registered, sessionId, cwd, kind, name, parkedJobId } }));
`;

const pythonSession = pythonConfig + String.raw`
import stat
folder = os.path.join(root, 'sessions')
def read(name):
    file = os.path.join(folder, name)
    st = os.lstat(file)
    if not stat.S_ISREG(st.st_mode) or st.st_size > 1048576:
        raise ValueError('Invalid registration')
    with open(file, encoding='utf8') as f:
        doc = json.load(f)
    return {k:doc.get(k) for k in ('pid','sessionId','cwd','kind','name','parkedJobId','jobId','unwatched')}
def exists(doc):
    sid, cwd = doc['sessionId'], doc['cwd']
    if not isinstance(cwd,str) or not isinstance(sid,str) or not re.fullmatch('[A-Za-z0-9_-]{1,128}',sid):
        raise ValueError('Invalid session')
    # projectSlug replaces each non-alphanumeric UTF-16 code unit separately.
    slug = ''.join(c if ord(c) < 128 and c.isalnum() else '--' if ord(c) > 65535 else '-' for c in cwd)
    try:
        st = os.lstat(os.path.join(root, 'projects', slug, sid + '.jsonl'))
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(st.st_mode):
        raise ValueError('Invalid log')
    return True
direct = sys.argv[2] if len(sys.argv)>2 else None
session = None if direct else read(sys.argv[1]+'.json')
found = bool(session) and exists(session)
workers = []
if direct or session.get('parkedJobId'):
    for name in os.listdir(folder):
        if not re.fullmatch(r'[1-9][0-9]*\.json',name):
            continue
        try:
            job = read(name)
            if job['kind'] != 'bg' or job['unwatched'] or name != str(job['pid'])+'.json':
                continue
            if os.path.relpath(job['cwd'], sys.argv[3] if direct else session['cwd']) != '.':
                continue
            if direct and direct not in (job['jobId'],job['sessionId']):
                continue
            workers.append(dict(job,found=exists(job)))
        except (OSError, ValueError, TypeError, AttributeError):
            pass
platform = 'windows' if os.name == 'nt' else 'macos' if sys.platform == 'darwin' else 'linux'
print(json.dumps(dict(home=home, root=root, platform=platform, found=found, workers=workers, session=session)))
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

export async function remoteSession(machine, pid, direct, cwd) {
  if (direct && !cwd) return null;
  const r = await remoteExec(machine, nodeSession, pythonSession, direct ? [pid, direct, cwd] : [pid]);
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
