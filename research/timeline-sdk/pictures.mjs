import fs from 'node:fs';
import path from 'node:path';
import { maxPictureBytes, picturePaths, pictureType, positioned } from '../../threads/mods/timeline-terminal-chat/providers/sdk-images.js';

// Read only session-owned sidecars with names derived from this accepted envelope.
// Never read a path supplied as text or project a base64 payload into Timeline.
export function pictures(home, session) {
  const dir = path.join(home,'data','timeline-terminal-chat').replaceAll('\\','/');
  const owned = new Set();
  const pending = new Set();
  const verified = new WeakMap();
  const remove = files => {
    for (const file of files) {
      try { fs.unlinkSync(file); }
      catch (error) { if (error.code !== 'ENOENT') continue; } // Retry at exit.
      owned.delete(file);
    }
  };

  function receive(req) {
    if (req.session !== session || !['send','queue'].includes(req.type)) throw Error('Wrong picture target');
    const images = picturePaths(dir,req);
    // Local sidecars were staged by the App. A remote bundle contains only
    // bytes. Create copies under the worker's own, derived names and never
    // overwrite or clean up a pre-existing file on a collision.
    const staged = [];
    if (!req.media) {
      images.forEach(file => owned.add(file));
      staged.push(...images);
    }
    try {
      if (!positioned(req.text, images.length)) throw Error('Ambiguous picture positions');
      let total = 0;
      const blocks = [];
      const parts = req.text.split(/\[Image \d+\]/g);
      for (const [i,file] of images.entries()) {
        let bytes;
        if (req.media) {
          const encoded = req.media[i];
          if (typeof encoded !== 'string') throw Error('Invalid picture data');
          bytes = Buffer.from(encoded,'base64');
          total += bytes.length;
          if (bytes.toString('base64') !== encoded || pictureType(bytes,total) !== req.formats[i])
            throw Error('Invalid remote picture');
          const fd = fs.openSync(file,'wx',0o600);
          staged.push(file);
          owned.add(file);
          try { fs.writeFileSync(fd,bytes); }
          finally { fs.closeSync(fd); }
        } else {
          const st = fs.lstatSync(file);
          total += st.size;
          if (!st.isFile() || st.nlink !== 1 || total > maxPictureBytes) throw Error('Invalid picture file');
          bytes = fs.readFileSync(file);
          if (bytes.length !== st.size || pictureType(bytes,total) !== req.formats[i]) throw Error('Invalid picture format');
        }
        if (parts[i]) blocks.push({type:'text',text:parts[i]});
        blocks.push({type:'image',source:{type:'base64',media_type:'image/'+req.formats[i],data:bytes.toString('base64')}});
      }
      if (parts.at(-1)) blocks.push({type:'text',text:parts.at(-1)});
      // Keep references to the validated base64 strings, never reopen queued files.
      const picture = {images,blocks,discard:()=>{ verified.delete(picture); remove(staged); }};
      verified.set(picture,{id:req.id,formats:req.formats.slice(),staged,
        data:blocks.filter(b=>b.type==='image').map(b=>b.source.data)});
      return picture;
    } catch (error) {
      remove(staged);
      throw error;
    }
  }
  function preserve(picture, id, start) {
    const snapshot = verified.get(picture);
    if (!snapshot || id === session) throw Error('Unknown picture');
    const {staged,formats,data} = snapshot;
    const saved = picturePaths(dir,{session:id,id:snapshot.id,formats});
    const blocks = picture.blocks.filter(b=>b.type==='image');
    if (blocks.length !== staged.length || picture.images.length !== staged.length ||
        staged.some((file,i)=>!owned.has(file) || picture.images[i] !== file ||
          blocks[i].source.type !== 'base64' || blocks[i].source.media_type !== 'image/'+formats[i] ||
          blocks[i].source.data !== data[i])) throw Error('Invalid picture snapshot');
    const files = [];
    try {
      for (const [i,file] of saved.entries()) {
        const fd = fs.openSync(file,'wx',0o600);
        owned.add(file);
        files.push(file); // Also roll back a write that fails partway through.
        try { fs.writeFileSync(fd,Buffer.from(data[i],'base64')); }
        finally { fs.closeSync(fd); }
      }
      start?.();
      for (const file of files) pending.add(file);
      return files;
    } catch (error) {
      remove(files);
      throw error;
    }
  }
  // The native ID alone does not guarantee that a view references the copies.
  // Keep unsent queue entries owned until dispatch or worker exit.
  function retain(files = pending) {
    for (const file of files) if (pending.delete(file)) owned.delete(file);
  }
  return {receive,preserve,retain,close:()=>remove(owned)};
}
