// Only a trusted, local workspace is supported. Re-inspect just before approving.
// The SDK ultimately reopens the path, so this is a policy check, not OS isolation.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const windows = process.platform === 'win32';
const maxBytes = 256 * 1024;
const maxText = 8192;
const hidden = /[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/u;
const privateKey = /-----BEGIN [^-]*PRIVATE KEY-----/;
const privateFolder = /^\.(?:git|env|ssh|aws|azure|gnupg|kube|docker)(?:\.|$)/i;
const devices = /^(?:con|aux|prn|nul|clock\$|conin\$|conout\$|com\d|lpt\d) *(?:\.|$)/i;
const privateName = /(?:^|[._-])(?:env|credentials?|secrets?|tokens?|auth|netrc|service[._-]?account|passwords?|private[._-]?key|api[._-]?key|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|\.(?:key|pem|pfx|p12|p8|jks|kdbx)$/i;
const schemas = new Map([
  ['Read', ['file_path','offset','limit']],
  ['Write', ['file_path','content']],
  ['Edit', ['file_path','old_string','new_string','replace_all']],
]);

function check(ok) {
  if (!ok) throw Error('Tool input or target is outside the file policy');
}
function text(value) {
  check(typeof value === 'string' && value.length <= maxText && !hidden.test(value) && !privateKey.test(value));
}
function parameters(name, input) {
  const keys = schemas.get(name);
  check(keys && input && [Object.prototype,null].includes(Object.getPrototypeOf(input)));
  for (const key of Reflect.ownKeys(input)) {
    const desc = Object.getOwnPropertyDescriptor(input,key);
    check(keys.includes(key) && desc.enumerable && Object.hasOwn(desc,'value'));
  }
  check(Object.hasOwn(input,'file_path'));
  if (name === 'Read') {
    for (const key of ['offset','limit']) {
      if (Object.hasOwn(input,key)) check(Number.isSafeInteger(input[key]) &&
        input[key] >= (key === 'limit' ? 1 : 0) && input[key] <= (key === 'limit' ? 2000 : maxBytes));
    }
  } else if (name === 'Write') {
    text(input.content);
  } else {
    text(input.old_string);
    text(input.new_string);
    check(input.old_string.length && input.old_string.length + input.new_string.length <= maxText);
    if (Object.hasOwn(input,'replace_all')) check(typeof input.replace_all === 'boolean');
  }
  return keys.map(key => input[key]);
}

// Check components before path.resolve can erase ".." or reinterpret drive-relative names.
function components(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 1024 && !hidden.test(value));
  if (!windows) check(!value.includes('\\'));
  const p = windows ? value.replaceAll('\\','/') : value;
  check(!p.startsWith('//') && !(windows && p.startsWith('/')));
  const parts = p.replace(windows ? /^[a-z]:\//i : /^\//,'').replace(/^\.\//,'').split('/');
  for (const part of parts) {
    const s = part.normalize('NFKC');
    check(s && s.length <= 255 && !/[. ]$/.test(s) && s === s.trim() && !/[\x00-\x1f<>:"/\\|?*~%]/.test(s) &&
      !devices.test(s));
  }
  return parts;
}

function identity(st) {
  return [st.dev,st.ino,st.birthtimeNs].join('/');
}
function version(st) {
  return [identity(st),st.size,st.mtimeNs,st.ctimeNs,st.nlink].join('/');
}
function sample(file, st, digest, input) {
  check(st.isFile() && st.nlink === 1n && st.size <= maxBytes);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    check(version(fs.fstatSync(fd,{bigint:true})) === version(st));
    const bytes = Buffer.alloc(Number(st.size));
    check(fs.readSync(fd,bytes,0,bytes.length,0) === bytes.length);
    check(version(fs.fstatSync(fd,{bigint:true})) === version(st));
    const content = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    check(!hidden.test(content) && !privateKey.test(content));
    // Bound both a single change near the limit and a file full of matches.
    if (Object.hasOwn(input,'old_string')) {
      const old = input.old_string.replace(/\r\n/g,'\n').length;
      const added = Buffer.byteLength(input.new_string.replace(/\r?\n/g,'\r\n')) - old;
      const count = input.replace_all ? Math.floor(content.length/old) : 1;
      if (added > 0) check(bytes.length + count * added <= maxBytes);
    }
    digest.update(version(st)).update(bytes);
    return content;
  } finally { fs.closeSync(fd); }
}

function checkedPath(cwd, file, allowRoot) {
  for (const part of components(cwd)) check(!privateFolder.test(part.normalize('NFKC')));
  check(path.isAbsolute(cwd));
  const root = path.resolve(cwd);
  const origin = path.parse(root).root;
  check(root !== origin);
  if (file !== '.') components(file);
  const target = path.resolve(root,file);
  if (allowRoot && target === root) return {root, origin, target, parts:[], relative:'.'};
  // Avoid path.relative's case folding on case-sensitive Windows directories.
  check(target.startsWith(root + path.sep));
  const relative = path.relative(root,target).split(path.sep).join('/');
  const parts = components(relative);
  check(!path.isAbsolute(relative) && parts.length <= 32);
  for (const part of parts) {
    const s = part.normalize('NFKC');
    check(!s.startsWith('.') && !privateName.test(s));
  }

  return {root, origin, target, parts, relative};
}

// A search is never redirected to a parent or linked folder. The SDK searches
// the approved directory itself, so also display the pattern and flags verbatim.
export function inspectSearchRoot(cwd, name, file) {
  const {root, origin, parts, target} = checkedPath(cwd,file,true);
  let cursor = origin;
  const digest = createHash('sha256');
  for (const part of [...root.slice(origin.length).split(path.sep),...parts]) {
    cursor = path.join(cursor,part);
    const st = fs.lstatSync(cursor,{bigint:true});
    check(!st.isSymbolicLink() && fs.realpathSync.native(cursor) === cursor);
    if (cursor === target && st.isFile() && name === 'Grep') {
      digest.update(inspectTool(cwd,'Read',{file_path:target}).fingerprint);
    } else {
      check(st.isDirectory());
      digest.update(identity(st)).update('\n');
    }
  }
  return {target, fingerprint:digest.digest('hex')};
}

export function inspectTool(cwd, name, input, {develop = false} = {}) {
  const args = parameters(name,input);
  const {root, origin, parts, relative} = checkedPath(cwd,input.file_path,false);
  const digest = createHash('sha256').update(JSON.stringify([root,name,args]));
  let cursor = origin, previous;
  const chain = root.slice(origin.length).split(path.sep).concat(parts);
  for (const [index,part] of chain.entries()) {
    cursor = path.join(cursor,part);
    const last = index === chain.length-1;
    const st = fs.lstatSync(cursor,{bigint:true,throwIfNoEntry:false});
    if (last && name === 'Write' && !st) {
      digest.update('new');
      break;
    }
    check(st && !st.isSymbolicLink());
    const real = fs.realpathSync.native(cursor);
    check(windows ? real.toLowerCase() === cursor.toLowerCase() : real === cursor);
    if (last) {
      check(name !== 'Write' || develop === true);
      const content = sample(cursor,st,digest,input);
      if (name === 'Write') {
        // A replacement needs a full before/after review, never a cropped preview.
        text(content);
        previous = content;
      }
    }
    else {
      check(st.isDirectory());
      digest.update(identity(st)).update('\n');
    }
  }
  return {relative, fingerprint:digest.digest('hex'), ...(previous === undefined ? {} : {previous})};
}
