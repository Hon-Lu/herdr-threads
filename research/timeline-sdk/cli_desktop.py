"""Acceptance cases for alpha_proof's private Herdr App only."""
import time
from pathlib import Path


def verify(c,t,machine,read,view,act,snap,wait,displayed,snapshot,cli,do,refresh,server,chart):
    prefix = ('ssh-' if machine else '') + ('cli-' if cli else 'sdk-')
    data=lambda:read(snapshot)
    def shot(name):
        time.sleep(.8 if name in ("queue","terminal") else 11)
        snap(prefix+name)
    def done(n):
        wait(lambda:len(data()['turns'])==n and data()['state']=='done', f'{n} completed turns',25)
        displayed(['user']*n,requests=len(server.prompts))
    def approval():
        return wait(lambda:data().get('approval') and view().get('approval') and data()['approval'],'remote consent',24)
    try:
        assert data()['offline'] and bool(data().get('remoteV2'))==bool(machine)
        assert (data().get('harness')=='cli')==cli
        act('請整理這次的出貨檢查，用中文列出測試結果。 LAB_STREAM')
        done(1)
        assert 'submissions' in data()['turns'][0]['answer']
        shot('timeline')
        if cli:
            act('請建立一份出貨測試檔案。 LAB_BLOCK')
            wait(lambda:data().get('nativeWait'),'native write approval')
            shot('approval')
            act(terminal=True)
            wait(lambda:not view().get('shown'), 'terminal opened')
            shot('terminal')
            assert 'must-not-exist.txt' in c.read(t)
            c.call('keys',t,'esc')
            wait(lambda:not data().get('nativeWait') and data()['state']=='done','write declined')
            assert not (c.root/'synthetic-project'/'must-not-exist.txt').exists()
            assert data()['turns'][-1]['tools'][0]['status']=='denied'
            do('threads-header.chat')
            def mounted():
                refresh()
                return view().get('ready')
            wait(mounted,'Timeline restored')
            act('讓我選配送方式。 LAB_DEV_ASK')
            wait(lambda:'超商取貨' in c.read(t),'select destination')
            wait(lambda:data().get('nativeWait'),'question notice')
            shot('question')
            c.call('keys',t,'enter')
            done(3)
            c.send(t,'手機補充，出貨前請再確認。 LAB_FROM_PHONE',False)
            done(4)
            act('/lab-ship')
            done(5)
            assert data()['turns'][-1]['answer']=='ACK_LAB_SKILL_NATIVE'
            assert data()['turns'][-1].get('skill')=='lab-ship'
            shot('combined')
            act('請等候我確認。 LAB_WAIT')
            wait(lambda:data()['state']=='working' and data()['turns'][-1].get('answer')=='','working')
            time.sleep(.7)
            act('確認完畢。 LAB_NEXT')
            wait(lambda:data()['queue'],'queue')
            shot('queue')
            done(7)
            assert data()['turns'][-1]['answer']=='ACK_LAB_NEXT'
            print('PASS Timeline and native CLI shared the same live session, approvals, terminal switch, Skills and queue')
        else:
            act('在遠端工作區建立出貨測試檔案。 LAB_FILE_WRITE')
            card=approval()
            shot('write')
            act(approval=card['id'],allow=True)
            done(2)
            assert (c.root/'synthetic-project'/'shipping.md').is_file()
            act('請詢問我配送偏好。 LAB_DEV_ASK')
            card=approval()
            shot('question')
            act(approval=card['id'],allow=True,answers={card['input']['questions'][0]['question']:'宅配'})
            done(3)
            shot('tools')
            print('PASS remote Timeline SDK launcher, tool approval, remote file and question')
            original=chart(0)
            act('確認圖表。 [Image 1] LAB_NEXT',inline=[str(original)])
            done(4)
            remote = Path(data()['turns'][-1]['images'][0])
            assert remote.is_relative_to(c.root) and remote.read_bytes()==original.read_bytes()
            assert str(original) not in server.prompts[-1] and server.prompts[-1].count('"type": "image"')==1
            shot('photo')
            print('PASS desktop image arrives once on host')
    except Exception:
        print('Snapshot',str(data())[-880:],view(),flush=True)
        shot('failure')
        raise
