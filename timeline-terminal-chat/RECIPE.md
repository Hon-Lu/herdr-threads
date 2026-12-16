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

## Reading and composing

Expand a tool for its command and the first 80 lines of output. Use **Show more** to read
the rest of the retained lines. Select part of the output to copy or quote it. With nothing
selected, Copy takes the retained text and Quote inserts a short excerpt into the draft.

Paste a picture on Windows or macOS, or drop an image into the editor. Hover over its
numbered thumbnail for the filename and a preview. Click to enlarge or use × to remove it.
When Claude asks several questions, use Alt+number to pick options and Alt+Left or
Alt+Right to revisit a question (Option on macOS). Each question keeps its own notes.

## Remote spaces

In a Herdr SSH space, Timeline reads the session on the agent host. It needs Node.js or Python 3
there. A disconnected machine does not fall back to a local terminal with a matching address.
Use the host's paths for file references. Adding a local attachment explicitly uploads it.
Pasted local picture paths stay as text until you choose **Attach**. Opening a conversation
sends no prompt.

## Usage limits

Click the context percentage to see the estimated tokens left before auto-compact.
The estimate uses the session host's settings and is independent of the usage limits.

Use **Usage limits in Timeline** in Threads or the usage card in a standalone pane.
This optional feature uses one local Claude Code status line relay, even with Agent Chat
installed. Turn off usage in both views before removing either package. Remote views only
read existing session reports from the host.

See [the layout guide](../threads/RECIPE.md#timeline---terminal-chat) for the interaction and storage details.
