# Timeline - Terminal Chat

A terminal-style conversation for a running Claude Code agent. Each numbered turn keeps the
prompt, tool activity and replies together. Use the left rail to fold a turn, `Ctrl+F` to search
the conversation and the gear beside the composer to adjust typography. While Claude works,
Enter queues a message and Ctrl+Enter steers the current turn.

## Open it

Copy `mods/timeline-terminal-chat` into your Herdr App mods folder. In a Claude Code tab,
choose **Open Timeline - Terminal Chat** from the command palette. Select the agent if there
is more than one. Closing the pane leaves the original terminal running.

Threads includes this package as its default conversation view. Use `Ctrl+Shift+K` or the
header switch to return to the terminal. Change **Settings > Look > Conversation view** to
use Agent Chat for local sessions. Each mod keeps its own drafts, queue and reading preferences.

## Remote spaces

In a Herdr SSH space, Timeline reads the session on the agent host. It needs Node.js or Python 3
there. A disconnected machine does not fall back to a local terminal with a matching address.
Use the host's paths for file references. Adding a local attachment explicitly uploads it.
Opening a conversation sends no prompt.

## Usage limits

Use **Usage limits in Timeline** in Threads or the usage card in a standalone pane.
This optional feature uses one local Claude Code status line relay, even with Agent Chat
installed. Turn off usage in both views before removing either package. Remote views only
read existing session reports from the host.

See [the layout guide](../threads/RECIPE.md#timeline---terminal-chat) for the interaction and storage details.
