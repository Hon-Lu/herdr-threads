# Threads preview studio

Make local preview candidates for Herdr Threads, Timeline - Terminal Chat and Agent Chat.
Run these commands from the checkout root on Windows. The studio requires Node 20+ and
an installed Chrome or Edge. A fresh capture also needs Python 3.10+, Herdr App and Core
(`python`, `herdr-app`, `hc` and `node` on PATH).

```powershell
Push-Location preview/studio
npm ci --ignore-scripts
npm run preview
Pop-Location
```

Open `$env:TEMP\herdr-preview-drafts\draft-image\fix-overview.png`. There is one
1600 × 1000 poster per product, in order from left to right. The individual files are
`threads-fix.png`, `timeline-fix.png` and `agent-fix.png`. The `fix` folder holds the
source screenshots. `fix-cards.json` records their hashes and the poster geometry.
No preview is published.

The current set uses frame A and the shipping fix (story 01). `checkout.cjs` renders two
order summaries for the same cart, before and after the fix. The private view restores an
unsent question with both receipts. Each mod draws its own thumbnails and inline `Image 1`
and `Image 2` tokens. The reply shows the result and tests first, with the code block last.
The standalone captures leave room for the opening question.

`npm run preview` in this folder is equivalent to `node preview/studio/build.cjs --draft image`
from the checkout root. Use `npm run render` here to refresh just the posters from existing
shots. Capture again after a version change so the sidebar shows the new version.

## Iterate

- Edit `products.json` or `poster.html`, then run
  `node preview/studio/build.cjs --draft image --reuse` to recompose all three posters.
  After changing `agent.cjs`, `checkout.cjs`, `stories.cjs` or `capture.py`, omit `--reuse` for fresh shots.
- For earlier experiments, `--draft text` uses the question about discounts and `--story fix`
  leaves the composer empty. `--story all` generates the shipping fix, chart comparison and
  performance review scenes, with `story-overview.png` and `story-cards.json` in the output root.
- Change the conversation in `stories.cjs` or the two illustrated attachments in `charts.cjs`.
  To reshoot one row, replace `all` with `fix`, `compare` or `review`. Then run
  `--story all --reuse` to refresh the combined overview and manifest. Single-row runs
  have their own overview and manifest names.
- `agent.cjs` writes the transcript. `capture.py` sets spaces, sub-agents, frame sizes
  and disclosure states. Keep frame sizes and checks in `poster.html` in sync.
- Without `--story` or `--draft` the original A/B/C frame comparison remains available. It uses
  six separate wide and narrow shots, `overview.png` and `cards.json`.
- Pass `--out "$env:TEMP\my-review"` to keep separate runs, and use that same directory with
  `--reuse`. Files in the draft directory are replaced on each run. Pass `--browser PATH`
  for a different Chromium executable or `--repo PATH` to capture another checkout.
- After visual approval, copy only the chosen **individual** files into
  `threads/preview.png`, `timeline-terminal-chat/preview.png` and `terminal-chat/preview.png`.

## What is real

The window, conversation views and panels are rendered by the checkout in Herdr. A small
Node process emits terminal status signals and writes a synthetic Claude transcript for a
fictional store. The text and tools are fixtures. No test shown in the conversation is executed.
No Claude or Codex account, prompt, trust dialog or physical input is required.

The capture helper uses a fresh private App home and Core session per view. Only their
copies of the mods are changed to let hidden views paint, hold disclosure states, suppress
notifications, skip Agent Chat's CLI command discovery and disable usage relay installation.
`agent.cjs` writes a local sample usage snapshot and a simulated terminal footer. The capture
waits for the mod to read Opus 5.5, high effort, Auto and 32% of the five-hour limit.
To change these values, update the fixture and the assertion in `capture.py` together.
On exit the helper closes its own spaces, window and Core and removes that temporary home.
It never installs the layout.
Small differences in timers, spinner phase and font rendering are possible on a fresh shoot.

If an expected source line moves, update the targeted fixture in `configure`. A check also
stops on app errors, a wrong tab, missing tool marks or file links, missing side panels,
a wrong aspect ratio, title overflow or a clipped full-window design. Story checks also
look for visible prompt text, both thumbnails, source code, the table or the skill accent
as appropriate. They are visual smoke checks for the supplied theme. Inspect the PNGs at
thumbnail and full size as well, particularly after Herdr or font changes.
