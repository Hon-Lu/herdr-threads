// Invoked only on the configured Herdr machine. An immutable encrypted
// command slot can carry text commands, never tool permissions or pictures.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { postSDK, readSDK } from '../../threads/mods/timeline-terminal-chat/providers/sdk.js';

function verify(ok) { if (!ok) throw Error('Rejected'); }

async function stage(file, text) {
  // A complete file becomes visible once. Never replace a competing request.
  const temp = file + '.' + randomUUID();
  await fs.writeFile(temp, text, {flag:'wx',mode:0o600});
  try { await fs.link(temp, file); }
  finally { await fs.unlink(temp); }
}

try {
  const home = process.argv[2];
  verify(!process.stdin.isTTY && path.isAbsolute(home));
  const dir = path.join(home,'data','timeline-terminal-chat').replaceAll('\\','/');
  const body = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    verify(length <= 65536);
    body.push(chunk);
  }
  const req = JSON.parse(Buffer.concat(body).toString('utf8'));
  verify(req && typeof req.address==='string' && /^t[a-z0-9]+$/.test(req.address));
  verify(req.type==='remote' && ['send','queue','remove','stop','resume'].includes(req.op));
  verify(typeof req.box==='string' && req.box.length<=60000 && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){4}$/.test(req.box));
  verify(Object.keys(req).every(k=>['id','pid','address','session','at','sequence','type','uuid','op','box'].includes(k)));
  verify(typeof req.id==='string' && /^[a-z0-9-]{12,100}$/.test(req.id));
  verify(Number.isSafeInteger(req.at) && Math.abs(req.at-Date.now()) <= 15000);
  const read = file => fs.readFile(file,'utf8');
  const d = await readSDK(read,dir,req.address,req.pid);
  verify(d.remoteText===true && d.files===false && d.pictures===false && d.shell===false && typeof d.remoteKey==='string');
  const write = file => stage(file, JSON.stringify(req));
  await postSDK({read,write},dir,d,{...req,type:req.op},()=>true);
  // Only a worker receipt can confirm acceptance, including after a disconnect.
  console.log('staged');
} catch {
  console.error('Could not confirm staging. Check receipt before retrying.');
  process.exitCode=1;
}
