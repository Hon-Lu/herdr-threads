// A protocol experiment for an opted-in sender in the same trust domain.
// A random destination epoch expires at every launch. No user privileges cross the PTY.
import { createHash, randomUUID } from 'node:crypto';

const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function inbox(epoch, limit = 256) {
  const known = new Map();
  return text => {
    if (!text.startsWith('TL1 ')) {
      // Agent-to-agent hc may wrap the paste. Never reinterpret an embedded retry as a new turn.
      if (/\bTL1(?:\s|$)/.test(text)) return {type:'invalid'};
      return {type:'accepted', uuid:randomUUID(), text};
    }
    const fields = /^TL1 ([^ ]+) ([^ ]+) ([\s\S]+)$/.exec(text);
    if (!fields || !id.test(fields[2]) || !fields[3].trim()) return {type:'invalid'};
    const [, to, command, payload] = fields;
    if (to !== epoch) return {type:'stale',command};
    const hash = createHash('sha256').update(payload).digest('hex');
    const old = known.get(command);
    if (old) return {type:old.hash === hash?'duplicate':'conflict',command,uuid:old.uuid};
    if (known.size >= limit) return {type:'full',command};
    const uuid = randomUUID();
    known.set(command,{hash,uuid});
    return {type:'accepted',command,uuid,text:payload};
  };
}

export function match(result, session, active) {
  const ids = (result.user_message_uuids ?? [result.user_message_uuid]).filter(Boolean);
  return !!active && result.session_id === session && ids.length === 1 && ids[0] === active.uuid &&
    (!result.user_message_uuid || result.user_message_uuid === active.uuid);
}
