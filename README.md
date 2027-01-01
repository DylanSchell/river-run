# River Run

An offline top-down 3D river-running arcade game.

## Stage 0b scaffold

This scaffold provides a locally served Three.js scene with a placeholder ship,
flat water, a stable game-state machine, and replaceable Stage 1 module
boundaries. It does not yet implement water shaders, procedural course
generation, audio synthesis, or score persistence.

Three.js **0.180.0** is vendored under `vendor/three/`. The application uses
only relative ES module imports; it does not use a CDN or make a runtime
network request.

## Run locally

From the repository root, start Python's static file server:

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080/>. Do not open `index.html` with a `file://`
URL because the project uses browser ES modules.

## Project layout

- `index.html` — canvas and HUD for the locally served scene
- `src/app.js` — browser composition and render loop
- `src/main.js` — testable game-state machine and lifecycle hooks
- `src/scene.js` — renderer, camera, lights, and resize handling
- `src/water.js` — flat-water placeholder
- `src/ship.js` — primitive-geometry placeholder ship
- `src/course.js` — straight placeholder course boundary
- `src/audio.js` — silent audio interface boundary
- `src/scores.js` — in-memory score-table boundary
- `vendor/three/` — vendored Three.js distribution and license
- `assets/voice/` — manifest stub; the Voice worker owns final voice assets
- `test/` — headless JavaScriptCore logic harness

## Validation

Run the headless logic harness with macOS JavaScriptCore (no Node.js required):

```sh
osascript -l JavaScript test/run.js
```

The harness covers state transitions and the `onStart`, `onGameOver`,
`onLevel`, and `onScoreTable` hooks.

Because `osascript` loads program files as classic scripts, use the repository's
JSC compiler harness for authored ES modules:

```sh
osascript -l JavaScript test/check-syntax.js
```

The harness asks JavaScriptCore to parse each module after stripping only
`import`/`export` declarations. It checks syntax; the browser load and logic
harness check module linkage and behavior. Headless Chrome can capture the
WebGL scene when GPU/display services are available; software-rendering results
may vary by host configuration.

## Stage 1 boundaries

Replace the contents behind these documented seams without changing the state
machine's public lifecycle:

- water material/geometry in `src/water.js`
- vessel model and animation in `src/ship.js`
- procedural course generation in `src/course.js`
- generated sound playback in `src/audio.js`
- persistent score storage in `src/scores.js`
