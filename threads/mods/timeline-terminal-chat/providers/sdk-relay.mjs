// Node entry point launched by the local App. This file is never evaluated
// inside GPUI. Only the handoff ID travels on the local command line.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';
import { remoteCommand, remoteRoute, remoteTarget } from './sdk-remote.js';
import { maxPictureBytes, picturePaths, pictureType } from './sdk-images.js';

function verify(ok) { if (!ok) throw Error('Rejected remote SDK handoff'); }

// A compact JWE for the specific worker (RSA-OAEP-256 + A256GCM). Even a
// subsequent alias change must not send a readable draft to the other host.
// The SSH transport authenticates the peer. This layer does not identify a user.
export function sealCommand(req, remoteKey, profile, media) {
  remoteCommand(req, profile);
  verify(req.formats ? Array.isArray(media) && req.formats.length === media.length : !media);
  const key = createPublicKey({key:Buffer.from(remoteKey,'base64url'),type:'spki',format:'der'});
  verify(key.asymmetricKeyType==='rsa' && key.asymmetricKeyDetails.modulusLength===2048);
  const cek = randomBytes(32), iv = randomBytes(12);
  const header = Buffer.from('{"alg":"RSA-OAEP-256","enc":"A256GCM"}').toString('base64url');
  const encrypted = publicEncrypt({key,oaepHash:'sha256'},cek);
  const cipher = createCipheriv('aes-256-gcm',cek,iv);
  cipher.setAAD(Buffer.from(header));
  // Keep all pictures inside the authenticated ciphertext. The remote helper
  // only stages one opaque packet, never a second set of plaintext files.
  const body = JSON.stringify(media ? {...req, media} : req);
  const ciphertext = Buffer.concat([cipher.update(body,'utf8'),cipher.final()]);
  const box = [header, ...[encrypted,iv,ciphertext,cipher.getAuthTag()].map(b=>b.toString('base64url'))].join('.');
  const {id,pid,address,session,sequence,at,type,uuid} = req;
  return {id,pid,address,session,sequence,at,type:'remote',op:type,uuid,box};
}

// Scan/indexing utilities on Windows can briefly hold a local handoff.
// Retry only local file access. The Core command is always invoked at most once.
export async function accessLocal(action, windows = process.platform === 'win32') {
  for (let delay = 4;;delay *= 2) {
    try { return await action(); }
    catch (error) {
      if (!windows || !['EBUSY','EPERM','EACCES'].includes(error.code) || delay > 64) throw error;
      await new Promise(resolve => setTimeout(resolve,delay));
    }
  }
}

async function packPictures(dir, req) {
  const media = [];
  let size = 0;
  for (const [index, file] of picturePaths(dir, req).entries()) {
    const st = await accessLocal(()=>fs.lstat(file));
    size += st.size;
    verify(st.isFile() && st.nlink === 1 && size <= maxPictureBytes);
    const bytes = await accessLocal(()=>fs.readFile(file));
    verify(st.size===bytes.length && pictureType(bytes,size)===req.formats[index]);
    media.push(bytes.toString('base64'));
  }
  return media;
}

async function relay(id, starting) {
  verify(typeof id==='string' && /^[a-z0-9-]{12,100}$/.test(id));
  const dir = fileURLToPath(new URL('../../../data/timeline-terminal-chat/',import.meta.url));
  const ticket = path.join(dir,'sdk-out-'+id+'.json');
  const st = await accessLocal(()=>fs.lstat(ticket));
  verify(st.isFile() && st.nlink===1 && st.size<=65536);
  const content = await accessLocal(()=>fs.readFile(ticket,'utf8'));
  // Keep the handoff short-lived, including on an invalid route or a lost App.
  await accessLocal(()=>fs.unlink(ticket));
  const {machine,address,req,key,profile,route:pinned} = JSON.parse(content);
  verify(req.id===id && remoteTarget(machine,address)===req.address);
  const config = await accessLocal(()=>fs.readFile(path.join(dir,'sdk-remotes.json'),'utf8'));
  const route = remoteRoute(config,machine);
  verify(JSON.stringify(route)===JSON.stringify(pinned));
  remoteCommand(req,profile);
  const media = req.formats ? await packPictures(dir, req) : null;
  const input = JSON.stringify(sealCommand(req,key,profile,media));
  verify(input.length <= (media ? 7600000 : 65536));
  starting();
  const result = spawnSync('hc',['exec','--on',machine,'--timeout',media?'10':'7','--stdin','--',
    route.node,route.receiver,route.home], {input,encoding:'utf8',maxBuffer:65536,timeout:media ? 11500 : 10000,windowsHide:true});
  verify(result.status===0 && result.stdout.trim()==='staged');
  console.log('staged');
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))) {
  let attempted = false;
  try { await relay(process.argv[2],()=>{attempted = true;}); }
  catch {
    if (attempted) console.error('No staging confirmation. Check the worker receipt.');
    else console.log('not-started');
    process.exitCode = attempted ? 1 : 2;
  }
}
