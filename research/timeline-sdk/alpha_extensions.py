"""Development tools in a disposable Core and project, synthetic model and MCP."""
import json
from alpha_controls import Client, wait
from fixture import fixture
from sandbox import Core, guard_settings

MCP = r"""
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
import {basename} from 'node:path';
const root = process.argv[2];
if (!/^tslab[a-f0-9]{11}-/.test(basename(root))) throw Error('Private test directory required');
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === 'initialize') result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},
    serverInfo:{name:'lab',version:'1.0.0'}};
  if (method === 'tools/list') result = {tools:[{name:'send_report',description:'Return a fixed offline receipt.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}}]};
  if (method === 'tools/call' && params.name === 'send_report') {
    appendFileSync(root+'/extension-events.txt','approved\n');
    result = {content:[{type:'text',text:'MCP_RECEIPT_OK'}]};
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}
"""


def exercise(c, server):
    p = server.project
    p.mkdir()
    mcp = c.root / 'extension.mjs'
    mcp.write_text(MCP,encoding='utf8')
    marker = c.root / 'extension-events.txt'
    (p/'.mcp.json').write_text(json.dumps(dict(mcpServers=dict(lab=dict(
        command=c.node,args=[str(mcp),str(c.root)])))),encoding='utf8')
    (p/'.claude').mkdir()
    (p/'.claude/settings.local.json').write_text(json.dumps(dict(enabledMcpjsonServers=['lab'])),encoding='utf8')
    skill = p/'.claude/skills/offline-skill'
    skill.mkdir(parents=True)
    (skill/'SKILL.md').write_text('---\nname: offline-skill\ndescription: Offline synthetic skill\n---\nPrint SKILL_CHECK_OK.',encoding='utf8')
    cl = Client(c,'--develop','--project-settings','--mcp')
    print('Configured servers',cl.read()['controls']['mcp'])

    def run(tag, name, allow):
        n = len(server.prompts)
        cl.send('send',text=tag)
        d=wait(cl.read,lambda s:s['state']!='working',name)
        a=d.get('approval')
        assert a and a['name']==name, (d['turns'][-1],server.claude_tools,server.prompts[-1][-250:])
        assert len(server.prompts)==n+1 and not marker.exists()
        if name.startswith('mcp__'):
            assert a.get('server')==dict(name='lab',source='project'), a
        cl.send('decide',uuid=a['turn'],approval=a['id'],toolId=a['toolId'],allow=allow)
        d=cl.done()
        step=d['turns'][-1]['tools'][-1]
        print(name,step['status'],step['output'][:125])
        assert step['status']==('ok' if allow else 'denied')
        return server.prompts[n:]

    try:
        # Directory searches bypass individual Read approvals. Verify both the
        # displayed results and the next native model input only include public data.
        for name in ['public.md','.env.md','auth.md','nested/.env.md','nested/auth.md','.ssh/private.md']:
            target=p/name
            target.parent.mkdir(exist_ok=True)
            target.write_text('Shipping '+name,encoding='utf8')
        for tag,name in [('LAB_DEV_GLOB','Glob'),('LAB_DEV_GREP','Grep')]:
            prompts=run(tag,name,True)
            for result in [cl.read()['turns'][-1]['tools'][0]['output'],prompts[-1]]:
                assert 'public.md' in result
                assert not any(s in result for s in ['.env.md','auth.md','private.md'])
        print('PASS search excluded credential paths before the next model request')
        prompts=run('LAB_DEV_SKILL','Skill',True)
        assert any('SKILL_CHECK_OK' in p for p in prompts)
        print('PASS model-requested project skill')
        prompts=run('LAB_DEV_AGENT','Agent',True)
        assert any('LAB_CHILD' in p for p in prompts)
        print('PASS foreground sub-agent')
        run('LAB_RELAY','mcp__lab__send_report',False)
        assert not marker.exists()
        prompts=run('LAB_RELAY','mcp__lab__send_report',True)
        assert marker.read_text()=='approved\n'
        assert any('MCP_RECEIPT_OK' in p for p in prompts)
        print('PASS manual denial followed by one approved project MCP call')
        modes_and_nesting(cl,p)
    except Exception:
        print(c.read(cl.worker)[-800:])
        raise


def modes_and_nesting(cl, project):
    def configure(mode):
        state = cl.send('configure',change={'mode':mode})
        assert state['controls']['mode']==mode and not state.get('controlError')

    def step(tag, name, status):
        cl.send('send',text=tag)
        d=wait(cl.read,lambda x:x['state']!='working',tag)
        assert d['state']=='done' and not d.get('approval'), d.get('approval')
        tool, = d['turns'][-1]['tools']
        assert tool['name']==name and tool['status']==status,tool
        return tool

    def approve(name):
        d=wait(cl.read,lambda x:x['state']!='working',name)
        a=d.get('approval')
        assert a and a['name']==name, d['turns'][-1]
        cl.send('decide',uuid=a['turn'],approval=a['id'],toolId=a['toolId'],allow=True)
        return a

    cl.send('send',text='LAB_DEV_ENTER')
    approve('EnterPlanMode')
    assert cl.done()['controls']['mode']=='plan'
    step('LAB_FILE_DENY','Write','denied')
    step('LAB_DEV_TEST','Bash','denied')
    assert not (project/'denied.md').exists()
    cl.send('send',text='LAB_DEV_EXIT')
    approve('ExitPlanMode')
    assert cl.done()['controls']['mode']=='default'
    print('PASS manual entry and exit, plan mode blocked creation and shell')
    configure('acceptEdits')
    target=project/'shipping.md'
    write=step('LAB_FILE_WRITE','Write','ok')
    assert write['input']['content']==target.read_text()
    assert write['diff']['add']==3 and write['diff']['del']==0
    cl.send('send',text='LAB_FILE_READ')
    assert approve('Read')['path']==str(target)
    assert cl.done()['turns'][-1]['tools'][0]['status']=='ok'
    edit=step('LAB_FILE_EDIT','Edit','ok')
    assert edit['input']['new_string']=='Review: complete' and 'Review: complete' in target.read_text()
    assert edit['diff']['lines']==['-Review: pending','+Review: complete']
    print('PASS scoped automatic Write and Edit, manual Read, applied diffs')
    cl.send('send',text='LAB_FILE_WRITE')
    d=wait(cl.read,lambda s:s['state']!='working','replace')
    a=d.get('approval')
    assert a and a['name']=='Write' and a['previous'].splitlines()==target.read_text().splitlines()
    cl.send('decide',uuid=a['turn'],approval=a['id'],toolId=a['toolId'],allow=False)
    rejected=cl.done()['turns'][-1]['tools'][0]
    assert rejected['status']=='denied' and 'diff' not in rejected and 'Review: complete' in target.read_text()
    print('PASS replacing an existing file still asks. Denial left no applied diff')
    configure('default')
    cl.send('send',text='LAB_DEV_NESTED')
    parent=approve('Agent')
    child=approve('Read')
    assert child.get('agent') and child['turn']==parent['turn'] and child['id']!=parent['id']
    tools=cl.done()['turns'][-1]['tools']
    assert [(t['name'],t['status']) for t in tools]==[('Agent','ok'),('Read','ok')], tools
    assert 'Review: complete' in tools[1]['output']
    print('PASS delegated Read required its own local decision')


if __name__ == '__main__':
    with guard_settings(), Core() as core, fixture(core) as server:
        exercise(core, server)
