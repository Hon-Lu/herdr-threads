"""Acceptance cases for alpha_proof's private Herdr App only."""
import threading
import time
from pathlib import Path


def verify(c,t,machine,read,view,act,snap,wait,displayed,snapshot,cli,do,refresh,server,chart):
    prefix = ('ssh-' if machine else '') + ('cli-' if cli else 'sdk-')
    def data():
        # Windows can temporarily deny a read while the worker atomically
        # replaces or rotates its view. Accept only a complete snapshot.
        def available():
            row=read(snapshot)
            return row if isinstance(row.get('turns'),list) and row.get('session') else None
        return wait(available,'published Timeline view',3)
    def shot(name):
        # Give Herdr's host notifications time to clear before capturing a
        # dialog or completion. The queue fixture stays open until the shot.
        time.sleep(9 if name in ("timeline","approval","question","combined","photo","queue",
                                "allow","edit","diff","interrupted","cleared") else 1.2)
        snap(prefix+name)
    def done(n):
        def finished():
            row=data()
            return len(row['turns'])==n and row['state']=='done'
        wait(finished, f'{n} completed turns',25)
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
            wait(lambda:view().get('shown') and view().get('panel'), 'embedded review panel')
            shot('approval')
            assert 'must-not-exist.txt' in c.read(t)
            handheld=t
            if not machine:
                from cli_proof import narrow, capture
                handheld=narrow(c,t,'phone-panel',42)
                wait(lambda:'must-not-exist.txt' in c.read(handheld),'same pending permission on phone')
                capture(c,handheld,'phone-panel')
                assert view().get('shown') and view().get('panel') and data().get('nativeWait')
            c.call('keys',handheld,'esc')
            wait(lambda:not data().get('nativeWait') and data()['state']=='done','write declined')
            assert not (c.root/'synthetic-project'/'must-not-exist.txt').exists()
            assert data()['turns'][-1]['tools'][0]['status']=='denied'
            wait(lambda:view().get('shown') and not view().get('panel') and view().get('ready'), 'approval closes in Timeline')
            if not machine:
                assert c.get(t)['state']=='live'
                c.call('kill',handheld)
                print('PASS attached 42-column client rejected the pending request, Timeline stayed selected and closed its panel',flush=True)
            act('讓我選配送方式。 LAB_DEV_ASK')
            wait(lambda:'超商取貨' in c.read(t),'select destination')
            wait(lambda:data().get('nativeWait'),'question notice')
            wait(lambda:view().get('shown') and view().get('panel'), 'embedded question panel')
            shot('question')
            c.call('keys',t,'enter')
            done(3)
            assert '配送方式' in data()['turns'][-1]['tools'][0]['input']['description']
            c.send(t,'手機補充，出貨前請再確認。 LAB_FROM_PHONE',False)
            done(4)
            act('/lab-ship')
            done(5)
            assert data()['turns'][-1]['answer']=='ACK_LAB_SKILL_NATIVE'
            assert data()['turns'][-1].get('skill')=='lab-ship'
            shot('combined')
            # Wait for the *desktop* receipt. On SSH the host can be working
            # while the client's first submit is still awaiting confirmation.
            server.queue_gate = threading.Event()
            try:
                act('請等候我確認。 LAB_WAIT')
                wait(lambda:data()['state']=='working' and view().get('status')=='working' and
                     not view().get('sending') and not view().get('draft'),'confirmed initial turn')
                act('確認完畢。 LAB_NEXT')
                wait(lambda:len(data()['queue'])==1 and view().get('queue'),'queue')
                shot('queue')
            finally:
                server.queue_gate.set()
            done(7)
            assert data()['turns'][-1]['answer']=='ACK_LAB_NEXT'
            print('PASS Timeline and native CLI shared the same live session, embedded approvals and questions, Skills and queue',flush=True)
            original=chart(0)
            act('[Image 1]', inline=[str(original)])
            done(8)
            image=data()['turns'][-1]
            uploaded=Path(image['images'][0])
            assert image['text']=='[Image 1]' and uploaded.is_relative_to(c.root)
            assert uploaded.read_bytes()==original.read_bytes(), 'picture arrived on the host'
            assert uploaded.as_posix() in server.prompts[-1]
            shot('photo')
            print('PASS one image-only turn, one host receipt, verified exact attachment',flush=True)
            assert 'model' in data()['controls']['panels']
            before='草稿保留 · keep this line'
            act(before, draft=True)
            act(panel='controls')
            shot('controls')
            act(panel='dismiss')
            for panel in ['model','effort','permissions','tasks']:
                count=len(server.prompts)
                act(panel=panel)
                wait(lambda:view().get('panel') and view().get('shown') and data().get('nativeWait'), 'open '+panel,18)
                shot(panel)
                c.call('keys',t,'esc')
                wait(lambda:not view().get('panel') and view().get('shown') and not data().get('nativeWait'), 'close '+panel,12)
                assert len(server.prompts)==count and view().get('draft')==before
                assert not data().get('queue') and len(data()['turns'])==8
                print('PASS embedded native '+panel+' with draft retained', flush=True)
            act('/model')
            wait(lambda:view().get('panel') and data().get('nativeWait') and not view().get('draft'),'composer opens named panel')
            c.call('keys',t,'esc')
            wait(lambda:not view().get('panel') and not data().get('nativeWait'),'composer panel closed')
            assert len(server.prompts)==count and len(data()['turns'])==8
            print('PASS /model in composer opens panel without sending it as text',flush=True)
            if not machine:
                # After a phone prompt during search, returning to the transcript
                # must surface the still-pending native approval without a new turn.
                act(find='LAB_STREAM')
                wait(lambda:view().get('hits'), 'search is active')
                c.send(t,'LAB_FILE_WRITE',False)
                wait(lambda:data().get('nativeWait') and 'shipping.md' in c.read(t),'incoming approval during search')
                time.sleep(.7)
                assert view().get('shown') and not view().get('panel')
                act(find='')
                wait(lambda:view().get('panel'),'review after search closes')
                path=server.project/'shipping.md'
                assert path.parent==c.root/'synthetic-project' and not path.exists()
                wait(lambda:'❯ 1. Yes' in c.read(t) and 'Review: pending' in c.read(t),'exact synthetic write')
                shot('allow')
                c.call('keys',t,'enter')
                done(9)
                wait(lambda:not view().get('panel') and view().get('shown'), 'review completed')
                assert path.read_text(encoding='utf8')=='# Shipping\n\nReview: pending\n'
                assert data()['turns'][-1]['tools'][0]['status']=='ok'
                assert data()['turns'][-1]['tools'][0]['diff']['add']==3
                print('PASS review deferred during search, accepted exactly one isolated write inside Timeline',flush=True)
                act('請更新剛建立的檔案。 LAB_FILE_EDIT')
                wait(lambda:view().get('panel') and data().get('nativeWait') and 'shipping.md' in c.read(t)
                     and 'Review: complete' in c.read(t) and '❯ 1. Yes' in c.read(t),'review synthetic edit',20)
                shot('edit')
                c.call('keys',t,'enter')
                done(10)
                assert path.read_text(encoding='utf8')=='# Shipping\n\nReview: complete\n'
                assert data()['turns'][-1]['tools'][0]['diff']['lines']==['-Review: pending','+Review: complete']
                act(panel='expand-change')
                shot('diff')
                print('PASS actual Write and Edit results contain only the expected file changes',flush=True)
                act('請先暫停。 LAB_HOLD')
                wait(lambda:any('LAB_HOLD' in prompt for prompt in server.prompts),'interruptible turn')
                c.call('keys',t,'esc')
                wait(lambda:data()['turns'][-1]['status']=='interrupted','native interrupt')
                wait(lambda:view().get('panel') and view().get('shown'),'native input after interruption')
                shot('interrupted')
                c.send(t,'LAB_RESUME',False)
                # The last streamed token can precede turn.complete. Wait for
                # the verified desktop state before testing a new idle send.
                done(12)
                assert data()['turns'][-1]['answer']=='ACK_LAB_RESUME'
                wait(lambda:view().get('shown') and not view().get('panel'),'return to composer after stop')
                act('接著檢查出貨。 LAB_NEXT')
                done(13)
                assert data()['turns'][-1]['answer']=='ACK_LAB_NEXT'
                print('PASS native interruption followed by visible live input, then Timeline submission',flush=True)
            # The same terminal can change Claude sessions without restarting.
            # A fresh mailbox must bind before the desktop accepts another turn.
            old=data()
            before='這段只屬於上一個對話'
            act(before,draft=True)
            wait(lambda:view().get('draft')==before,'old conversation draft')
            c.send(t,'/clear',False)
            wait(lambda:data().get('session') and data()['session']!=old['session'],'new session after /clear',20)
            wait(lambda:view().get('ready') and view().get('shown') and not view().get('rows') and not view().get('draft'),'fresh Timeline in the same tab',20)
            current=data()
            assert current['pid']==old['pid'] and current['nativeId']!=old['nativeId']
            assert not current['queue'] and not current['receipts'] and not current.get('locked')
            act('接著確認新對話。 LAB_NEXT')
            done(1)
            assert data()['turns'][0]['answer']=='ACK_LAB_NEXT' and before not in str(server.prompts[-1])
            shot('cleared')
            print('PASS /clear rebound Timeline on the same PID with empty history, draft, queue and receipts',flush=True)
            c.send(t,'/resume '+old['nativeId'],False)
            wait(lambda:data().get('nativeId')==old['nativeId'] and data()['session']!=old['session'],'return to the original Claude conversation',20)
            wait(lambda:view().get('ready') and view().get('shown') and len(view().get('rows',[]))>2,'resumed history',20)
            rebound=data()
            assert rebound['pid']==old['pid'] and any('LAB_STREAM' in row['text'] for row in rebound['turns'])
            assert not any('接著確認新對話' in row['text'] for row in rebound['turns'])
            assert not rebound['queue'] and not rebound['receipts'] and not view().get('draft')
            act('繼續原本的會話。 LAB_RETURN')
            wait(lambda:data().get('state')=='done' and data()['turns'][-1]['answer']=='ACK_LAB_RETURN','desktop after native resume',20)
            assert len(data()['turns'])==len(rebound['turns'])+1
            print('PASS /resume returned to the original conversation with a fresh mailbox and accepted one desktop turn',flush=True)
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
