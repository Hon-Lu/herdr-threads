"""Development-profile acceptance using only a disposable project."""
import json
from alpha_controls import Client, wait
from fixture import fixture
from sandbox import Core, guard_settings


def check_settings(enabled):
    with guard_settings(), Core() as c, fixture(c) as server:
        markers = {'TIMELINE_MEMORY_CHECK', 'TIMELINE_RULE_CHECK', 'TIMELINE_CLAUDE_CHECK'}
        server.markers, server.observed = markers, set()
        rules = server.project / '.claude' / 'rules'
        rules.mkdir(parents=True)
        (rules / 'test.md').write_text('TIMELINE_RULE_CHECK', encoding='utf8')
        (server.project / 'CLAUDE.md').write_text('TIMELINE_CLAUDE_CHECK', encoding='utf8')
        profile = c.root / 'profile-saved'
        memory = profile / 'test-memory'
        memory.mkdir(parents=True)
        (memory / 'MEMORY.md').write_text('TIMELINE_MEMORY_CHECK', encoding='utf8')
        settings = dict(autoMemoryEnabled=True, autoMemoryDirectory=memory.as_posix())
        (profile / 'settings.json').write_text(json.dumps(settings), encoding='utf8')
        cl = Client(c, '--develop', '--save', *(['--project-settings'] if enabled else []))
        cl.send('send', text='LAB_RECOVER')
        assert cl.done()['turns'][-1]['status'] == 'done'
        assert server.observed == (markers if enabled else set()), server.observed
        print('PASS project instructions, rules and memory', 'enabled' if enabled else 'excluded')


def exercise(c, server):
    project = server.project
    project.mkdir(exist_ok=True)
    (project/'CLAUDE.md').write_text('Offline shipping project. Format the result concisely.',encoding='utf8')
    skill = project/'.claude/skills/shipping-proof'
    skill.mkdir(parents=True)
    (skill/'SKILL.md').write_text('---\nname: shipping-proof\ndescription: Verify shipping\n---\nReply with LAB_SKILL_OK.',encoding='utf8')
    cl = Client(c, '--develop','--project-settings','--save')
    def run(tag, tool, answers=None, auto=False):
        cl.send('send', text='Test '+tag)
        d=wait(cl.read,lambda s:s['state']!='working',tool)
        if not auto:
            a=d.get('approval')
            if not a:
                print('missing',d['turns'][-1],server.claude_tools)
            assert a and a['name']==tool
            cl.send('decide',uuid=a['turn'],approval=a['id'],toolId=a['toolId'],allow=True,**({'answers':answers} if answers else {}))
        d=cl.done()
        step=d['turns'][-1]['tools'][-1]
        print(tool,step['status'],step['output'][:125])
        assert step['status']=='ok'
    try:
        values=cl.read()['controls']
        print('Discovered',len(values['commands']),'commands')
        assert any(c['name']=='shipping-proof' for c in values['commands'])
        cl.send('send',text='/shipping-proof')
        d=cl.done()
        assert 'LAB_SKILL_OK' in server.prompts[-1], d['turns'][-1]
        assert d['turns'][-1].get('skill') == 'shipping-proof', d['turns'][-1]
        print('PASS named project skill invoked and marked')
        run('LAB_FILE_WRITE','Write')
        run('LAB_FILE_READ','Read')
        run('LAB_FILE_EDIT','Edit')
        run('LAB_DEV_GLOB','Glob')
        run('LAB_DEV_GREP','Grep')
        run('LAB_DEV_TEST','Bash')
        run('LAB_DEV_ASK','AskUserQuestion',{'這次要測試哪一種配送方式？':'宅配'})
        for mode in ['plan','default','acceptEdits','default']:
            d=cl.send('configure',change={'mode':mode})
            assert not d.get('controlError') and d['controls']['mode']==mode
        print('PASS real SDK mode changes')
    except Exception:
        print(c.read(cl.worker)[-800:])
        raise


if __name__ == '__main__':
    check_settings(False)
    check_settings(True)
    with guard_settings(), Core() as core, fixture(core) as server:
        exercise(core, server)
