# Herdr Threads

![Windows](https://img.shields.io/badge/Windows-supported-0078D4?style=flat-square&logo=windows&logoColor=white) ![Herdr App](https://img.shields.io/badge/Herdr%20App-0.1.15-6E56CF?style=flat-square) ![License](https://img.shields.io/badge/license-Apache%202.0-D22128?style=flat-square) ![Inspired by T3 Code](https://img.shields.io/badge/inspired%20by-T3%20Code-EC4899?style=flat-square)

A layout for [Herdr App](https://herdr.dev) in the style of [T3 Code](https://github.com/pingdotgg/t3code).
Every Herdr tab is a card in one list, the way T3 Code lists its threads, and every agent stays a
real terminal you can type into, start with any flags and share with the agent. On screen it uses
Herdr's words: spaces, tabs, agents and sub-agents.

| | What it is |
| --- | --- |
| [**threads**](threads) | The layout: a thread list on the left, a header with the tab's state and sub-agents, a side panel for sub-agents, Files and Mentions, and a New tab dialog. Includes all its mods. |
| [**agent-console**](agent-console) | A full-width view of a local or remote Claude Code session. Inspect tool output and quote a selection in your next message. Included in Threads and available as a pane in any layout. |
| [**herdr-claude-bot**](herdr-claude-bot) | The layout's bots, as a mod for any layout: long-running Claude Code agents that hand work to sub-agents in your projects, check it and remember, with their Tasks and Memory. |
| [**threads-files**](threads-files) | The layout's Files, as a mod for any layout: the tab's folder as a tree and the file you pick beside it. Ctrl+click a path an agent printed and it opens at its line. |
| [**threads-new**](threads-new) | The layout's New tab and New space dialogs, as a mod for any layout: a Terminal or any agent (several at once), Code Mode or a worktree. |

Made for Windows. macOS and Linux should mostly work but are untested.

## threads

![Herdr Threads](threads/preview.png)

- **Tab list.** Each tab is a card: the agent's icon, its title (the agent's own task title) and
  its state (`Approval`, `Done`, `Working 4m`, or how long ago). Grouped by space by default (one line
  per tab, as Herdr works by space), or list tabs on their own (two lines: space and branch
  under the title). Pinned, Working and Settled sections, search, a folded rail. Drag spaces
  and tabs to reorder them; they slide into place. With more than one machine, the list shows
  one at a time: a switch at the bottom changes it in one click, it follows the tab you look
  at, and it shows when another machine has an agent waiting for approval.
- **Bots.** Long-running Claude Code agents that use Claude's own memory: tell one what you want,
  it hands the work to Claude or Codex sub-agents in your projects, checks it, and lists in its Bot tab what
  needs you. Its Memory tab shows what Claude just learned about the bot and each project: click one to read it,
  or hand it to the bot to change, remove or move. Each bot
  has a handle you pick, which names its folder in `~/.herdr-claude-bot` on its machine (`herdr-claude-bot`, for any layout).
  Connected to another machine, you see and run that machine's bots there as you do here. A removed
  bot waits under Recently removed, below the bots, to be brought back or deleted for good (to the
  Recycle Bin).
- **Header.** The space and its tabs as Herdr's tab bar (switch, rename, drag to reorder, close,
  +), the shown tab's state and the panel toggles.
- **Agent Console** (`Ctrl+Shift+K`). Switch between the terminal and a full-width view of a
  local or remote Claude Code session. Expand a tool call to inspect a command, its output or a diff.
  The switch follows the focused Claude agent. If several share the tab, use the chevron to pick one.
  Each tab remembers its choice. Switch back to use the same terminal at any time.
- **Details card.** Machine, folder, branch ↑↓, changed lines, the pull request, sub-agents and
  time, with Open in VS Code and × at the top right.
- **Sub-agents side panel.** The tab's agents as a tree: each sub-agent a two-line card on a
  rail under the agent that started it, with its last line and buttons; what a sub-agent
  starts in turn, one line each (the main agent's folds). Watch any
  sub-agent's live terminal in a panel tab, type into it, open it as a pane, peek, or stop it.
- **Peek.** Click a sub-agent and its terminal opens over the window, ready to type into. Its bar
  moves it into the side panel or closes it.
- **Nothing lost in the background.** A sub-agent whose parent ended stays in its tab, marked
  "parent ended". One whose tab is gone too shows up at the bottom of the sidebar ("1 without a
  tab"), and so does a server, command or shell left that way: look at it or end it from there.
- **New tab / New sub-agent** (`Ctrl+Shift+T`). A plain Terminal, or an agent (Shift+click
  several: one tab each) with flags, Claude's Code Mode, or a new worktree. You tell the agent
  what to do in its own input once it opens.
  **New space** always makes a new space, on the machine you choose, even in a folder another
  space already uses. New sub-agent starts one under the tab's main agent
  (`hc run --parent`). Every field is optional.
- **Clickable agent output.** Ctrl+click a file path in a terminal and it opens beside the
  terminals at its line. The **Mentions** tab lists everything the tab's agents printed that
  points somewhere (files with their line, even `src\db\schema.sql:10`, sub-agents by name or
  address, links, PRs and issues).
- **Files beside the terminals.** The tab's folder as a tree (search, Git marks, live refresh) and
  a preview next to it: code with syntax colors at its line, Markdown rendered, images with zoom.
  Edit and save in place. `F11` lets Files take the whole work area while the terminals keep running.
- **Go to** (`Ctrl+Shift+G`): one box for every tab, agent, terminal and mentioned file.
- **Updates.** The version sits at the bottom of the sidebar. When a new release is out it
  turns into "Update to x": its notes, and a message to paste to your agent, which installs it.
  Check by hand from the same button or the palette ("Threads: Check for updates").
- **Claude stays fullscreen.** Claude Code started from this layout keeps its fullscreen screen even
  when a tab is closed right after it starts (see [Good to know](#good-to-know)).

## Install

The easiest way: ask the agent in your Herdr terminal, for example
"Add this layout: https://github.com/Hon-Lu/herdr-threads/tree/main/threads".

To do it by hand on Windows, clone the repository and run its installer:

```powershell
git clone https://github.com/Hon-Lu/herdr-threads "$HOME\herdr-threads"
& "$HOME\herdr-threads\install.ps1"
herdr-app do layout.switch --name threads
```

`install.ps1` copies the mods, the layout and the `threads` theme into `~/.config/herdr-app`, and
adds the `layout:threads` keys to your `keys.json` (only the ones missing, leaving your own
bindings alone). It needs nothing else installed.

Copying by hand works too: `threads/mods/*` into `mods/`, `threads/layouts/*` into `layouts/`,
`threads/themes/*` into `themes/`, and the lines of `threads/keys.json` into your `keys.json`.

`Ctrl+Shift+L` switches back to your other layouts. To update, ask your agent with the message
the update dialog gives you, or `git pull` and install again. Each release is tagged (`v0.1.0`)
and listed under [Releases](https://github.com/Hon-Lu/herdr-threads/releases).

When upgrading from an older chat view, save any unsent draft and review its queue
first. The installer archives the retired mod under `data/threads-install/`, keeping
existing attachments and usage records in place. Agent Console never sends messages
from a queue identified only by a terminal address.

If you enabled **Usage limits in Agent Console**, turn it off before uninstalling.
Use **Settings > Look** in Threads or the usage card in a standalone pane. Wait for
the change to finish so Claude Code can use your original status line again.

## Agent Console

Agent Console follows Claude Code on this computer or a connected Herdr machine. A numbered rail pairs
each **You** prompt with the **Claude** response. Click anywhere along the left rail to
fold the response, its tools, any sub-agent reports and Claude's follow-up together.
Click the number or the gutter beside the prompt to reopen the turn.
Sub-agent replies are indented under their sender's name. Click the first line or
**Show more** to read a long report. Click the sender's row to collapse it.
Exit notifications stay on a separate status line.
Consecutive successful tools share an expandable line. Running and failed steps stay
visible. Commands from the terminal have a separate **Terminal** row at the point they
occurred. Expand repeated `/model` entries to inspect the individual receipts. A skill
you invoke at the start of a prompt gets its own numbered turn. A confirmed skill
appears in pale gold in Threads dark, or with a sparkles icon when the text has complex formatting.
A name mentioned mid-sentence stays plain until a matching skill call succeeds.
Attached images fit together in order and
wrap onto another line when space is tight. Click a thumbnail to open the image.

To ask about a failed command, expand it, select the relevant output and
choose **Quote selection**. The reply arrow next to Claude quotes the selected passage
or the whole reply. Expand the quote above the draft to check the source or remove it
with **×**. The quote is included only when you send the message.

In a syntax-highlighted code block, click **Select** next to **Copy** and drag
across the lines you want to copy or quote. **Done** or Esc restores the colors.
Plain text is directly selectable. **Copy** always copies the entire block,
including lines beyond a shortened preview.

The eye in the footer hides or shows tool details. Open the **gear** beside it to
choose installed fonts for Latin text, Chinese or mixed text, and code blocks. Adjust
text size, weight and line spacing with a live preview. Drafts and slash commands use
the same reading settings as messages. **Follow terminal** temporarily
uses the terminal font settings. Turn it off to resume your choices. **Restore** clears
your changes in all Agent Console panes and returns to 14 px text on a 24 px line.
The terminal keeps its own settings. In the Threads dark theme, inline code uses
light lavender text.

When Claude Code shows background work, the footer lists counts such as **1 shell, 1 monitor**.
Click the count to see available names, elapsed times and failures. **View terminal** takes
you to the same terminal to manage the jobs. Esc closes the card and keeps your draft.
The main conversation can be **Ready** while these tasks run. If the terminal only reports
a total, the card shows that total. **Status unknown** means the latest count could not
be verified. The same controls work in a Herdr SSH space.

Scroll up to load older messages automatically. During a slow read, a placeholder
appears above the conversation. The scrollbar covers all loaded messages. Drag it
to the bottom to jump straight to the latest reply and follow new output. Scrolling
back down uses the messages already in memory, including in SSH spaces.
If a read fails, click **Retry** to continue from the same place.
**Scroll to end** appears above the prompt while you read older messages. It counts
new entries and returns to the newest message when clicked.

In the prompt, ↑ and ↓ move through the lines of your draft, including wrapped
lines. Press ↑ on the first line to recall an earlier message. Keep pressing ↑
to browse older messages, even across pages. Moving the cursor or editing the text
returns the arrows to line navigation. Press ↓ on the last line of a recalled
message to move forward. Going past the newest one restores your draft and cursor position.

Press `Ctrl+F` while reading the transcript or writing a prompt to search a local
snapshot of this conversation. You can also click the magnifying glass in the footer. A highlighted search bar replaces the prompt at the bottom.
Scroll freely above and below the current match. The active
occurrence is highlighted in blue and the other matches in teal. Search includes
collapsed turns and hidden tool details. Press Enter or ↓ for the next occurrence,
even within the same message, and Shift+Enter or ↑ for the previous one. Esc restores
your reading position and draft. Reopen search to include messages that arrived
while you were searching.

Click a blue file name anywhere in Claude's reply to open it in **Files**. A range
like `issue.md:18-22` takes you to those lines. If Claude read two files named
`review.md` in the same turn, choose a folder next to the name. You can still drag
across a link to select text or use the file list below the reply. Agent Console
rechecks the file on the agent's machine before opening it. Unverified names stay
as text. It never guesses from a bot's working folder.

Press Enter to submit the entire draft, even if the cursor is in the middle of a
line or you have text selected. Shift+Enter inserts a line break at the cursor.
Delete that break to send the joined line.

While Claude works, choose how to follow up.

- **Queue** (Enter) holds a message locally until Claude finishes. Edit or remove queued
  messages above the prompt. **Steer now** on a queued message sends just that message.
- **Steer now** (Ctrl+Enter) submits a message to the existing terminal during the turn.
  Claude decides when to read it. If a queued message cannot be steered, it stays
  in the queue. Slash commands and `!` commands wait for an idle terminal.
- **Stop** (Esc) interrupts the current turn. You can press Esc immediately after Enter.
  If the message hasn't left Console yet, it goes back into the prompt. During delivery,
  Console waits for that turn to start before interrupting it. A confirmed stop before
  Claude replies puts a copy above anything you've typed since. Messages already recorded
  can remain in the transcript. While editing a queued message, Esc cancels the edit and
  restores your draft.

**Sent to terminal** means Agent Console is waiting for the message to appear in
the conversation log. When you return to a tab after sending pictures, Agent Console
checks the log from the point you sent them, even if only the reply fits on the last page.
If you see **Not confirmed**, use **Terminal** to check before
sending anything again. **Dismiss** clears the notice without resending the message.
If a queued message shows **Not sent**, edit and save it to retry or remove it to
let the queue continue. If you reopen a session with an uncertain queue, check the
terminal first. Agent Console pauses the queue rather than automatically retrying a
message that might already have arrived.

- **In Threads**, start Claude Code and press `Ctrl+Shift+K`, or use the header switch.
- **In another layout**, copy `agent-console/mods/agent-console` into
  `~/.config/herdr-app/mods/`. In the tab running Claude Code, choose **Open Agent Console**
  in the command palette. Pick an agent if prompted. The pane opens beside its terminal.
  Closing the pane leaves the terminal running.
- **Commands**. Type `/` to search commands and skills on the agent's machine. With Node.js or
  Python 3, the list includes personal and project skills, enabled plugins and the signed-in
  account's synced skills. Type `/chrome` to find the browser skills when available. Synced
  skills with a name conflict keep their full name, such as `/anthropic-skills:chrome-browser`.
  Agent Console checks files without starting Claude. Session flags or organization policies can
  change what Claude accepts. Use the terminal to check the live list.
- **Model and effort**. Click the model in the footer for the effort slider. Click the
  model name inside the card or press Tab to open the list. Browse with the arrow keys,
  confirm with Enter or a click, and close with Esc. The footer and the card update when
  Claude confirms the change. Opening the card leaves the terminal and your draft
  untouched. A confirmed change uses `/model <name>`
  or `/effort <level>`, queued if Claude is working. The card uses common aliases and models
  seen in this session. Claude Code determines which options your account can use. Type
  `/model` without an argument to use the terminal's own picker.
- **Session and settings**. Agent Console reads the existing session log and terminal screen.
  It sends your input to that terminal. Opening the console starts no additional Claude Code
  process or SDK session and sends no prompt. It estimates context usage from the
  existing session and the terminal.
- **Usage limits**. In Threads, enable **Settings > Look > Usage limits in Agent Console**.
  In a layout without this switch, click the context percentage or **Usage** in the
  footer and choose **Turn on usage limits**. A small relay runs before your existing
  Claude Code status line command. It uses Node.js, Python or Windows PowerShell to
  record the session's context and available limits in `data/agent-console/usage/`.
  The card shows the available reset times. The footer shows **5h** if available,
  otherwise **7d** when Claude supplies weekly usage only.
- **What changes on disk**. Enabling collection updates `statusLine` in Claude Code's
  user `settings.json`. Agent Console keeps a local restoration record in
  `data/agent-console/usage/relay.json` that can contain the original settings file.
  Keep it private. Turning collection off restores the previous command and respects
  changes you made to the rest of the file. The switch is off on a fresh install.

### Using Agent Console over SSH

Open the remote **space** in Herdr, select its running Claude Code tab and press `Ctrl+Shift+K`.
The footer includes the machine name, for example `home/t4`. Starting `ssh` inside a local
shell does not expose the remote session to Herdr.

- The remote Herdr Core must have Node.js or Python 3 on its PATH and access to the same
  Claude configuration directory as the agent. If you use `CLAUDE_CONFIG_DIR`, set it for
  Core as well. The remote computer needs no copy of the mod for basic use.
- The console reads the remote conversation in chunks and checks the terminal and session
  again before sending. After a connection loss, check **Not confirmed** against the terminal
  before retrying. Queues and draft state belong to the client where you entered them.
- `@` searches the remote project. Opening a verified file uses the remote Files panel or a
  read-only preview in a standalone pane. Dropping, pasting or picking an attachment uploads
  it to the remote terminal immediately with `hc put`. Removing it from the draft leaves the
  uploaded copy on the host. Image previews use temporary files on this computer.
- To see 5-hour or weekly limits, enable the usage relay on the computer running Claude
  and enable usage limits in the viewing Threads layout. A remote view reads existing
  snapshots only. Without the relay you can still see context when available.

## herdr-claude-bot

![Herdr Claude Bot](herdr-claude-bot/preview.png)

Bots for whatever layout you use: each one is a Claude Code that keeps running in its own folder.
Tell it what you want; it hands the work to sub-agents in your projects, checks it, and remembers.

- **Tasks.** What needs you comes first: a decision the bot waits for (answer it in the bot's
  conversation; it greys out once you have) or a sub-agent waiting for your approval, with what it
  asks. Each task follows what really runs and says when it last changed. Then the work in
  progress. Work the bot calls done waits under To check until you click its ✓ (Undo for a few
  seconds); ask about it with its @ instead and it goes back to the bot. Click any task: when it is one sub-agent at work or asking, that agent comes into
  view; otherwise it opens to show its result, where files, links, commits and PRs open, and its
  sub-agents. Tasks and Memory
  get a dot when something changed that you haven't seen yet. Work that
  is stuck says why, with a button to ask the bot about it. The bot keeps each task in a plain
  file in its `work/`, written through a small command the mod gives it, so a task's number,
  status, question and result are always ones the panel can read. Work finished over 30 days ago moves
  to the bot's `work/archive/`. The @
  on any task, sub-agent or memory puts it in the bot's input, to say what to do with it.
- **More than one conversation.** Each bot is a Herdr space of its own, and each chat with it a
  tab there: start one with + (or New chat in its menu) to keep unrelated things apart. Its tabs
  are listed under the bot, its work is marked with the chat's name, and its main conversation is
  listed first wherever its tab is: right-click another chat for Make main, Rename… or Close. A
  chat is called what its tab shows: the name you give it, else the title Claude gives it by what is
  done in it, else, until Claude gives one, "<bot>", "<bot> 2"…; it stays with the chat through Make
  main, Close and Resume. A closed tab stays as a dim row after
  the open ones, to resume or take off the list (with an Undo; Claude keeps the conversation); a
  closed main stays first, dimmed, to start again. Closing the space stops the bot; when it starts
  again, its chats come back in their order.
- **Any agent as a sub-agent.** Claude, Codex, Gemini, OpenCode or any other agent Herdr knows.
- **Memory.** What Claude just learned, for the bot and for each of its projects, with what is
  new or edited since you last looked and when each last changed. Click a memory to read it, or
  hand it to the bot to change, remove or move.
- **Recently removed.** A removed bot can come back, or be deleted for good (to the Recycle Bin).
- **Other machines.** Bots running on a machine Herdr is connected to show up too, with their
  tasks and memory, and New bot can make one there.

Install: copy `herdr-claude-bot/mods/herdr-claude-bot` into `~/.config/herdr-app/mods/`, or ask
your agent to "add this mod: https://github.com/Hon-Lu/herdr-threads/tree/main/herdr-claude-bot".
"Bots: work and memory" in the palette opens it. Inside the Threads layout it is already included,
with the bots in the sidebar and their Tasks and Memory in the side panel. Tested with Herdr 0.1.20
and herdr-core 0.1.23; giving each bot from 0.1.5 or before a space of its own needs those (an
older Herdr leaves them in the shared Bots space and says so).

## threads-files

![Threads Files](threads-files/preview.png)

The Files of the layout, for whatever layout you use. Nothing else of Threads is needed.

- **Tree and preview side by side.** The tab's folder with search, Git marks and live refresh;
  code with syntax colors, opened at its line with the lines around it lit; Markdown rendered;
  images with zoom; a strip of recent files.
- **Ctrl+click a path in any terminal** (even `src\db\schema.sql:10`) and it opens at that line.
  Edit and save in place, keeping line endings and BOM.
- **A dialog or a block.** With no block for it, it opens over the window as a dialog ("Files" in
  the palette, or a Ctrl+click). To keep it in a layout, give a block
  `"content": { "mod": "threads-files" }` in a copy of your layout
  (`herdr-app do layout.clone --name main --as my-layout`).

Install: copy `threads-files/mods/threads-files` into `~/.config/herdr-app/mods/`, or ask your
agent to "add this mod: https://github.com/Hon-Lu/herdr-threads/tree/main/threads-files".

## Threads New Tab & Space

![Threads New Tab & Space](threads-new/preview.png)

The layout's New tab and New space dialogs, for whatever layout you use (`threads-new`).

- **Terminal first, then any agent Herdr knows.** Shift+click several agents to start one tab
  each. No message box: you type into the agent itself, with its own commands and `@` files.
- **New tab or New space.** New tab picks a space (grouped by machine when you use several).
  New space always makes a new one, on the machine you choose, in any folder, also one another
  space already works in.
- **Extras.** Extra arguments, Claude's Code Mode, a new Git worktree (through Herdr's own worktree
  dialog). The last choices are remembered.
- **Claude stays fullscreen**, the same fix as the layout (see [Good to know](#good-to-know)).

Install: copy `threads-new/mods/threads-new` into `~/.config/herdr-app/mods/` and add the line of
`threads-new/keys.json` to your `keys.json` (`Ctrl+Shift+T` opens it), or ask your agent to "add
this mod: https://github.com/Hon-Lu/herdr-threads/tree/main/threads-new". Inside the Threads
layout these two mods are already included.

## Keys (while this layout shows)

| Key | Does |
| --- | --- |
| `Ctrl+Shift+T` | New tab / New sub-agent dialog |
| `Ctrl+Shift+G` | Go to a tab, agent or file |
| `Ctrl+Shift+M` | Mentions (files, agents, links the agents printed) |
| `Ctrl+click` a path | Open it in the Files tab at its line |
| `F11` | Expand the Files tab over the terminals, or back |
| `Ctrl+Shift+Up` / `Down` | Previous / next tab in the list |
| `Ctrl+Shift+D` | Tab details card |
| `Ctrl+Shift+J` | Side panel |
| `Ctrl+Shift+K` | Switch a Claude Code tab between its terminal and Agent Console |
| `Ctrl+Shift+[` / `]` | Side panel tabs |
| `Ctrl+Enter` in the dialog | Start (`Shift` too: stay where you are) |

## Good to know

- **Claude Code's fullscreen.** Claude Code writes a boot record when it starts fullscreen and
  clears it once it has run for 10 seconds or exits. Herdr ends a closed tab's program by killing
  it, so a Claude closed within its first 10 seconds leaves the record behind: the next Claude
  starts in the classic screen ("didn't finish starting last time"), and a second time turns
  fullscreen off for that Claude version. The same bug was found and fixed in Orca
  ([stablyai/orca#22039](https://github.com/stablyai/orca/issues/22039)). When your Claude
  settings say `"tui": "fullscreen"`, Claude started from this layout (bots too) gets
  `CLAUDE_CODE_NO_FLICKER=1`, which keeps it fullscreen without the record. If fullscreen was
  already turned off, run `/tui fullscreen` in Claude once.
- The theme is `threads` in dark mode and Herdr's `paper` in light mode.
- Git is optional. Without it, Files still browses and searches, just without Git marks.
- `threads/shared/` holds the model the mods share. Herdr mods can't import across folders, so
  `install.ps1 -Sync` copies it into each mod; edit it there, not in the mods. It also copies
  `agent-console`, `herdr-claude-bot`, `threads-files` and `threads-new` into
  their own folders at the top of the repository.
- The update check asks GitHub's API for the latest release, with `curl`, at most every 6 hours:
  one anonymous request, nothing about you or your machine is sent.
- `threads/RECIPE.md` describes exactly how the layout looks and behaves: an agent can rebuild it from it.

## Credits

The design follows [T3 Code](https://github.com/pingdotgg/t3code) by ping.gg (MIT): its thread
list, side panel and overall look are what this layout brings to Herdr. Herdr Threads is not
affiliated with T3 Code or ping.gg.

## License

[Apache License 2.0](LICENSE). Two mods (`threads-pane`, `threads-changes`) started from mods
shipped with Herdr App, under the same license. Icons are [Lucide](https://lucide.dev) (ISC).
