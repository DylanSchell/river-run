# Visual verification — v2 (QA stage, recapture on visual-overhaul)

Captured on branch `visual-overhaul` @ 4c4a62d (World water fixes: lighter
flat water, foam waterline edge, denser props; red+green score-dot pair).
Headless Chrome 159.0.8154.113 at 1280×800, served by
`python3 -m http.server 8090` from the worktree root.

## Capture configuration

```
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new \
  --enable-unsafe-swiftshader \
  --hide-scrollbars \
  --window-size=1280,800 \
  --virtual-time-budget=15000 \
  --run-all-compositor-stages-before-draw \
  --screenshot=<out.png> \
  --user-data-dir=$(mktemp -d) \
  http://127.0.0.1:8090/<page>
```

`--enable-unsafe-swiftshader` rasterizes the full Three.js scene. The
`CVDisplayLinkCreateWithCGDisplay failed` messages in stderr are harmless.

Two operational caveats (both hit during this stage):

1. **Server lifetime.** A `python3 -m http.server` started in a detached
   subshell dies when the parent shell exits, and Chrome then fails with
   `net::ERR_CONNECTION_REFUSED`. Run the server and the Chrome invocation
   in the same shell.
2. **Harness page depth.** The pose pages live at `test/qa-harness/*.html`,
   so index.html's relative `./src/app.js` must be rebased to
   `../../src/app.js`. `test/qa-harness/build.py` does this. Before the fix,
   the app module 404'd silently, the `window.riverRun` seam never appeared,
   and every posed capture came out as flat sky with score 0.

## Why posed captures were blank (root causes, in order)

1. **Broken module URLs (the main bug).** The harness pages were two
   directory levels below the repo root but kept index.html's `./src/...`
   URLs, so `src/app.js` (and its `../vendor/three/...` import) 404'd. The
   injected pose script polled for `window.riverRun` forever; the title
   stayed "River Run". Fixed by rebasing in `build.py`.
2. **`dispose()` missing from the frozen seam.** `window.riverRun` was
   `Object.freeze`d without `dispose`, so `riverRun.dispose()` threw inside
   the pose script (fixed upstream in 4c4a62d).
3. **Stale compositor frame.** Even with the seam working, the live WebGL
   surface is not re-presented to the screenshot under
   `--run-all-compositor-stages-before-draw`: the pose ran (verified via
   `gl.readPixels` — boat-orange pixels at frame centre, 471 KB
   `toDataURL`) but the capture showed the pre-pose blank frame. The harness
   now hands the posed canvas to the compositor as an `<img>` (inserted as
   the first body child so the fixed HUD/panel stack above it) after one
   forced synchronous `renderer.render()`.

The pose scripts report completion in `document.title`
(`QA:RUNNING:dist=…` / `QA:GAMEOVER:score=…`), which is the quick way to
tell "pose never ran" from "pose ran but capture is stale".

## Harness

`test/qa-harness/build.py` regenerates `running.html` and `gameover.html`
from index.html (rebasing module URLs) with an injected script that waits
for the `window.riverRun` seam, drives `step(dt)` with injected
ArrowLeft/ArrowRight key events, sets the HUD via `window.RiverHUD`, calls
`dispose()`, forces one render, and swaps in the canvas `<img>`.
`start.png` uses the unmodified `index.html` at load.

## Screenshots

- `start.png` — initial load (auto-start run, score 0, full hearts).
- `running.png` — ~8 s into the run: score 24, full hearts, boat with face
  + wake mid-channel, lighter flat water with foam waterline, denser bank
  props, red+green score dots.
- `game-over.png` — game-over panel with the high-score table
  (ACE/MIA/REX/LIO), dimmed hearts, score 27, green buoys flanking the card.

## Per-aspect assessment vs sample-rapids.png (honest, post-fix)

- **Boat — match.** Orange rounded hull, cartoon face, yellow cabin,
  bow-foam splash, twin wake trails.
- **HUD — match.** White pills; score dot is now the red+green pair (sample
  match); three red hearts; centered white game-over card with the
  high-score table.
- **Obstacles — match (paint).** Red/green buoys with white caps; absent
  from early-run captures by design (fair-start zone).
- **Water — closer.** Lighter, flat blue with a foam waterline edge. Still
  a touch more saturated than the sample's pale blue, and the first ~250 m
  are straight (bend amplitude ramps in after the fair start).
- **Banks — closer.** Denser sphere-tree/house scatter; a light-blue shelf
  band between snow and channel remains faintly visible.
- **Lighting — match.** High-key, bright; the flat water reads much closer
  to the sample than the first v2 pass.

## Remaining gaps (small)

1. Channel hue slightly deeper than the sample's pale blue.
2. Faint light-blue shelf band between snow field and water.
3. First ~250 m straight (course-owner territory; bends ramp in later).

## Regression + fairness results (this head)

- `osascript -l JavaScript test/check-syntax.js` — 13/13 files parsed.
- `osascript -l JavaScript test/run.js` — 6/6 logic tests passed.
- `osascript -l JavaScript test/scores.run.js` — 21/21 scores tests passed.
- `osascript -l JavaScript test/integration.run.js` — 14/14 integration
  tests passed.
- `osascript -l JavaScript test/course-fairness.run.js` — 25 seeds × 2500 m,
  0 violations (re-run after the course.js changes; see `fairness.log`).
- HTTP: `200 /` and `200 /src/app.js` (see `http-validation.log`).