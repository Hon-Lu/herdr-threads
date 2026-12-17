import fs from 'node:fs';
import path from 'node:path';

// The default lab only permits exact diagnostic commands. A user-enabled
// developer session may request shell access under that user's OS account.
// Approval applies to the entire command, including pipelines and redirects.
const commands = new Set(['pwd','ls','ls -1']);
const fields = ['command','description','timeout','run_in_background'];
const hidden = /[\p{C}\p{Zl}\p{Zp}]/u;

function check(ok) {
  if (!ok) throw Error('Unsupported shell request');
}

export function inspectShell(cwd, input, actualCwd, {develop = false} = {}) {
  check(input && [Object.prototype,null].includes(Object.getPrototypeOf(input)));
  for (const key of Reflect.ownKeys(input)) {
    const desc = Object.getOwnPropertyDescriptor(input,key);
    check(desc.enumerable && Object.hasOwn(desc,'value'));
    check(fields.includes(key) || (develop === true && key === 'dangerouslyDisableSandbox' && desc.value === false));
  }
  check(Object.hasOwn(input,'command'));
  if (develop === true) {
    const command = input.command;
    check(typeof command === 'string' && command.trim() && command.length <= 8192 &&
      !hidden.test(command.replace(/\r?\n|\t/g,'')));
  } else check(commands.has(input.command));
  if (Object.hasOwn(input,'description')) {
    const description = input.description;
    check(typeof description === 'string' && description.length <= 256 && !hidden.test(description));
  }
  if (Object.hasOwn(input,'timeout'))
    check(Number.isSafeInteger(input.timeout) && input.timeout >= 1 && input.timeout <= (develop === true ? 600000 : 30000));
  if (Object.hasOwn(input,'run_in_background')) check(input.run_in_background === false || (develop === true && input.run_in_background === true));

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
    ...fields.map(key=>input[key]), input.dangerouslyDisableSandbox]);
}
