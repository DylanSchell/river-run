# Visual verification — v2 (QA stage)

Captured 2026-08-07 from branch `visual-qa` @ ab61f7a (integrated overhaul head:
snow banks, light-blue water, buoy obstacles, character boat face, high-key
lighting, white pill HUD). Headless Chrome 159.0.8154.113 at 1280×800, served
by `python3 -m http.server 8090` from the worktree root.

## Capture configuration (the previous blocker is resolved)

The earlier `visual-verification.md` (integration stage) reported that the
WebGL renderer initialized but never rasterized geometry (`CVDisplayLink`
errors). The working configuration found this stage:

```
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new \
  --enable-unsafe-swiftshader \
  --hide-scrollbars \
  --window-size=1280,800 \
  --virtual-time-budget=9000 \
  --run-all-compositor-stages-before-draw \
  --screenshot=<out.png> \
  --user-data-dir=$(mktemp -d) \
  http://127.0.0.1:8090/<page>
```

`--enable-unsafe-swiftshader` alone is the key flag: it rasterizes the full
Three.js scene (banks, water, ship, buoys) without the geometry failure seen
previously. The `CVDisplayLinkCreateWithCGDisplay failed` messages still appear
in stderr but are harmless. `--use-angle=swiftshader` and
`--virtual-time-budget` were also tried; `--run-all-compositor-stages-before-draw`
made the frozen-pose captures deterministic.

**Server caveat:** `python3 -m http.server` started in a detached subshell dies
when the parent shell exits, and Chrome then fails with
`net::ERR_CONNECTION_REFUSED`. Run the server and the Chrome invocation in the
same shell (or keep the server alive externally).

## Harness

The game auto-starts (`beginRun` on load) and the live rAF loop keeps advancing
under the virtual-time budget, so posed screenshots need a deterministic
harness. `test/qa-harness/` holds two copies of `index.html` with a small
injected script that:

- waits for the `window.riverRun` inspection seam exposed by `src/app.js`,
- drives `riverRun.step(dt)` with injected ArrowLeft/ArrowRight key events
  (steering + downstream motion),
- sets the HUD via the public `window.RiverHUD` hooks,
- calls `riverRun.dispose()` to freeze the scene so the virtual-time budget
  cannot advance the simulation past the posed frame.

`qa-harness/running.html` poses ~8 s into a run with gentle steering.
`qa-harness/gameover.html` drives to just before the first obstacle group,
ends the run via `game.gameOver()` (the same transition the collision path
uses), and renders the high-score table + initials form exactly like the
game-over panel does. `start.png` uses the unmodified `index.html` at load.

## Screenshots

- `start.png` — initial load (unmodified index.html, auto-start run).
- `running.png` — ~8 s into the run, score pill 24, hearts full, boat with
  face + wake mid-channel, banks with sphere-trees and houses.
- `game-over.png` — game-over panel visible with the high-score table
  (ACE/MIA/REX/LIO), hearts dimmed, score 27, green buoys flanking the card.

## Per-aspect assessment vs sample-rapids.png (honest)

- **Boat — match.** Orange rounded hull, cartoon face (eyes, mouth, blush),
  yellow cabin, bow-foam splash, twin wake trails. Reads clearly top-down,
  same character intent as the sample.
- **HUD — match.** Two white pills: score (green dot + number) top-left,
  three red hearts top-right; game-over card is a centered white panel with
  the high-score table and initials form. Minor: the sample's score dot is
  red+green, ours is a single green dot.
- **Obstacles — match (paint).** Red/green buoys with white caps render
  (visible flanking the game-over card). They are absent from the early-run
  captures because the fair-start zone is intentionally obstacle-free.
- **Banks — partial.** Snow-white with contour rings, sphere-tree clusters,
  and white houses are present, but a saturated blue vertical band separates
  the snow shelf from the channel, so banks read as stripes rather than the
  sample's open white field. Prop density is also sparser than the sample.
- **Water — partial.** The channel is a saturated royal blue rather than the
  sample's light blue, and it runs straight and wide in the early course
  (bend amplitude ramps in only after the fair-start zone), so the
  "winding channel" character is missing from first-screen captures.
- **Lighting — partial.** High-key lighting landed on banks and props, but
  the water shader's internal glow/spot detail reads darker and busier than
  the sample's flat light-blue.

## Remaining gaps (for the next stage)

1. Channel hue: desaturate/lighten the water base toward the sample's
   light-blue; reduce the shader's internal glow contrast.
2. Blue band between snow shelf and channel: blend or remove so banks read
   as one open white field.
3. Early-channel character: the first ~250 m are straight and wide; either
   narrow the channel slightly or bring bends in sooner (gameplay-adjacent —
   coordinate with course owner).
4. Bank prop density: increase sphere-tree/house scatter to match the
   sample's density.
5. Score-pill dot: sample uses a red+green pair; ours is a single green dot.

## Regression + fairness results

- `osascript -l JavaScript test/check-syntax.js` — 13/13 files parsed (includes the new course-fairness test).
- `osascript -l JavaScript test/run.js` — 6/6 logic tests passed.
- `osascript -l JavaScript test/scores.run.js` — 21/21 scores tests passed.
- `osascript -l JavaScript test/integration.run.js` — 14/14 integration
  tests passed.
- `osascript -l JavaScript test/course-fairness.run.js` — 25 seeds × 2500 m,
  0 violations (see `fairness.log`).
- HTTP: `200 /` and `200 /src/app.js` (see `http-validation.log`).