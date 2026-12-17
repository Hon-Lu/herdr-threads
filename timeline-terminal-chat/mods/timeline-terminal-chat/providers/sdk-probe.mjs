// Herdr's filesystem API has no lstat or realpath. Verify metadata only, never
// read file contents or allow links in any component of the project path.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function verified(root, file) {
  try {
    if (!root || !file || !path.isAbsolute(root) || !path.isAbsolute(file) ||
        /^[/\\]{2}/.test(root) || /^[/\\]{2}/.test(file)) return false;
    const base = path.resolve(root), target = path.resolve(file), origin = path.parse(base).root;
    if (base === origin || !target.startsWith(base + path.sep)) return false;
    let cursor = origin;
    for (const name of target.slice(origin.length).split(path.sep)) {
      cursor = path.join(cursor,name);
      const info = fs.lstatSync(cursor);
      if (info.isSymbolicLink() || fs.realpathSync.native(cursor) !== cursor) return false;
      if (cursor === target) return info.isFile() && info.nlink === 1;
      if (!info.isDirectory()) return false;
    }
  } catch { /* A moved or inaccessible project cannot produce a file link. */ }
  return false;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [root,...files] = process.argv.slice(2);
  console.log(JSON.stringify(files.length <= 8 ? files.map(file => verified(root,file)) : []));
}
