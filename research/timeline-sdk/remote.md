# Timeline in a Herdr remote space

Claude runs on the remote computer. Opening Timeline reads that worker's current view through Herdr and starts no additional model session. Use **Claude Code** for a terminal you can also operate through Herdr Mobile. Choose **SDK** to review tools and send pictures directly in Timeline.

| Operation | Claude Code | SDK |
| --- | --- | --- |
| Send, queue, remove, resume a held queue, steer and stop | Timeline or native terminal where applicable | Timeline |
| Skills, tool permissions and questions | Claude Code's own terminal | Timeline, with Tools and any required project trust enabled |
| Model and effort | Claude Code | Timeline |
| Pictures from the viewing computer | Use the terminal's own supported input | Up to four PNG/JPEG pictures, 4 MiB total |
| Return to a conversation later | Claude Code history | Save on host or resume an existing session |

## Connect a Windows pair

Use two trusted computers, private App profiles, synchronized clocks and an existing Herdr machine alias with a verified SSH host. SSH setup is separate. A user with equivalent access to the remote account can operate the worker. Review the [account and trust requirements](README.md#optional-personal-experiment-with-a-real-provider) before starting Claude. Real requests can consume your plan.

1. Install the matching Threads layout on the viewing computer. Its App needs `node` and `hc` on PATH. The local relay runs from `mods/timeline-terminal-chat/providers/sdk-relay.mjs`.
2. On the host running Claude, install the runtime from `research/timeline-sdk`. The profile must support hard links in its SDK mailbox directory. Use an absolute profile path you control. With existing dependencies you can pass `-SdkRoot` instead of `-InstallDependencies`.

```powershell
$profileDir = 'D:\Temp\herdr-test-app'
.\setup-sdk.ps1 -AppHome $profileDir -InstallDependencies
$runtime = .\setup-sdk.ps1 -AppHome $profileDir -Check | ConvertFrom-Json
$receiver = Join-Path $runtime.home "data\timeline-terminal-chat\runtime\$($runtime.release)\research\timeline-sdk\ssh-deliver.mjs"
if (!$runtime.healthy -or !$runtime.cli -or !(Test-Path -LiteralPath $receiver -PathType Leaf)) {
    throw 'Check the Timeline installation'
}
@{ 'home-pc' = @{ home = $runtime.home; node = $runtime.node; receiver = $receiver } } | ConvertTo-Json
```

3. On the viewing computer, put the generated JSON in `<local-app-home>/data/timeline-terminal-chat/sdk-remotes.json`. Replace `home-pc` with the exact Herdr machine alias. Merge with any existing aliases. Keep credentials out of this file. After a runtime upgrade, check the current release and refresh the path to its receiver. Verify these paths yourself before trusting a configuration.
4. In Threads, open a new tab in that remote space and choose **Timeline**. Check the machine and folder before selecting a session. Missing configuration, a disconnected machine or a failed runtime check leaves the normal terminal available.

## Working on the host

**Claude Code** runs the native terminal and its Mod together. Answer permission prompts and questions in that terminal. If the desktop view loses contact, verify the last action there before continuing. You can close a view without closing the terminal.

**SDK** enables the extended remote protocol (`--remote`). Tools, project settings, MCP servers and HC messages are separate opt-ins. Settings and hooks in trusted projects can run code. Enabling HC messages allows terminal peers to send prompts and consume usage. Peers cannot approve a tool. Tool reviews run against the host project and the worker checks the current approval, turn, tool and expiry again before acting.

Paste or choose pictures explicitly. The relay bundles staged picture bytes with the encrypted command when you submit. A text path remains text. For other files use Herdr's remote Files view, transfer them separately, or ask the agent to work with files already on that host. A local path with the same spelling does not supply the remote contents.

**Resume** lists native sessions for the project on the host. Close the previous writer first. An SDK session started with **Save on host** or `--save` retains history there. Launch options must be chosen again on resume. SDK pages remain on the host. A remote reconnect fetches a bounded view of up to 120 recent turns, sometimes fewer for large responses. Timeline indicates omitted turns. A local SDK reopen on the host can read the saved pages. See [session lifetime](README.md#saving-a-local-session) for storage limits.

For the older text-only preview start the worker with `--remote-text`. It only accepts text, queue management and stop. It cannot inherit attachments, controls or tool permission records, and uses its own confirmed text checkpoints. To list them use `node <path-to-alpha.mjs> --remote-text --list --app-home <profile>` from the same directory on the host.

## Delivery and trust

- The local App pins a route, worker address, PID, session, capabilities and public key. A missing heartbeat, changed route or replaced worker blocks the previous request. Reads and commands stay on the selected machine.
- A local ticket briefly contains plaintext. Pictures are staged under session-specific names. An abrupt shutdown can leave temporary files behind. Protect both profiles, including the remote conversation history and terminal scrollback.
- The relay invokes `hc exec --on <machine> --stdin` once per attempt. Only the intended worker can open the encrypted prompt, approval answers and images. The command must match the next sequence and arrive within 15 seconds of creation. This layer depends on SSH and both trusted installations for endpoint identity.
- Staging confirms only creation of a command slot. The worker reports acceptance separately. A confirmed failure before starting Core releases the draft. On disconnect, reconnect and check for a matching receipt before sending again. After 32 newer receipts or a worker restart, check the conversation. A held queue belongs to the running worker.

## Offline verification

Follow the [lab setup](README.md#reproduce) and [offline acceptance instructions](README.md#offline-acceptance) on Windows. From `research/timeline-sdk` run the following checks.

```powershell
node --test remote-client.test.mjs pictures.test.mjs channel.test.mjs saved.test.mjs
python -B alpha_remote.py
python -B alpha_remote_full.py
```

The first Python check exercises two disposable Herdr Core sessions over a private pipe, including competing senders, lost acknowledgements, queue recovery and rejected peer messages. The second adds remote approvals, a changed route, file operations, questions, native resume, steering, reconnects and replay attempts. It removes a queued 4 MiB picture before dispatch and sends a separate 1.1 MiB picture. An approved shell command contacts a process-verified HC peer. The test checks that its reply cannot invoke another tool or raise a new approval. All model responses come from a loopback fixture.

For the optional SSH run, use a scratch path without spaces, the Windows OpenSSH client and an isolated Python environment. The fixture starts an ephemeral server on `127.0.0.1`, pins a generated host key and accepts only its fresh client key. It always runs a fixed `hc connect` for the disposable Core. It does not execute a client shell command, use personal keys, enable forwarding or install a service.

```powershell
$tools = Join-Path $env:LAB_SCRATCH 'ssh-fixture'
python -m pip install --target $tools paramiko==5.1.0
$previousPath = $env:PYTHONPATH
try {
    $env:PYTHONPATH = $tools
    python -B alpha_ssh.py
    python -B alpha_ssh.py --cli
    # Optional hidden App checks with the same transport
    $env:LAB_PROOF = Join-Path $env:LAB_SCRATCH 'remote-shots'
    python -B alpha_ssh.py --app --cli
    python -B alpha_ssh.py --app
} finally {
    $env:PYTHONPATH = $previousPath
}
```

The CLI variant starts real Claude Code against the offline fixture. It checks a native permission card after reconnect, rejects the write, releases the queue and sends both terminal input and a skill through the same session. Loopback verifies SSH transport and recovery on one host. It does not measure a company network or exercise a physical phone.

For hidden App screenshots set `LAB_PROOF` outside the checkout. Use `python -B alpha_proof.py --remote-full` for SDK, `python -B alpha_proof.py --remote --cli` for native Claude and `python -B alpha_proof.py --remote --remote-stress` for the longer text test.
