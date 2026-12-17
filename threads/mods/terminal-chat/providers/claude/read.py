# Chat mode's log reader (reader.js) where there is no node: the same as read.cjs.
# python read.py <file> <tail|after|before> <a> <b> <most>
import json
import os
import re
import sys

path, mode, a, b, most = sys.argv[1:]
a, b, most = int(a), int(b), int(most)
with open(path, "rb") as f:
    size = os.fstat(f.fileno()).st_size
    if mode == "tail":
        to, fr = size, max(0, size - most)
    elif mode == "after":
        fr = min(a, size)
        to = min(size, a + most)
    else:
        to = min(b, size)
        fr = max(0, to - most)
    f.seek(fr)
    buf = f.read(max(0, to - fr))
if len(buf) != to - fr:
    raise ValueError("Short read")
s = (buf.find(b"\n") + 1 or len(buf)) if fr and mode != "after" else 0
e = buf.rfind(b"\n") + 1
if mode == "tail" and e < len(buf) and s < len(buf):
    try:
        json.loads(buf[e:])
        e = len(buf)
    except ValueError:
        pass
e = max(s, e)
out = re.sub(rb'"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"', b'"data":""', buf[s:e])
if len(out) > 6 * 1048576:
    raise ValueError("Oversized record")
sys.stdout.buffer.write(("%d %d %d\n" % (size, fr + s, fr + e)).encode() + out)
