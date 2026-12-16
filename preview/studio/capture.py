"""Capture demonstration views in a hidden, disposable Windows Herdr home.
No agent binaries, credentials, global input, command prompts or paid API calls.
"""
import argparse
import ctypes as ct
import ctypes.wintypes as wt
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--repo", type=Path, default=HERE.parents[1])
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--view", choices=["timeline", "agent", "all"], default="all")
parser.add_argument("--story", choices=["fix", "compare", "review"])
parser.add_argument("--draft", choices=["text","image"])
a = parser.parse_args()
if a.draft and a.story != "fix":
    parser.error("The checkout draft belongs to --story fix")
source = a.repo.resolve() / "threads"
out = a.out.resolve()
if out.is_relative_to(source.parent):
    raise SystemExit("Select a draft output directory outside the checkout")
out.mkdir(parents=True, exist_ok=True)
if os.name != "nt":
    raise SystemExit("This capture helper needs Windows.")
user = ct.windll.user32
user.SetProcessDPIAware()
app, core, node = (shutil.which(cmd) for cmd in ("herdr-app.exe", "hc.exe", "node.exe"))
if not all((app,core,node)):
    raise SystemExit("Herdr App, hc and Node must be on PATH")
APP = "claude-code"
window = subprocess.STARTUPINFO()
window.dwFlags |= subprocess.STARTF_USESHOWWINDOW
window.wShowWindow = 0

def wait(read, name, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        item = read()
        if item: return item
        time.sleep(.22)
    raise RuntimeError("Timed out waiting for " + name)

def hidden(pid):
    found = []
    @ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def visit(hw, _):
        owner = wt.DWORD()
        user.GetWindowThreadProcessId(hw,ct.byref(owner))
        if owner.value == pid:
            rect = wt.RECT()
            user.GetClientRect(hw,ct.byref(rect))
            if rect.right >= 650 and not user.IsWindowVisible(hw) and hw != user.GetForegroundWindow():
                found.append(hw)
        return True
    user.EnumWindows(visit,0)
    if len(found)==1: return found[0]

def resize(pid,width,height):
    hw = hidden(pid)
    if not hw: raise RuntimeError("The preview window must be hidden")
    outer, inner = wt.RECT(), wt.RECT()
    user.GetWindowRect(hw,ct.byref(outer))
    user.GetClientRect(hw,ct.byref(inner))
    # Preserve the same logical size on 100%, 125% and 150% displays.
    ratio = user.GetDpiForWindow(hw) / 120
    width, height = round(width*ratio), round(height*ratio)
    # Keep the hidden client away from the desktop pointer to avoid hover effects.
    x = user.GetSystemMetrics(76) - width - 200
    if not user.SetWindowPos(hw,0,x,40,width+outer.right-outer.left-inner.right,
            height+outer.bottom-outer.top-inner.bottom,4|16|512):
        raise RuntimeError("Could not size the preview window")
    time.sleep(.32)

def put(path, text):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(text,encoding="utf-8",newline="\r\n")

def data(path,obj):
    put(path,json.dumps(obj,indent=2))

def configure(home, agent):
    fx = home / "herdr-app"
    for handle, name, avatar, color in [("store-lead","Store Lead","09","#b391f2"),
                                          ("docs-keeper","Docs Keeper","04","#5fd08a")]:
        folder = home/".herdr-claude-bot/bots"/handle
        data(folder/"bot.json",dict(name=name,avatar=avatar,color=color))
        store = handle == "store-lead"
        title, status, body = ("Tax rules", "needs_you", "## Question\nWhich rates apply to shipping?") if store else (
            "Checkout guide", "done", "## Result\nUpdated the checkout example and checked the links.")
        put(folder/"work/001-review.md",
            f"---\nid: 1\ntitle: {title}\nstatus: {status}\nproject: {home/'acme-store'}\nworkers: []\n---\n{body}\n")
    # Copy only the layout and mod code, with no symlinks to live settings.
    for name in ["mods","layouts","themes"]:
        shutil.copytree(source/name,fx/name)
    shutil.copyfile(source/"keys.json", fx/"keys.json")
    data(fx/"shared.json", {"layout":"threads", "frame.welcomed":"skipped","threads.details":False,
         "threads.update":{"latest":None,"at":int(time.time()*1000),"ok":True}})
    data(fx/"settings.json", {"theme":"threads","updates":"off","telemetry":False,"sounds":{"enabled":False},"layouts":{"threads":{
        "conversation_view":"chat" if agent else "timeline","timeline_usage_limits":not agent,"usage_limits":agent}}})
    data(fx/"window.json", {"state":"windowed","bounds":[30,60,1420,824]})
    layout = fx/"layouts/threads.json"
    obj = json.loads(layout.read_text(encoding="utf8"))
    obj["children"][0]["size"]["px"] = 244
    obj["toast"] = "preview-quiet"
    data(fx/"mods/preview-quiet/mod.json", {"place":"none"})
    put(fx/"mods/preview-quiet/main.js", """import { View, div } from 'gpui-kit';
import { props, closeOverlay } from 'herdr';
export default class Quiet extends View {
  render(cx) {
    if (!this.closed) {
      this.closed = true;
      const id = props().overlay;
      cx.timer.after(10, () => closeOverlay(id));
    }
    return div();
  }
}
""")
    data(layout,obj)
    # Exercise the real renderers in the background. Visibility and the
    # disclosure state are pinned to avoid any desktop interaction. Never patch a live mod.
    def replace(mod, needle, text, filename="main.js"):
        path = fx/"mods"/mod/filename
        s = path.read_text(encoding="utf8")
        if s.count(needle)!=1: raise ValueError("Update preview fixture for "+mod+" "+needle)
        put(path, s.replace(needle,text))
    replace("threads-agents","window()?.visible !== false && panel","panel")
    mod = "terminal-chat" if agent else "timeline-terminal-chat"
    # The agent fixture supplies snapshots. No status line installation or
    # user configuration is needed to show the real limit controls.
    for view in ("timeline-terminal-chat", "terminal-chat"):
        replace(view, "export const syncRelay = (...args) => relay().sync(...args);",
                "export const syncRelay = async () => null;", "providers/claude/relay.js")
    # The slash menu normally starts a Claude CLI process for its command list.
    if agent:
        replace(mod, "this.loadCatalog(cx);", "")
    replace(mod, "if (window()?.visible === false) return false;", "")
    # A first paint can precede both the screen read and the quota snapshot.
    # Observe the same state the composer uses, only in the disposable copy.
    anchor = "if (this.launcher) return this.pickList(cx);"
    replace(mod, anchor, anchor+"""
    const limit = (this.limits?.saved ?? this.limits)?.five;
    if (!this.previewReady && this.line?.model && this.line.effort && limit && this.modeNow() === "auto") {
      this.previewReady = true;
      setShared("preview.footer", [this.line.model, this.line.effort, this.modeNow(), limit.pct]);
    }""")
    if a.draft:
        # Only restore an unsent draft in the private App. setText creates real
        # inline tokens and the thumbnail through the mod's normal draft path.
        files = []
        question = "Does the $50 minimum apply after discounts?"
        if a.draft == "image":
            pastes = fx/"data"/mod/"pastes"
            pastes.mkdir(parents=True,exist_ok=True)
            for name in ("checkout-before.png", "checkout-after.png"):
                shutil.copyfile(out/name, pastes/name)
                files.append((pastes/name).as_posix())
            question = "Does the change from [Image 1] to [Image 2] look right?"
        draft = json.dumps(question)
        anchor = "this.takeDraft(cx);"
        replace(mod,anchor,anchor+f" this.setText({draft}, cx, {json.dumps(files)});")
    action = """
    for (const row of this.rows) if (row.kind === "turn") {
      this.open.add(row.key);
      for (const step of row.items) if (step.kind === "group") this.open.add(step.key);
    }""" if agent else """
    const firstPrompt = this.rows.find(r => r.kind === "user");
    if (firstPrompt) this.folded.add(firstPrompt.key);
    this.open.add("ops|trace");"""
    # In the story set Timeline keeps its tool summary folded. Only the
    # shipping example in Agent Chat needs an open work card.
    if not a.story or (agent and a.story == "fix"):
        anchor = "this.todos = tl.todos;"
        replace(mod,anchor,anchor+action)
    configure_env = {k:v for k,v in os.environ.items() if not re.search(
        r"API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|ANTHROPIC|^AWS_|^OPENAI_|^SSH_|^GH_|^GITHUB_|^AZURE_|CREDENTIAL|^CODEX_|^RUST_LOG|^NODE_OPTIONS|^POSTER_|^CLAUDE_|^HC_|^HERDR_|^XDG_",k,re.I)}
    for key, name in dict(USERPROFILE=".",HOME=".",XDG_CONFIG_HOME=".config",XDG_DATA_HOME=".data",
             XDG_STATE_HOME=".state", XDG_RUNTIME_DIR=".run", XDG_CACHE_HOME=".cache",APPDATA="roaming",
             LOCALAPPDATA="local", TEMP="tmp", TMP="tmp",CLAUDE_CONFIG_DIR=".claude").items():
        (home/name).mkdir(exist_ok=True)
        configure_env[key]=str(home/name)
    # Never run a model CLI discovered on the user's PATH.
    path_dirs = [Path(node).parent, Path(core).parent, Path(app).parent, Path(os.environ["SystemRoot"])/"System32",
                 Path(os.environ["SystemRoot"])/"System32/WindowsPowerShell/v1.0", Path(os.environ["SystemRoot"])]
    configure_env["PATH"] = os.pathsep.join(str(p) for p in path_dirs if not any(
        (p/(tool+suffix)).exists() for tool in ["claude","codex"] for suffix in [".exe",".cmd",".bat"]))
    configure_env.update(HOMEDRIVE=home.drive,HOMEPATH=str(home)[len(home.drive):],HERDR_APP_HOME=fx.as_posix(),
                         HERDR_TELEMETRY='0',DO_NOT_TRACK='1',HC_SESSION=home.name, POSTER_VIEW="agent" if agent else "timeline")
    if a.story:
        configure_env["POSTER_STORY"] = a.story
        if a.story == "compare":
            # Put the attachments in the isolated chat cache before the first
            # paint, just as if they had been pasted into this view.
            pictures = fx/"data"/mod/"pastes"
            pictures.mkdir(parents=True,exist_ok=True)
            for image in ("line.png", "bars.png"):
                shutil.copyfile(out/image, pictures/image)
            configure_env["POSTER_PICTURES"] = str(pictures)
    return configure_env

def session(home, agent):
    env = configure(home, agent)
    def run(*args, optional=False):
        reply = subprocess.run(args, cwd=home, env=env, stdin=subprocess.DEVNULL,
             capture_output=True, timeout=18, startupinfo=window, creationflags=subprocess.CREATE_NO_WINDOW)
        text = reply.stdout.decode("utf-8",errors="replace")
        if not optional and reply.returncode:
            raise RuntimeError(f"{Path(args[0]).stem} {args[1]} failed: "+(reply.stderr.decode("utf-8","replace")+text)[:480])
        try: return json.loads(text or "{}")
        except ValueError: return {}
    def do(command, **args):
        answer = run(app,"do",command,json.dumps(args))
        if answer.get("error") or answer.get("ok") is False:
            raise RuntimeError(f"{command}: {answer}")
        return answer
    spaces = []
    proc = server = None
    def add(folder,name,title,kind=APP,state="idle",space=None,lead=False):
        root=home/folder
        root.mkdir(exist_ok=True)
        options = dict(space=space,name=title) if space else dict(name=name,tab=title)
        argv = [node,str(HERE/"agent.cjs"),"lead" if lead else "extra", state,kind,title,title]
        info = do("tab.new" if space else "space.new",folder=str(root),argv=argv,focus=False,**options)
        if not space: spaces.append(info["space"])
        return info
    def sub(parent,name,kind,state,title):
        result=run(core,"run","--bg","--keep","--json","--no-notify","--parent",parent,
            "--name",name,"--cwd",str(home/"acme-store"),"--",node,str(HERE/"agent.cjs"),"extra",state,kind,title,title)
        return result.get("address") or result["terminal"]
    def shot(name,width,height):
        if a.story == "compare" or a.draft == "image":
            # Thumbnails decode asynchronously. Force a fresh layout once they load.
            resize(proc.pid,width-32,height)
            run(app,"shot",str(home/"warmup.png"))
            time.sleep(.4)
        resize(proc.pid,width,height)
        # Offscreen GPUI paints on demand. Let the controls settle after each resize.
        def painted():
            run(app,"shot",str(home/"frame.png"))
            state = json.loads((home/"herdr-app/shared.json").read_text(encoding="utf8"))
            return state if state.get("preview.footer") else None
        shared = wait(painted, "the model, permission mode and 5h limit", timeout=12)
        if shared["preview.footer"] != ["Opus 5.5","high","auto",32]:
            raise RuntimeError(f"Unexpected preview footer: {shared['preview.footer']}")
        for _ in range(4):
            time.sleep(.26)
            run(app,"shot",str(home/"frame.png"))
        status = run(app,"status")
        if shared.get("threads.chat",{}).get(lead["tab"]) != lead["terminal"]:
            raise RuntimeError("The selected chat is not showing the demonstration session")
        if status.get("errors"): raise RuntimeError(str(status["errors"])[:680])
        shutil.copyfile(home/"frame.png",out/(name+".png"))
        print("Captured",name)
    try:
        version = subprocess.check_output([app, "--version"], cwd=home, env=env, timeout=5,
                       startupinfo=window,creationflags=subprocess.CREATE_NO_WINDOW).decode().split()[-1]
        data(home/"herdr-app/update-notes.json", {"last_run":version, "presented":[]})
        run(core,"server","start","--json")
        server=run(core,"server","status","--json")["pid"]
        proc=subprocess.Popen([app],cwd=home,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
           stderr=subprocess.DEVNULL,startupinfo=window,creationflags=subprocess.CREATE_NO_WINDOW)
        wait(lambda: hidden(proc.pid),"the hidden Herdr window")
        wait(lambda: run(app,"status",optional=True),"the preview App")
        if run(app,"ls").get("spaces") != []:
            raise RuntimeError("Expected an empty preview home")
        title = {"fix":"Shipping fees", "compare":"Order trends", "review":"Cart performance"}
        lead=add("acme-store","Acme Store",title.get(a.story,"Checkout totals"),lead=True)
        print("Demo session",env["POSTER_VIEW"],home.name,"Herdr",version)
        if not agent:
            second = add("acme-store","","Tax rules","codex","working",lead["space"])
            ui=add("design-system","Design System","Button tokens",APP,"blocked")
            add("design-system","","Contrast","codex","working",ui["space"])
            add("docs-site","Documentation","API reference",APP,"idle")
            if a.story == "compare":
                sub(lead["terminal"],"order-data","codex","done","Check daily totals")
                chart=sub(lead["terminal"],"charts",APP,"working","Build the weekly dashboard")
                sub(chart,"contrast","codex","working","Check dark mode")
                sub(chart,"labels",APP,"done","Add weekday labels")
                sub(lead["terminal"],"mobile",APP,"working","Preview small screens")
            elif a.story == "review":
                sub(lead["terminal"],"web-vitals","codex","working","Profile the product page")
                bench=sub(lead["terminal"],"benchmarks",APP,"done","Measure the cart flows")
                sub(bench,"cold-start","codex","done","First page load")
                sub(bench,"coupons",APP,"done","Apply a coupon")
                sub(lead["terminal"],"ci-budget",APP,"working","Add a performance check")
            else:
                sub(lead["terminal"],"tax-review","codex","working","Review tax rounding")
                test=sub(lead["terminal"],"test-suite",APP,"working","Check edge cases")
                sub(test,"discounts","codex","done","Coupon combinations")
                sub(test,"shipping",APP,"working","Free shipping threshold")
                sub(lead["terminal"],"checkout-ui",APP,"done","Check the order summary")
        do("space.select",id=lead["space"])
        do("tab.select",id=lead["tab"])
        wait(lambda: run(app,"status").get("tab") == lead["tab"],"the active tab")
        wait(lambda: any((home/".claude/sessions").glob("*.json")),"demo transcript")
        time.sleep(1.2)
        do("threads-header.chat")
        if not agent:
            do("layout.show",id="panel")
            do("layout.resize",id="panel",px=326)
            shot("threads",1810,919)
            if not a.story: shot("threads-detail",1650,918)
            # An unrelated Codex tab belongs only on the layout poster.
            do("tab.close",id=second["tab"],confirmed=True)
        do("layout.hide",id="panel")
        do("layout.hide",id="sidebar")
        # The real thumbnail tray adds a row. Keep the same A-frame aspect
        # ratio and allow enough height to show the opening prompt in full.
        if a.draft == "image":
            if agent: shot("agent",1600,896)
            else: shot("timeline",1528,867)
        else:
            shot("agent" if agent else "timeline",1440,817 if not agent else 806)
        if not a.story: shot("agent-detail" if agent else "timeline-detail", 1080 if agent else 1120,841)
    finally:
        # These handles, IDs and the session name belong to this invocation alone.
        try:
            put(home/".claude/close-fixture","done")
            time.sleep(.55)
            if proc and proc.poll() is None:
                for space in reversed(spaces):
                    run(app,"do","space.close",json.dumps(dict(id=space,confirmed=True)),optional=True)
        finally:
            if proc and proc.poll() is None:
                hw = hidden(proc.pid)
                if hw: user.PostMessageW(hw,16,0,0)
                try: proc.wait(3)
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    proc.wait(5)
            if server and run(core,"server","status","--json",optional=True).get("pid")==server:
                run(core,"server","stop","--json")
            print("Closed preview session",home.name)

for view in ("timeline","agent"):
    if a.view in (view,"all"):
        home = Path(tempfile.mkdtemp(prefix="poster-")).resolve()
        try:
            session(home, view=="agent")
        finally:
            # Windows can briefly retain the working directory after Core exits.
            for attempt in range(96):
                time.sleep(.25)
                try:
                    shutil.rmtree(home)
                    break
                except PermissionError:
                    if attempt==95: raise
                    if attempt==6: print("Waiting for Windows to release the demo folder")
