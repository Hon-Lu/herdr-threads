// Only an explicitly enabled worker owns a remote decryption key.
// Do not write the private key to the mailbox, CLI history or SDK transcript.
import { createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { remoteCommand } from '../../threads/mods/timeline-terminal-chat/providers/sdk-remote.js';

export function remoteInbox(data) {
  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
  data.remoteKey = publicKey.export({type:'spki',format:'der'}).toString('base64url');
  return outer => {
    try {
      const extended = data.remoteV2 === true;
      if (outer?.type!=='remote' || typeof outer.box!=='string' ||
          outer.box.length>(extended && data.pictures ? 7600000 : 60000) ||
          data.remoteText!==true || (!extended && (data.files!==false || data.pictures!==false || data.shell!==false)) ||
          outer.session!==data.session || outer.address!==data.address || outer.pid!==data.pid ||
          outer.sequence!==data.sequence) return null;
      const parts = outer.box.split('.');
      if (parts.length!==5 || parts[0]!==Buffer.from('{"alg":"RSA-OAEP-256","enc":"A256GCM"}').toString('base64url')) return null;
      const buffers = parts.slice(1).map(s=>Buffer.from(s,'base64url'));
      // Node accepts alternate spellings and silently ignores stray bytes.
      if (buffers.some((buf,i)=>buf.toString('base64url')!==parts[i+1])) return null;
      const [wrapped,iv,body,tag] = buffers;
      if (wrapped.length!==256 || iv.length!==12 || tag.length!==16) return null;
      const cek = privateDecrypt({key:privateKey,oaepHash:'sha256'},wrapped);
      const decoder = createDecipheriv('aes-256-gcm',cek,iv);
      decoder.setAAD(Buffer.from(parts[0]));
      decoder.setAuthTag(tag);
      const req = JSON.parse(Buffer.concat([decoder.update(body),decoder.final()]).toString('utf8'));
      const {media} = req;
      delete req.media;
      remoteCommand(req,data);
      if (req.formats) {
        if (!Array.isArray(media) || media.length !== req.formats.length) return null;
        req.media = media;
      } else if (media !== undefined) return null;
      if (req.type!==outer.op ||
          !['id','pid','session','address','at','sequence','uuid'].every(k=>req[k]===outer[k])) return null;
      return req;
    } catch { return null; }
  };
}
