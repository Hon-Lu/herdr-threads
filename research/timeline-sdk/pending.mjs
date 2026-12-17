// A worker-local FIFO. Never put an unsubmitted entry into SDK history or UI turns.
// Only an explicit user command may release work held after an interruption.
import { randomUUID } from 'node:crypto';
import { validText } from './channel.mjs';

export function pendingTurns(data) {
  const queue = data.queue = [];
  data.queuePaused = false;
  const mark = () => { data.receipt.accepted = true; };
  function append(text, active, role) {
    if (data.locked || data.queuePaused || data.state !== 'working' || !active ||
        active.stop || !validText(text) || queue.length >= 6) return null;
    const item = {uuid:randomUUID(),role,text,at:Date.now()};
    queue.push(item);
    return item;
  }
  return {
    // A peer can report while the user is working, never answer a permission
    // request or create a chain of automated responses to another peer.
    enqueuePeer(text, active) {
      return active?.role === 'user' && !!append(text, active, 'peer');
    },
    enqueue(request, active) {
      if (active?.uuid !== request.uuid) return false;
      const item = append(request.text,active,'user');
      if (!item) return false;
      data.receipt.queued = item.uuid;
      mark();
      return true;
    },
    remove(request) {
      const index = queue.findIndex(entry => entry.uuid === request.uuid);
      if (index < 0) return false;
      queue.splice(index,1);
      if (!queue.length) data.queuePaused = false;
      mark();
      return true;
    },
    resume(request) {
      if (!queue.length || queue[0].uuid !== request.uuid || !data.queuePaused || data.locked ||
          !['idle','done'].includes(data.state)) return false;
      data.queuePaused = false;
      mark();
      return true;
    },
    pause() { data.queuePaused = queue.length > 0; },
    next() { return !data.locked && !data.queuePaused ? queue[0] : null; },
  };
}
