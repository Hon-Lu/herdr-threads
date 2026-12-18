// Native Mod prompts are text-only. The host writes the exact validated
// bytes behind the user's composer tokens. Claude can read the files with
// its own Read tool under its normal permissions, including over SSH.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pictures} from './pictures.mjs';
import {maxPictures, maxPictureBytes, picturePaths, pictureType, positioned} from '../../threads/mods/timeline-terminal-chat/providers/sdk-images.js';

const marker = '\n\nTimeline image files (open with Read, in order):\n';
export const picturePrompt = row => row.images?.length
  ? row.text + marker + JSON.stringify(row.images)
  : row.text;

// Do not accept a path from the Mod. Rebuild the temporary names in the
// verified private bridge, and consume each group once.
export function incomingPictures(dir, event) {
  const {group,images,origin}=event;
  if (origin!=='composer' || !Number.isSafeInteger(group) || group<1 ||
      !Number.isSafeInteger(images) || images<1 || images>maxPictures) return;
  try {
    let total=0;
    return Array.from({length:images},(_,i)=>{
      const file=path.join(dir,'pic-'+group+'-'+i);
      const st=fs.lstatSync(file);
      if (!st.isFile() || st.nlink!==1 || (total+=st.size)>maxPictureBytes) throw Error('Invalid preview');
      const bytes=fs.readFileSync(file);
      fs.unlinkSync(file);
      return bytes;
    });
  } catch { /* Leave the text and attachment count intact. */ }
}

export function cliPictures(home, data) {
  const dir = path.join(home, 'data', 'timeline-terminal-chat').replaceAll('\\','/');
  if (/[\x00-\x1f\x7f-\x9f\x60$<>"|;&\u202a-\u202e\u2066-\u2069]/u.test(dir) || dir.length > 1300)
    return null;
  const media = pictures(home, data.session);

  // Native photos already live in Claude's transcript. Their previews are
  // temporary and private to this worker, unlike the desktop's file references.
  const temporary=new Set();
  function preview(row, files) {
    if (!files?.length || files.length>maxPictures || row.role!=='user' || row.images) return;
    let n=0, total=0;
    const text=row.text.replace(/\[Image(?: #\d+)?\]/g,()=>'[Image '+(++n)+']');
    if (!positioned(text,files.length)) return;
    try {
      const formats=files.map(bytes=>pictureType(bytes,total+=bytes.length));
      const images=picturePaths(dir,{session:data.nativeId,id:randomUUID(),formats});
      for (const [i,file] of images.entries()) {
        const fd=fs.openSync(file,'wx',0o600);
        temporary.add(file);
        try { fs.writeFileSync(fd,files[i]); }
        finally { fs.closeSync(fd); }
      }
      row.images=images;
      row.text=text;
    } catch { /* Unsupported media never blocks input or Resume. */ }
  }
  function restoreInline(turns, messages) {
    const index=new Map(turns.filter(r=>r.role==='user').map(r=>[r.uuid,r]));
    let remaining=32*1024*1024;
    for (let i=messages.length-1;i>=0 && remaining>0;i--) {
      const m=messages[i], row=index.get(m?.uuid);
      const blocks=m?.message?.content;
      if (!row || m.type!=='user' || m.session_id!==data.nativeId || !Array.isArray(blocks)) continue;
      const images=blocks.filter(b=>b?.type==='image');
      if (!images.length || images.length>maxPictures || !images.every(b=>b.source?.type==='base64' &&
          ['image/png','image/jpeg'].includes(b.source.media_type) && typeof b.source.data==='string')) continue;
      const size=images.reduce((sum,b)=>sum+Buffer.byteLength(b.source.data,'base64'),0);
      if (size>maxPictureBytes || size>remaining) continue;
      remaining-=size;
      preview(row,images.map(b=>Buffer.from(b.source.data,'base64')));
    }
  }

  // Do not read a path supplied in a transcript. Recover only the canonical
  // receipt and formats and reconstruct the filenames under this host/profile.
  function restore(row) {
    if (row.role !== 'user' || row.images || !row.restored) return;
    const split = row.text.lastIndexOf(marker);
    if (split <= 0) return;
    const text = row.text.slice(0, split);
    const suffix = row.text.slice(split + marker.length);
    try {
      const paths = JSON.parse(suffix);
      if (!Array.isArray(paths) || !paths.length || !positioned(text,paths.length)) return;
      const prefix = dir + '/sdk/' + data.nativeId + '-';
      const id = /^([a-z0-9-]{12,100})-0\.(png|jpeg)$/.exec(paths[0].slice(prefix.length))?.[1];
      const formats = paths.map(file => file.split('.').at(-1));
      const images = picturePaths(dir,{session:data.nativeId,id,formats});
      if (suffix !== JSON.stringify(images)) return;
      // Old, removed or moved attachments stay as literal labels. Never point
      // a preview, history draft or file picker at an unverified file.
      row.text = text;
      let total=0;
      for (const [i,file] of images.entries()) {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.nlink !== 1 || (total+=st.size)>maxPictureBytes) return;
        const bytes = fs.readFileSync(file);
        if (bytes.length !== st.size || pictureType(bytes,total) !== formats[i]) return;
      }
      row.images = images;
    } catch { /* This session's earlier text still works without its pictures. */ }
  }

  return {
    restore, restoreInline, preview,
    receive: media.receive,
    promote(picture) {
      const saved = media.preserve(picture,data.nativeId);
      picture.discard();
      return saved;
    },
    confirm: images => media.retain(images),
    close() {
      media.close();
      for (const file of temporary) try { fs.unlinkSync(file); } catch { /* In use. */ }
      temporary.clear();
    },
  };
}
