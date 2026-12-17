# Remote Timeline SDK text preview

This branch can drive a dedicated SDK worker in a Herdr remote space. The remote worker owns the model session. Timeline opens a view of that worker and submits commands through the selected Herdr Core machine. Opening the view does not start a second model session.

Use two trusted machines with synchronized clocks and private App profiles. A working Herdr remote space and a verified SSH host are prerequisites. Installing this preview does not create an SSH connection or account.

## Set up the test machines

- Install the branch's Timeline mod on the viewing computer. Local `node` and `hc` must be available to Herdr App. The relay runs from the installed mod, under `mods/timeline-terminal-chat/providers/sdk-relay.mjs`.
- Keep the same checkout on the computer running Claude. Follow the [lab setup](README.md#reproduce) for Node and the SDK dependencies. Use a dedicated absolute directory for the remote App profile. The remote helper imports code from the same checkout. The remote profile must support atomic hard links within the SDK mailbox directory.
- Create `<local-app-home>/data/timeline-terminal-chat/sdk-remotes.json` on the viewing computer. Each key must exactly match a Herdr machine alias. Use absolute paths **on that machine**. Do not put credentials in this file.

```json
{
  "home-pc": {
    "home": "D:/Temp/herdr-test-app",
    "node": "C:/Program Files/nodejs/node.exe",
    "receiver": "C:/work/herdr-threads/research/timeline-sdk/ssh-deliver.mjs"
  }
}
```

Keep the configuration under your control. Never derive a command, Node executable or receiver path from a terminal message or a worker snapshot.

## Try the offline checks

On a single Windows host, follow the lab's [offline instructions](README.md#offline-acceptance) and run the following commands in `research/timeline-sdk`.

```powershell
node --test remote-client.test.mjs
python -B alpha_remote.py
python -B alpha_proof.py --remote
python -B alpha_proof.py --remote --history
```

The first test exercises route binding, handoff cleanup and rejection of modified or misaddressed requests. The second starts two isolated Core sessions and a separate local installation of the relay. A pipe connects the sessions through `hc machine add --via`. The model endpoint is a local fixture. This checks duplicate submission, a lost acknowledgement, two reconnects and an interrupted queue. It also checks that a terminal peer cannot trigger a turn by default. The third command drives a hidden App in a private profile with a separate machine alias and peer input enabled. Set `LAB_PROOF` to an external screenshot directory. This test uses the local pipe and exercises a real remote tab, including queue, Stop, Resume and a report from a second terminal. For a longer run add `--remote-stress` to `python -B alpha_proof.py --remote`. It sends 15 numbered follow-ups separated by varied pauses and checks the worker state, visible rows and model request counts. The last command closes a saved remote worker and reopens its conversation on a different terminal. It checks the old message appears once, the new worker has a different public key, and reopening itself consumes no requests. These tests do not contact a personal machine.

## Optional live text experiment

**Real model usage or charges are possible.** Review the [account and trust requirements](README.md#optional-personal-experiment-with-a-real-provider) first. Use a fresh remote Herdr terminal and a disposable workspace. For example, with the paths above and a separately configured Claude executable, run this on the remote machine.

```powershell
& 'C:\Program Files\nodejs\node.exe' C:\work\herdr-threads\research\timeline-sdk\alpha.mjs --live --remote-text --sdk-root D:\Temp\herdr-sdk-deps --claude (Get-Command claude.exe).Source --app-home D:\Temp\herdr-test-app
```

Wait for READY and select Timeline on that remote tab. The mode supports text, queue, remove, stop and resume of a paused queue. It excludes file tools, shell, attachments and permissions. The worker ignores terminal input by default. Only add `--allow-peers` on a trusted host if other terminals should be able to send reports. Any process able to send a paste to that terminal could then initiate a model request and consume usage. A report is labeled as terminal input and cannot approve operations. By default the conversation lasts for the lifetime of the worker.

## Reopen a saved remote conversation

For explicit persistence, append `--save` when starting the remote worker. Use the same private App profile on that host. Only confirmed conversations can be resumed. To list remote text sessions, run `node <path-to-alpha.mjs> --remote-text --list --app-home <profile>` in the original directory on the worker host. Start the remote worker again with `--remote-text --resume <full-id>` instead of `--remote-text --save` to reopen one of those conversations. Re-enable terminal peers separately if wanted.

The SDK history and Timeline's saved view stay on the remote computer. The viewing App can still have local drafts, short-lived tickets and normal display state. Local and remote histories are separate even under a shared profile. Each reopened worker gets a fresh mailbox and key pair. A new command for the new worker is required to continue. See [session lifetime](README.md#saving-a-local-session) for storage and recovery limits.

## Delivery and trust

- The local App reads the remote heartbeat and snapshot with a machine-qualified read. Missing configuration, an expired heartbeat or a mismatched session prevents submission. There is no fallback to a local terminal.
- A short-lived local file carries the plaintext draft to the relay. The relay removes its ticket before starting `hc`. A crash can leave this file behind. The original plaintext and terminal scrollback can also remain in the remote profile.
- The relay sends a compact encrypted command to the worker's per-process public key through `hc exec --on <machine> --stdin`. The prompt never travels as an argument. The worker checks the command's session, address, PID, sequence and deadline. The envelope helps prevent disclosure if an alias changes after the view was bound. Trust still depends on the originally configured machine, its user account, the SSH connection and the local installation. Anyone with equivalent remote OS access can operate that account.
- A confirmed local rejection restores the draft immediately. Staging confirms only creation of a command slot. Check the worker's matching receipt after reconnecting. Do not retry an uncertain delivery automatically. After 32 newer receipts or a worker restart, check the conversation before re-entering a draft.
