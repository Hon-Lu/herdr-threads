// The PTY carries readable output and untrusted input only. Never print raw model bytes.
const controls = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
export function printable(text) {
  return text.replace(/\r\n?/g, '\n').replace(controls, '�');
}

export function receipts(message) {
  const ids = message.user_message_uuids ?? [message.user_message_uuid];
  return ids.filter(Boolean);
}

// hc send emits bracketed paste then Enter. Discard the entire frame on overflow
// or malformed input. Return alone must never mean confirmation.
export function decoder(submit, stop, reject, limit = 8192) {
  const start = '\x1b[200~', end = '\x1b[201~';
  let buffer = '', mode = 'ready', text = '', delay;
  function fail(reason) {
    mode = 'discard';
    text = '';
    reject(reason);
  }
  function feed(chunk) {
    clearTimeout(delay);
    buffer += chunk;
    while (buffer.length) {
      if (mode === 'discard') {
        const e = buffer.indexOf('\r');
        if (e === -1) { buffer = ''; break; }
        buffer = buffer.slice(e + 1);
        mode = 'ready';
      } else if (mode === 'paste') {
        const e = buffer.indexOf(end);
        if (e === -1) {
          if (buffer.length > limit + end.length) { fail('oversize'); continue; }
          break;
        }
        text = buffer.slice(0, e).replace(/\r\n?/g, '\n');
        buffer = buffer.slice(e + end.length);
        if (!text.trim() || text.length > limit || printable(text) !== text) fail('invalid paste');
        else mode = 'enter';
      } else if (mode === 'enter') {
        if (buffer[0] !== '\r') { fail('missing submit'); continue; }
        buffer = buffer.slice(1);
        mode = 'ready';
        submit(text);
        text = '';
      } else if (buffer.startsWith(start)) {
        mode = 'paste';
        buffer = buffer.slice(start.length);
      } else if (start.startsWith(buffer)) {
        if (buffer === '\x1b') delay = setTimeout(() => { buffer = ''; stop(); }, 120);
        break;
      } else if (buffer[0] === '\x03') {
        buffer = buffer.slice(1);
        stop();
      } else fail('paste required');
    }
  }
  return feed;
}
