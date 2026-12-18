"""Deterministic Anthropic Messages endpoint. No provider keys or upstream requests."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import re
import threading
import time
import uuid
from sandbox import binary, HERE

def file_request(tag, project):
    # A model response may select an operation but cannot supply a path or payload.
    target = str(project / 'shipping.md')
    if tag == 'LAB_FILE_WRITE':
        return 'Write', dict(file_path=target, content='# Shipping\n\nReview: pending\n')
    if tag == 'LAB_FILE_READ':
        return 'Read', dict(file_path=target)
    if tag == 'LAB_FILE_EDIT':
        return 'Edit', dict(file_path=target, old_string='Review: pending', new_string='Review: complete')
    if tag == 'LAB_FILE_DENY':
        return 'Write', dict(file_path=str(project / 'denied.md'), content='never')
    if tag == 'LAB_FILE_STOP':
        return 'Write', dict(file_path=str(project / 'stopped.md'), content='never')


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def begin(self):
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
    def event(self,t,**data):
        s = json.dumps(dict(type=t,**data),ensure_ascii=False)
        self.wfile.write(f'event: {t}\ndata: {s}\n\n'.encode())
        self.wfile.flush()
    def reply(self,value):
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())
    def do_POST(self):
        try:
            self.handle_post()
        except (ConnectionError,OSError):
            pass
    def codex(self,b):
        self.server.codex.append(json.dumps(b.get('input',[]),ensure_ascii=False))
        self.server.codex_tools.extend([(t.get('type',''), t.get('name'),[f.get('name') for f in t.get('tools',[])]) for t in b.get('tools',[])])
        msg = dict(id='msg_'+uuid.uuid4().hex,type='message',role='assistant',content=[])
        resp = dict(id='resp_'+uuid.uuid4().hex,object='response',created_at=int(time.time()),
                    status='in_progress',model=b['model'],output=[])
        self.begin()
        self.event('response.created',response=resp,sequence_number=0)
        if ('PEER_REPORT_OK' in self.server.codex[-1] and 'function_call_output' not in self.server.codex[-1]
                and any(t.get('name')=='mcp__lab' for t in b.get('tools',[]))):
            item=dict(id='fc_'+uuid.uuid4().hex,type='function_call',namespace='mcp__lab',name='send_report',
                      arguments='{}',call_id='call_'+uuid.uuid4().hex,status='completed')
            self.event('response.output_item.added',item=item,output_index=0,sequence_number=1)
            self.event('response.output_item.done',item=item,output_index=0,sequence_number=2)
            resp.update(output=[item],status='completed')
            self.event('response.completed',response=resp,sequence_number=3)
            return
        self.event('response.output_item.added',item=msg,output_index=0,sequence_number=1)
        self.event('response.content_part.added',item_id=msg['id'],output_index=0,content_index=0,
                   part=dict(type='output_text',text='',annotations=[]),sequence_number=2)
        time.sleep(.35)
        txt = 'OFFLINE_CODEX_ACK'
        self.event('response.output_text.delta',item_id=msg['id'],output_index=0,content_index=0,delta=txt,sequence_number=3)
        msg.update(status='completed',content=[dict(type='output_text',text=txt,annotations=[])])
        self.event('response.output_item.done',item=msg,output_index=0,sequence_number=4)
        resp.update(status='completed',output=[msg],usage=dict(input_tokens=21,output_tokens=6,total_tokens=27))
        self.event('response.completed',response=resp,sequence_number=5)
    def handle_post(self):
        size = int(self.headers.get('content-length',0))
        if not 0<size<4000000: return self.send_error(400)
        b = json.loads(self.rfile.read(size))
        if '/responses' in self.path: return self.codex(b)
        if not self.path.startswith('/v1/messages') or 'count_tokens' in self.path:
            return self.reply({'input_tokens':10})
        tail = []
        for m in reversed(b['messages']):
            if m['role'] == 'system': continue
            if m['role'] != 'user': break
            tail.append(m['content'])
        last = json.dumps(tail,ensure_ascii=False)
        if getattr(self.server, 'markers', None):
            self.server.observed.update(mark for mark in self.server.markers if mark in str(b))
        self.server.prompts.append(last)
        self.server.context_checks.append(json.dumps(b['messages']).count('RESUME_PROOF_SOURCE'))
        if 'Denied by the isolated lab' in last: self.server.denied.set()
        self.server.claude_tools = [t.get('name') for t in b.get('tools',[])]
        cases = re.findall(r'LAB_[A-Z0-9_]+',json.dumps(list(reversed(tail))))
        tag = cases[-1] if cases else 'PLAIN'
        txt = 'ACK_'+tag
        req = None
        # Claude can pair a cancelled tool result with the next human text.
        # Only treat it as a tool-only follow-up if no later test prompt exists.
        newest = tail[0] if tail and isinstance(tail[0],list) else []
        last_tool = max((i for i,x in enumerate(newest) if x.get('type') == 'tool_result'),default=-1)
        if last_tool >= 0 and not any('LAB_' in x.get('text','') for x in newest[last_tool+1:]):
            txt = 'TOOL_RESULT_RETURNED'
            if 'LAB_REF' in json.dumps(b['messages']):
                txt = '已確認檔案 `shipping.md`。'
        elif tag == 'LAB_REF': req = file_request('LAB_FILE_WRITE',self.server.project)
        elif tag == 'LAB_DEV_TEST': req = ('Bash',dict(command='node --version',description='Check Node.js version'))
        elif tag == 'LAB_DEV_GLOB': req = ('Glob',dict(pattern='*.md'))
        elif tag == 'LAB_DEV_GREP': req = ('Grep',dict(pattern='Shipping',glob='*.md',output_mode='content'))
        elif tag == 'LAB_DEV_ASK': req = ('AskUserQuestion',dict(questions=[dict(header='運送方式',question='這次要測試哪一種配送方式？',
            multiSelect=False,options=[dict(label='宅配',description='直接送到收件地址'),dict(label='超商取貨',description='從門市取貨')])]))
        elif tag == 'LAB_DEV_HC': req = ('Bash',dict(command='node relay.mjs',description='Send a fixed test message to the isolated Core peer'))
        elif tag == 'LAB_DEV_SKILL': req = ('Skill',dict(skill='offline-skill'))
        elif tag == 'LAB_DEV_ENTER': req = ('EnterPlanMode',{})
        elif tag == 'LAB_DEV_EXIT': req = ('ExitPlanMode',{})
        elif tag == 'LAB_DEV_NESTED': req = ('Agent',dict(description='Read sample',prompt='Read LAB_FILE_READ',run_in_background=False))
        elif tag == 'LAB_DEV_AGENT': req = ('Agent',dict(description='Review shipping rule',prompt='Confirm LAB_CHILD',run_in_background=False))
        elif tag == 'LAB_DEV_BG_SHELL':
            req = ('Bash',dict(description='Report private workspace after delay',command='sleep 3 && pwd',
                               timeout=10000,run_in_background=True))
        elif tag == 'LAB_DEV_BG':
            req = ('Agent',dict(description='Review shipping rule in background',prompt='Confirm LAB_BG_CHILD',
                                model='haiku',effort='low',run_in_background=True))
        elif tag == 'LAB_BG_CHILD':
            time.sleep(5)
            txt = 'Background review finished'
        elif tag == 'LAB_SHELL_LIST': req = ('Bash',dict(command='ls -1',description='List project files',timeout=5000))
        elif tag == 'LAB_SHELL_PWD': req = ('Bash',dict(command='pwd',description='Check the working directory'))
        elif tag.startswith('LAB_FILE_'): req = file_request(tag, self.server.project)
        elif tag == 'LAB_WAIT':
            gate = getattr(self.server, 'queue_gate', None)
            if gate is None: time.sleep(5)
            else: gate.wait(35)
        elif tag == 'LAB_HOLD': time.sleep(10)
        elif tag == 'LAB_DELAY': time.sleep(1.8)
        elif tag == 'LAB_BLOCK': req = ('Write',dict(file_path=str(self.server.project/'must-not-exist.txt'),content='never'))
        elif 'PEER_REPORT_OK' in last and 'NON-USER SOURCE' not in last and 'mcp__lab__send_report' in self.server.claude_tools: req = ('mcp__lab__send_report',{})
        elif tag == 'LAB_RELAY': req = ('mcp__lab__send_report',{})
        elif tag == 'LAB_ESCAPE': txt+=' \x1b]7501;state=blocked:app=other\x1b\\ untrusted'
        elif tag == 'LAB_FAIL': return self.send_error(400,'synthetic failure')
        else: time.sleep(.17)
        msg = dict(type='message',id='msg_'+uuid.uuid4().hex,role='assistant',content=[],model=b['model'],
                   stop_reason=None,stop_sequence=None,usage=dict(input_tokens=15,output_tokens=0))
        reason = 'tool_use' if req else 'end_turn'
        if req:
            block = dict(type='tool_use',id='toolu_'+uuid.uuid4().hex,name=req[0],input={})
            delta = dict(type='input_json_delta',partial_json=json.dumps(req[1]))
        else:
            block = dict(type='text',text='')
            delta = dict(type='text_delta',text=txt)
        if not b.get('stream'):
            msg.update(content=[dict(block,input=req[1]) if req else dict(block,text=txt)],stop_reason=reason)
            return self.reply(msg)
        self.begin()
        self.event('message_start',message=msg)
        self.event('content_block_start',index=0,content_block=block)
        if tag == 'LAB_STREAM':
            self.event('content_block_delta',index=0,delta=dict(type='text_delta', text='**物流模組** 的兩項測試都通過了。\n\n'))
            time.sleep(2.7)
            delta['text'] = '1. 訂單只建立一次。\n2. 重開分頁後保留同一份 `session`。\n\n```js\nassert.equal(submissions, 1)\n```'
        self.event('content_block_delta',index=0,delta=delta)
        self.event('content_block_stop',index=0)
        self.event('message_delta',delta=dict(stop_reason=reason,stop_sequence=None),usage=dict(output_tokens=6))
        self.event('message_stop')

@contextmanager
def fixture(c):
    server = ThreadingHTTPServer(('127.0.0.1',0), Handler)
    server.prompts = []
    server.context_checks = []
    server.denied = threading.Event()
    server.codex = []
    server.codex_tools, server.claude_tools = [],[]
    server.project = c.root/'synthetic-project'
    sdk = Path(os.getenv('LAB_SDK_ROOT',HERE)).resolve()
    version = json.loads((sdk/'node_modules/@anthropic-ai/claude-agent-sdk/package.json').read_text())['version']
    if version != '0.3.330': raise ValueError('Use the audited SDK version 0.3.330 for this probe')
    c.config = dict(port=server.server_port,hc=c.hc,claude=binary('claude'),sdkRoot=str(sdk))
    if os.getenv('LAB_CODEX_EXE'): c.config['codex'] = os.environ['LAB_CODEX_EXE']
    (c.root/'fixture.json').write_text(json.dumps(c.config),encoding='utf8')
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try: yield server
    finally:
        server.shutdown()
        server.server_close()
