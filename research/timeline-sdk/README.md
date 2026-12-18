# Timeline SDK lab

This Windows-only experiment runs a private Herdr Core session, the real TypeScript Claude Agent SDK, and optional interactive Claude and Codex clients. A deterministic model fixture binds to 127.0.0.1 on a random port. No account, real provider endpoint, upstream model, or production mod is required. This folder is outside the layout and its installation path.

## Reproduce

Tested on Windows with hc 0.1.23, Python 3.11, Node 22.22.2, Claude Code 2.1.348, Codex CLI 0.177.4 and PowerShell 7. The Agent SDK uses the specified Claude executable. Supply a clean writable scratch directory outside your profile and repositories. The scripts need a Windows machine with no organization settings that redirect model providers or enable tools. Prefer a disposable account or VM, block external egress, and use only synthetic files. An HC_SESSION name does not restrict another process with the same OS user's privileges.

From this directory, use a separate dependency folder. Set LAB_CODEX_EXE to the path of the actual Windows binary if running the interactive peer check.

```powershell
$env:LAB_SCRATCH = 'D:\Temp\herdr-sdk-scratch'
$env:LAB_SDK_ROOT = 'D:\Temp\herdr-sdk-deps'
$env:PYTHONIOENCODING = 'utf-8'
New-Item -ItemType Directory -Force -Path $env:LAB_SCRATCH,$env:LAB_SDK_ROOT
npm install --prefix $env:LAB_SDK_ROOT --save-exact @anthropic-ai/claude-agent-sdk@0.3.330 zod@4.6.7
node --test protocol.test.mjs
python -B smoke.py
python -B receipts.py
python -B stress.py
$env:LAB_CODEX_EXE = 'C:\path\to\codex.exe'
python -B peers.py
```

Do not run Python with assertions disabled. Run one script at a time. Each test starts a random private Core and stops that Core on exit. It leaves synthetic transcripts, profiles and the event journal under its printed scratch path for inspection. Only the synthetic test folder is eligible for the trust prompt in peers.py. That test uses one fixed MCP tool which reads the sender's diagnostic screen and sends a fixed message back to the lab SDK. The Claude client pre-allows that exact test tool. The harness answers the one-shot Codex prompt only when it matches the expected lab tool. Do not reuse this approval mechanism in a product.

## Scope

- `terminal.mjs` handles Core's bracketed paste and the interrupt key. It renders bounded text and strips controls. This is a diagnostic terminal, without a general-purpose interactive line editor.
- `runtime.mjs` keeps one SDK query open, supplies only synthetic input, serializes turns, exposes a single constrained tool, denies file writes and emits OSC 7501. Each synthetic user message has a UUID. An uncorrelated result stops further submissions. SDK completion is distinct from the outcome of an individual tool.
- `inbox.mjs` reserves an optional `TL1 <epoch> <command UUID> <payload>` format for the isolated, unwrapped test client. An epoch is a per-launch destination, not a credential. Reusing a command ID and identical payload is a no-op. Conflicts, stale requests, wrapped envelopes and a full index fail closed. The live index is deliberately bounded. The journal stores IDs and state, not a complete message archive. `receipts.py` reads it via `hc file read` and verifies unknown outcomes after termination. Native text has no client ID or retry guarantee.
- `history.mjs` compares UUIDs from the SDK history API with the raw synthetic transcript. `stress.py` samples serial timings, concurrent submissions and process memory, then injects a provider error and a process loss.
- `peers.py` drives SDK → interactive CLI → original SDK in two separate pairings. `fixture.py` issues fixed protocol events. The MCP tools cannot accept arbitrary commands, messages or destinations from the model.

The diagnostic bridge and the Timeline SDK transport are different tests. See the remote probe below for the current boundary.


## Timeline alpha

Threads opens one interactive Claude Code process per Timeline tab. The desktop view
and Herdr Mobile share it. The installed runtime uses the Agent SDK for read-only
session listing and history. It excludes the headless query worker. The historical
`sdk` directory and script names are retained for upgrades and the offline lab.
Installing the layout alone leaves the runtime and Claude configuration untouched.

### Open a Timeline tab

On Windows install this branch of Threads in a dedicated Herdr App profile first.
Use Node 22.12 or newer, npm, Herdr Core (`hc.exe`) and Claude Code on PATH.
From this directory choose the same profile explicitly. This setup downloads
dependencies and stages a versioned worker inside that profile.

```powershell
$profileDir = 'D:\Temp\herdr-test-app'
.\setup-sdk.ps1 -AppHome $profileDir -InstallDependencies
.\setup-sdk.ps1 -AppHome $profileDir -Check
```

To reuse the pinned dependencies from [Reproduce](#reproduce), replace
`-InstallDependencies` with `-SdkRoot D:\Temp\herdr-sdk-deps`. The check verifies
the configured runtime and runs an offline listing without starting a model turn.
Rerun setup after changing worker sources. An existing worker keeps its loaded version.

In a trusted space, choose **New tab → Timeline**. Check the folder and the Live
label. The first real turn uses your configured Claude account and can incur charges.
**Start** opens a new session. Click **New session**, then a title, to resume a saved
conversation. Verify the time and short ID. Close the previous writer before resuming.
Ctrl+Shift+Enter starts the tab in the background. For SSH see [remote setup](remote.md).

### Native Claude Code

Upgrade the runtime and the layout together. Start a fresh tab to load the new Mod.
Ordinary tabs stay in Herdr's terminal. The launcher uses Haiku, low effort and default
permission mode. Claude Code loads its own settings, hooks, tools, skills and MCP servers.
Project configuration can run code. Connect only trusted clients to this terminal.

- **Desktop.** Timeline displays streamed text, tools, tasks, skills and reported usage.
  Enter queues a follow-up. Ctrl+Enter steers plain text. Claude may handle that input
  in the current turn or start another. The new session picker reads history without
  starting a model. Loading the Controls menu does not add a model prompt.
- **Native panels.** Answer permissions and questions directly over Timeline. Click
  inside to use Claude's normal keyboard controls. Expand for long changes. Closing
  the panel hides it without deciding anything. **Review here** reopens it. The panel
  also closes if someone answers on mobile. During search or a picture preview,
  finish that operation to see any outstanding review.
- **Controls** lists supported native dialogs such as `/model`, `/permissions` and
  `/tasks`. Open **Live input** to use Shift+Tab or type other CLI commands directly.
  After a native interrupt, check the restored CLI draft and send the next turn in
  this panel if Claude requires it. Effort and task changes appear when the engine
  reports them. Some arrive with the next turn.
- **Mobile.** Attach to the existing Herdr terminal on the host. Claude handles
  mobile input, approvals and skill choices. Keep that process running. Reconnecting
  a client does not require starting another process or resuming a saved copy.
- **Changing conversations.** In Live input, native `/clear`, `/branch` and `/resume`
  rotate the connection after Claude confirms the session ID. The previous draft,
  queue and permissions do not transfer. For a saved conversation, use the launch
  picker to load the full available history. An in-place switch can show just the
  recent native window if the last verified message is unavailable in the archive.
- **Pictures.** The Mod accepts text submissions. Explicit PNG/JPEG attachments
  (up to four, 4 MiB combined) are staged on the Claude host. One prompt references
  those copies and requests Read. This may cost tool tokens, require consent or
  be declined. A preview confirms the attachment, not that the model read it.
  Typed paths stay text. Protect the copies kept under `data/timeline-terminal-chat/sdk`.
- **History.** The launcher uses `listSessions` and `getSessionMessages` for a
  project-scoped resume. A failed history read falls back to at most 160 recent Mod
  messages. The live view holds up to 120 turns. Up to 256 older pages are indexed,
  with a 16 MB view budget. A long history can be partial. Some old images appear
  as placeholders. This display budget does not set Claude's context window.

The launcher stages a private [Claude Code Mod](claude-mod/) with `--plugin-dir`.
The worker exchanges bounded local files under `data/timeline-terminal-chat/native`.
Protect this directory like terminal history. A crash can leave files behind.
The desktop uses the same live terminal for dialogs without reading screen text or
sending synthetic keys. If the Mod cannot load, loses its event stream or cannot
verify the session, inspect the original terminal. Never retry an uncertain send blindly.

### Offline acceptance

Use the dependencies and environment from [Reproduce](#reproduce), with Herdr App available. From the repository root sync the sources with `.\install.ps1 -Sync`, then from this directory run:

```powershell
$env:LAB_PROOF = Join-Path $env:LAB_SCRATCH 'shots'
node --test *.test.mjs claude-mod/*.test.mjs
python -B cli_proof.py
python -B cli_controls_proof.py
python -B cli_pictures_proof.py
python -B alpha_proof.py --cli
python -B alpha_proof.py --cli --remote
```

For authenticated loopback SSH, set up the [temporary Python dependencies](remote.md#offline-verification)
and run `python -B cli_history_proof.py`, `python -B alpha_ssh.py --cli` and
`python -B alpha_ssh.py --app --cli`. This exercises long history, reconnects, pictures,
the desktop overlay and in-place session changes without a company network.

The remaining commands exercise the earlier headless SDK fixtures.

```powershell
python -B alpha_proof.py --remote-full
python -B alpha_proof.py --archive
python -B alpha_proof.py --launcher
python -B alpha_proof.py --develop
python -B alpha_controls.py
python -B alpha_develop.py
python -B alpha_extensions.py
python -B alpha_background.py
python -B alpha_bidirectional.py
python -B alpha_proof.py --shell
python -B alpha_proof.py --history
python -B alpha_proof.py --remote
python -B alpha_proof.py --remote --history
python -B alpha_shell.py
python -B alpha_resume.py
python -B alpha_interop.py
python -B alpha_proof.py --interop
python -B alpha_stress.py
python -B alpha_failover.py
python -B alpha_remote.py
```

The launcher proof checks the New tab flow and explicit resume in a path with spaces. The development proofs exercise project rules, skills, local MCP, per-tool decisions, questions, plan mode and sub-agents. Background tests include a completion while waiting on a file decision and two completions ahead of a queued message. The bidirectional probe approves a command to contact a disposable terminal on the private Core.

The proof drives the actual renderer, composer submit, Escape and Stop in a private Windows App. A disposable copy bypasses the hidden-window pause and invokes controller actions instead of operating your keyboard. It checks separate user and peer roles, repeated inputs, lifecycle notices, in-flight cancellation, early cancellation with draft recovery, streaming text, Markdown and App restart with the same worker. It drops a generated picture into the actual composer and queues two images, then changes the original file before dispatch. The test calls the drop handler in an isolated App profile. It does not operate the system file picker or clipboard. With `--files` the proof also creates, reads and edits a scratch file, checks denial and interruption, and holds a permission request across a window restart. Use `--queue` to exercise the full queue without file tools. The stress script uses a concurrent reader, a deliberately expired request, 30 identical turns and a synthetic HTTP 400. The failover script starts two real workers in one project, swaps their approval replies, stops one process and tries its stale requests against a fresh worker. It also checks that a file created by the replacement invalidates the other pending create request. This tests isolation on one host without restoring an old session. For CLI vs SDK measurements see [the comparison](cost/README.md).

## Historical headless SDK experiments

The diagnostic and query examples below are separate research programs. The installed
Timeline launcher does not offer the headless worker or the flags in these examples.

### Remote transport probe

See [remote setup and limits](remote.md) for the host runtime and the machine alias.
`alpha_remote_full.py` checks SDK operations between two private Core sessions.
`alpha_ssh.py` runs the same suite over OpenSSH with temporary keys.
`alpha_ssh.py --cli` covers the shared native terminal. `cli_proof.py` uses a second
Herdr client at 42 and 38 columns, including detach and reconnect. The tests use
loopback model responses and do not operate a physical phone. The older
`alpha_remote.py` and `alpha_proof.py --remote` exercise the legacy text transport.

### Saving a local session

In the historical headless harness, pass `--save` to give a new session a persistent
Claude ID. Use that ID with Claude Code's `--resume` after closing the test worker.
For current Timeline tabs, see [Native Claude Code](#native-claude-code).

For manual launches, run `node <path-to-alpha.mjs> --list --sdk-root <sdk-root> --app-home <profile>`
from the project to list local IDs and times. Start a worker with `--resume <full-id>` in
place of `--save`. One Timeline worker can hold an ID at a time. The OS releases this lock
on process exit. Claude CLI operates independently, so close the first client yourself.

- The picker calls `listSessions` for this project. The worker rechecks that list and reads
  `getSessionMessages`. Matching Timeline cache entries preserve richer tool details and
  images. Otherwise the view is rebuilt from the SDK messages with inert tool summaries
  and attachment placeholders. Opening the history never sends prompts to the model.
- Legacy remote text workers keep a separate listing and still require a confirmed checkpoint
  on the same host. See [remote text setup](remote.md).
- The provider owns the conversation. Timeline stores a bounded plaintext view in `<app-home>/data/timeline-terminal-chat/sdk-history/` with role, tool and attachment metadata. Saved images remain under the sibling `sdk/` folder. Use a private profile. These files can outlive the worker. There is no automatic retention policy. Removing the preview files does not delete the SDK's native session.
- Each worker starts with fresh permissions and command credentials. Queued requests and
  unsent drafts are never replayed. Re-enable only the options you intend to use.
- `alpha_resume.py` covers worker loss and competing writers. `alpha_interop.py` and
  `alpha_proof.py --interop` exercise CLI and SDK turns in both directions using a loopback
  model fixture. `alpha_proof.py --history` reopens a saved image in a fresh tab.

### Optional personal experiment with a real provider

**Network access and provider charges or plan usage are possible.** The automated acceptance scripts use synthetic responses. Run live tests separately and account for any plan usage. Only launch in a trusted local Herdr environment with a separate test project. Configure the unmodified Claude Code executable yourself. Check which account, API key, organization policies and model routing it uses before connecting. Do not paste secrets into the command line. The approved provider setup for a distributed product is a separate question. See [authentication and credential use](https://code.claude.com/docs/en/legal-and-compliance).

From a fresh local Herdr tab running PowerShell, with the lab version of Threads already installed in a dedicated App profile, run this foreground command. Use absolute paths and point `--app-home` to the same profile as the App:

```powershell
node C:\path\to\herdr-threads\research\timeline-sdk\alpha.mjs --live --sdk-root D:\Temp\herdr-sdk-deps --claude (Get-Command claude.exe).Source --app-home D:\Temp\herdr-test-app
```

Select Timeline with the header or `Ctrl+Shift+K` once READY appears. The terminal shows diagnostic output. Close the test terminal to end the worker. The SDK uses a single streaming query, the Claude Code preset, Haiku and low effort. The live terminal prints main-turn usage when available. Input, output, cache creation and cache reads are separate fields. See [SDK usage tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking).

### Sending and reviewing work

- One active turn. Enter sends a draft, or queues it behind a running turn (up to six items). The pencil removes a queued item and puts it above the current draft after confirmation. The cross discards it. Stop, declined tools and uncertain outcomes pause the queue. Resume releases it in order. Locked workers allow retrieval and removal only. On a local user turn use Ctrl+Enter (Steer now) for an immediate text interruption. It may interrupt work already in progress. Timeline waits for Claude's own result before advancing and never queues a second copy. Pictures and commands use the queue. The Codex provider is outside this experiment.
- Up to 8,192 UTF-16 units per message. A non-image file attachment inserts a project-relative reference. Plain paths and `@mentions` are text. Links in the response require a successful Read, Edit or Write for the target in that turn. Attach up to four PNG or JPEG pictures explicitly (4 MiB combined, 8,000 px per dimension and 16 megapixels per image). The App needs read access to the originals and to its own data under the user's home folder. An inaccessible or unsupported image prevents submission. The worker takes a snapshot at acceptance, sends ordered native image blocks and keeps their bytes out of the UI state. The files can include metadata. Pictures sent to a live provider consume input tokens.
- For local development use `--develop` instead of the limited file and shell probes. Default mode asks before running tools. Plan limits tool calls to reading, searching, questions and leaving the plan. Request a plan in the reply. Accept edits lets the SDK approve eligible new files and targeted edits inside the workspace. Replacing a whole existing file still needs review. A turn allows up to 32 tool steps with bounded previews. Individual operations can be declined if their arguments or combined review payload are too large.
- In development mode Bash, agents, project hooks, skills and MCP can run code with the user's privileges. Review the entire command, sub-agent instructions and arguments. Read and search exclusions for sensitive names reduce accidental exposure but cannot contain such code. Tool use can add model requests and usage. Only grant these capabilities in a trusted project. The App never grants tools to a peer turn.
- Add `--project-settings` to discover skills and commands through the SDK. The command picker filters terminal-only commands. A literal @path or a message containing pictures stays client-composed. Add `--mcp` separately for trusted, configured MCP servers. Availability depends on the host configuration. The status panel shows the last known connection state.
- The local footer lists the SDK's current models, their available effort values and supported permission modes. Changes apply to the active worker only. Context is an estimate from the last main-turn usage, separate from provider quota events. No quota is invented when the SDK supplies none.
- File tools are off by default. Adding `--files` to the worker command enables native Read, Edit and create-only Write under the launch directory. Each local user turn can take up to eight SDK steps. The SDK may call the model again with tool results. Only enable this in a trusted, disposable project. Review the absolute path and contents before choosing **Allow once**, **Deny** or **Stop**. Each card expires after two minutes. Approval is specific to that tool, turn and worker. The target is checked again before approval. A stop after approval cannot undo a file operation.
- Local `--shell` is independent of `--files`. It accepts only the exact commands `pwd`, `ls` and `ls -1` in the launch directory after one-time approval. Use a trusted shell profile, PATH and workspace. `alpha_shell.py` checks native command results, rejection and terminal peer restrictions. `alpha_proof.py --shell` includes the file checks and reviews a Bash request in the App.
- The file policy accepts small UTF-8 text files (up to 256 KiB), skips hidden targets and selected sensitive names, and rejects links, path traversal and unsupported parameters. It inspects file contents locally to check type and detect changes. These checks cannot detect every secret or prevent a different process swapping a path after inspection. The SDK opens the file itself. Do not rely on this as a security boundary.

### Transport and lifetime

- HC peer input is enabled in the private local fixture. Remote workers require explicit opt-in even in offline mode. In live mode `--allow-peers` explicitly lets any process with terminal input access initiate synthetic prompts and consume usage. Leave it off unless all writers are trusted. While processing a local turn, the worker puts incoming peer messages in the same queue with a Herdr label. They cannot be returned to a human draft. It rejects new peer input during an approval, another peer turn, a pause or a full queue. An HC send alone does not confirm model delivery. The worker ignores lifecycle notices as prompts. The PTY provides neither authenticated human identity nor a permission channel. The worker does not send autonomous replies to other terminals.
- By default local settings, skills and additional MCP servers are not requested. Enabling project settings explicitly loads user, project and local configuration, including hooks and memory. Only use it on a trusted host. MCP uses a separate opt-in. The SDK process still runs as the user. A tool allowlist is not OS isolation. Do not use confidential data. The App, local filesystem and Core belong to a single trust domain.
- One mailbox slot per sequence, single-use session ID and a foreground PID bind commands to a specific worker. The last 32 command outcomes are retained by sequence and ID, without prompts or attachment bytes. A Stop targets exactly one UUID. A missing or mismatched result locks the session. Provider failure also locks it because SDK recovery can carry failed input into a later turn. The provider client can retry HTTP within a single turn. Timeline never automatically resubmits the command.
- `<app-home>/data/timeline-terminal-chat/sdk/` contains plaintext transient requests, staged pictures, heartbeat and view snapshots (up to 120 recent turns and roughly 800 KB, responses truncated at 120,000 UTF-16 units). Local turns beyond the current snapshot are stored in separate pages. The viewer reads up to 256 pages and 16 MB of recent pages per session. Saved conversations retain these pages. A missing or older page does not block the current turn. The terminal also retains scrollback. Graceful worker exit attempts cleanup of its own snapshots and pictures. A force-kill, expired command or failed delivery can leave files behind. The App's clipboard exports and draft cache have a separate lifetime. Use a disposable profile. A reader rejects an expired heartbeat. The view cache is never submitted as model history. Reopening the App works while the same Core worker remains alive. By default the session ends with its worker. [Saving a local session](#saving-a-local-session) describes explicit recovery.
