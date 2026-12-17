import fs from 'node:fs';
import path from 'node:path';

// Exact commands for a trusted workspace and shell profile. No command parsing,
// interpolation, path arguments, repository hooks or persistent permission grants.
const commands = new Set(['pwd','ls','ls -1']);
const fields = ['command','description','timeout','run_in_background'];
const hidden = /[\p{C}\p{Zl}\p{Zp}]/u;

function check(ok) {
  if (!ok) throw Error('Unsupported shell request');
}

export function inspectShell(cwd, input, actualCwd) {
  check(input && [Object.prototype,null].includes(Object.getPrototypeOf(input)));
  for (const key of Reflect.ownKeys(input)) {
    const desc = Object.getOwnPropertyDescriptor(input,key);
    check(fields.includes(key) && desc.enumerable && Object.hasOwn(desc,'value'));
  }
  check(Object.hasOwn(input,'command') && commands.has(input.command));
  if (Object.hasOwn(input,'description')) {
    const description = input.description;
    check(typeof description === 'string' && description.length <= 256 && !hidden.test(description));
  }
  if (Object.hasOwn(input,'timeout'))
    check(Number.isSafeInteger(input.timeout) && input.timeout >= 1 && input.timeout <= 30000);
  if (Object.hasOwn(input,'run_in_background')) check(input.run_in_background === false);

  // The hook tells us the actual working directory. Refuse redirects, a changed
  // directory or a different project replacing the original during review.
  check(typeof cwd === 'string' && path.isAbsolute(cwd) && cwd.length <= 1024 && !hidden.test(cwd));
  check(typeof actualCwd === 'string' && path.isAbsolute(actualCwd));
  const root = path.normalize(cwd);
  check(path.normalize(actualCwd) === root && root !== path.parse(root).root && !/^[\\/]{2}/.test(root));
  check(!root.split(path.sep).some(p=>/^\.(?:git|env|ssh|aws|azure|gnupg|kube|docker)(?:\.|$)/i.test(p)));
  const st = fs.lstatSync(root,{bigint:true});
  check(st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync.native(root) === root);
  return JSON.stringify([root, String(st.dev), String(st.ino), String(st.birthtimeNs),
    ...fields.map(key=>input[key])]);
}
