/**
 * River Run browser composition root.
 *
 * It connects the validated specialist modules into a playable run:
 *
 *  - The ship advances downstream: the course group scrolls toward the ship
 *    at the run speed, the ship steers laterally, and the top-down camera
 *    eases after the ship.
 *  - Collisions with obstacle groups end the run (the channel edges act as
 *    soft walls that clamp the hull inside the river) and emit the
 *    `collision` audio event before the game-over transition.
 *  - Score, level, and kilometer voice events are derived from the distance
 *    run; levels 1-9 match the committed level voice range.
 *  - The finished score is persisted exactly once per run: either through the
 *    arcade initials form or, when the run restarts without saving initials,
 *    under a default RUNNER name. No duplicate entries are possible.
 *  - Game over keeps the initials entry. Submitting it records the score and
 *    returns to the start splash; the Start press (or Enter/Space at the
 *    splash) begins the next run with a clean run state.
 *
 * `start` accepts injected dependencies so the same composition seam can be
 * exercised headlessly without WebGL, WebAudio, or DOM implementations.
 */

import * as THREE from '../vendor/three/three.module.min.js';
import { GameState, createGame } from './main.js';
import { createScene } from './scene.js';
import { createWater } from './water.js';
import { createShip } from './ship.js';
import { createCourse } from './course.js';
import { createAudio } from './audio.js';
import { createScoreStore, gameOverSummary } from './scores.js';

const METERS_PER_SCORE_UNIT = 10;
/** Levels advance every 250 m so levels 2-9 are all reachable in a run. */
const LEVEL_DISTANCE_METERS = 250;
/** The committed level voice set covers levels 1-9. */
const MAX_LEVEL = 9;
const BASE_SPEED_METERS_PER_SECOND = 8;

// Round 4: downstream speed ramp (plan step C). The base current runs 20%
// faster (8 -> 9.6 m/s) and each level adds +10% of the CURRENT speed, eased
// in over the first 1.6 s of each level (reference ramp shape:
// `L.speed += (target - L.speed) * br(1.6, i)` taking 7 -> ~10.4 m/s).
// The ramp is now LIVE AND UNCAPPED: the old 9.8 m/s safety cap is gone (the
// level-1 target 10.56 m/s already sat above it, so the ramp was dead flat
// from 250 m). Lateral steering scales with forward speed so high speeds
// stay threadable; collision footprints and scoring are untouched.
const SPEED_BASE_METERS_PER_SECOND = BASE_SPEED_METERS_PER_SECOND * 1.2; // 9.6
const SPEED_LEVEL_GAIN = 0.1; // +10% of current speed per level
const SPEED_LEVEL_STEP_METERS = 250;
/** Seconds of the exponential ease time constant (reference: br(1.6, i)). */
const SPEED_EASE_SECONDS = 1.6;

// Round 4: up-key throttle on top of the live ramp. Reference rapids.html
// runs forward 7 base, +3.4 up, -3 down; the wide 1.0 / 0.5 contrast keeps
// holding Up the fast (and riskier) line and coasting the controlled one.
const SPEED_THROTTLE_UP = 1;
const SPEED_THROTTLE_COAST = 0.5;
// Round 4: lateral steering authority is a fraction of forward speed
// (reference lateral velocity ~= 0.87 x speed), replacing the fixed 7 m/s.
// Because both forward and lateral speed scale with the throttle and the
// ramp, the ship's steering-per-metre ratio stays constant while the world
// moves past faster.
const LATERAL_SPEED_RATIO = 0.9;

// Vessel footprint used for collision checks (ship.js hull is ~5.8 m long,
// ~2.6 m wide).
const SHIP_HALF_LENGTH = 2.9;
const SHIP_HALF_WIDTH = 1.3;
/** The ship holds a fixed world-z position; the course scrolls past it. */
const SHIP_WORLD_Z = -6;
/** Course distance of the ship's cross-section: d = travel - SHIP_WORLD_Z. */
const SHIP_COURSE_OFFSET = -SHIP_WORLD_Z;

// The plan's own bend shape (identical parameters to generateCoursePlan's
// centreline for the default channel half-width), so the visual meander in
// start() can be a PURE function of distance shared by water and banks
// without waiting on the generated plan. Visual only.
function defaultCentrelineAt(distance) {
  const fairStart = 250;
  if (distance <= fairStart) return 0;
  const d = distance - fairStart;
  const fadeRaw = Math.min(1, d / 150);
  const fade = fadeRaw * fadeRaw * (3 - 2 * fadeRaw);
  const progress = Math.min(1, d / 2000);
  const amplitude = 2.0 + (6.0 - 2.0) * progress;
  const wavelength = 220 + (140 - 220) * progress;
  const bendPhase = 0.9;
  const wave = Math.sin((d / wavelength) * Math.PI * 2 + bendPhase);
  const swell = Math.sin((d / (wavelength * 2.7)) * Math.PI * 2 + bendPhase * 1.7);
  const offset = fade * (wave * 0.75 + swell * 0.25) * amplitude;
  return Math.max(-6.6, Math.min(6.6, offset));
}

/**
 * Browser composition root. It connects the validated specialist modules but
 * deliberately contains no gameplay, shader, asset-loading, or persistence
 * logic beyond the composition of those modules.
 */
export function start(options = {}) {
  const runtime = options && typeof options === 'object' ? options : {};
  const sceneTHREE = runtime.THREE || THREE;
  const documentNode = runtime.document || document;
  const windowNode = runtime.window || window;
  const createGameImpl = runtime.createGame || createGame;
  const createSceneImpl = runtime.createScene || createScene;
  const createWaterImpl = runtime.createWater || createWater;
  const createShipImpl = runtime.createShip || createShip;
  const createCourseImpl = runtime.createCourse || createCourse;
  const createAudioImpl = runtime.createAudio || createAudio;
  const createScoreStoreImpl = runtime.createScoreStore || createScoreStore;

  const canvas = documentNode.querySelector('#scene');
  const status = documentNode.querySelector('#status');
  const scorePanel = documentNode.querySelector('#score-panel');
  const scoreList = documentNode.querySelector('#score-list');
  // HUD presentation hooks exposed by index.html (UI-artist owned). Optional:
  // injected test runtimes have no DOM HUD, so every call is guarded.
  const hud = (windowNode && windowNode.RiverHUD) || null;
  const gameOverPanel = documentNode.querySelector('#game-over-panel');
  const finalScore = documentNode.querySelector('#final-score');
  const initialsForm = documentNode.querySelector('#initials-form');
  const initialsInput = documentNode.querySelector('#initials-input');
  const muteButton = documentNode.querySelector('#mute-button');
  // Start screen (R3 #6): the run begins only on an explicit press. When the
  // overlay is absent (injected headless runtimes) the legacy auto-start
  // fallback at the bottom of start() keeps those seams working unchanged.
  const startOverlay = documentNode.querySelector('#start-overlay');
  const startButton = documentNode.querySelector('#start-button');
  // Optional HUD root: receives data-speed / data-boost for the speed cue.
  const hudNode = documentNode.querySelector('#hud');

  const scoreStore = createScoreStoreImpl();
  const view = createSceneImpl(sceneTHREE, { canvas });
  // The painted world swings wider than the plan's bend sway so the visible
  // channel shows obvious S-curves like the sample. The visual meander line
  // (visualCentreAt) and the visual channel width are PURE functions of
  // distance — the same parameters water.js and course.js fall back to when
  // run standalone — and are shared by the water ribbon and the snow banks,
  // so water always meets snow at the painted waterline. Visual only: the
  // course plan, collision, and the ship's clamp are untouched, and the
  // visual channel (plan half-width + 4 m) fully contains the collision band.
  const visualCentreAt = (distance) => {
    const bendPhase = 0.9;
    // The plan's own bend, gained 1.6x, PLUS a clamped meander swell. The
    // clamp keeps |visualCentre - planCentre| <= 3.96 + 9 = 12.96 m so the
    // painted ribbon (plan half-width + 14 m) FULLY CONTAINS the collision
    // band at every distance: worst-case buoy/hull offset 12 + 12.96 =
    // 24.96 <= 26 m.
    const base = defaultCentrelineAt(Math.max(0, distance)) * 1.6;
    const swell = Math.sin((distance / 175) * Math.PI * 2 + bendPhase * 1.31);
    const slowSwell = Math.sin((distance / (175 * 2.6)) * Math.PI * 2 + bendPhase * 0.7);
    const meander = Math.max(-9, Math.min(9, swell * 11 + slowSwell * 4.2));
    return base + meander;
  };
  // Iteration 10: the painted ribbon NARROWS to the sample's slim-proportion
  // river. The sample's channel reads ~20% of frame width with the boat at
  // ~quarter channel width; iteration 9's ±26 m ribbon read as a broad
  // parallel-sided band (boat ~12% of channel). The ribbon half-width is a
  // PURE VISUAL parameter (water.js + course.js banks follow it): at ±16 m
  // the painted channel still FULLY CONTAINS the collision band at every
  // distance — worst-case buoy/hull offset is 12 + 12.96 (meander clamp) =
  // 24.96 m from the plan centre, and the painted ribbon sits within 12.96 m
  // of the plan centre with half-width 16, covering 28.96 m. Course plan,
  // collision, and the ship's clamp are untouched.
  const visualChannelHalfWidthMeters = 16;
  const course = createCourseImpl(sceneTHREE, {
    visualCentrelineAt: visualCentreAt,
    visualChannelHalfWidthMeters
  });
  const water = createWaterImpl(sceneTHREE, {
    centrelineAt: (distance) => course.getPlan().centrelineAt(distance),
    planHalfWidthMeters: course.getPlan().channelHalfWidthMeters,
    visualCentreAt,
    visualChannelHalfWidthMeters
  });
  const ship = createShipImpl(sceneTHREE);
  const audio = createAudioImpl({ volume: 0.6 });
  const audioEvents = [];
  const keyState = Object.create(null);
  const plan = course.getPlan();

  view.scene.add(water.mesh, course.group, ship.group);

  // The top-down camera keeps its fixed orientation and eases after the ship
  // (scene.js owns the easing; the seam is optional on injected views).
  if (typeof view.setFollowTarget === 'function') {
    view.setFollowTarget(ship.group);
  }

  ship.group.position.z = SHIP_WORLD_Z;

  function emitAudio(event, payload = {}) {
    const call = { event, payload };
    audioEvents.push(call);
    audio.onGameEvent(event, payload);
    return call;
  }

  function setText(node, value) {
    if (node) node.textContent = value;
  }

  // --- HUD wiring (presentation only; no game-state changes) --------------
  // River Run ends a run on the first collision, so the hearts pill shows
  // the run's three lives, dims one on the collision frame, then clears on
  // the game-over transition.
  const HEARTS_AT_RUN_START = 3;

  function setHudScore(score) {
    if (hud && typeof hud.setScore === 'function') hud.setScore(score);
  }

  function setHudHearts(remaining) {
    if (hud && typeof hud.setHearts === 'function') hud.setHearts(remaining);
  }

  function renderScoreTable(entries) {
    if (!scoreList) return;
    while (scoreList.firstChild) scoreList.removeChild(scoreList.firstChild);
    const visible = entries && entries.length ? entries : [{ name: '---', score: 0 }];
    visible.forEach((entry, index) => {
      const row = documentNode.createElement('li');
      const rank = documentNode.createElement('span');
      const name = documentNode.createElement('strong');
      const score = documentNode.createElement('span');
      rank.className = 'score-rank';
      name.className = 'score-name';
      score.className = 'score-value';
      rank.textContent = `${index + 1}.`;
      name.textContent = entry.name || '---';
      score.textContent = String(entry.score || 0);
      row.append(rank, name, score);
      scoreList.appendChild(row);
    });
  }

  function setGameOverPanel(open, score = 0) {
    if (!gameOverPanel) return;
    gameOverPanel.classList.toggle('is-open', Boolean(open));
    if (gameOverPanel) gameOverPanel.hidden = !open;
    if (open) {
      setText(finalScore, `Score: ${score}`);
      if (initialsInput) {
        initialsInput.value = '';
        if (typeof initialsInput.focus === 'function') initialsInput.focus();
      }
    }
  }

  let pendingFinalScore = null;
  let courseCompleted = false;

  const game = createGameImpl({
    onStart({ level, scoreTable: entries }) {
      setText(status, `Level ${level} — run the river`);
      setGameOverPanel(false);
      renderScoreTable(entries || scoreStore.list());
      setHudScore(0);
      setHudHearts(HEARTS_AT_RUN_START);
      emitAudio('start', { level, state: GameState.Running });
      emitAudio('engine-start', { state: GameState.Running });
      emitAudio('water-start', { state: GameState.Running });
    },
    onGameOver({ score, level }) {
      // The score is NOT persisted here: it waits for the initials form (or a
      // default name when the run restarts without saving initials). Exactly
      // one entry per run is recorded, in recordFinalScore().
      pendingFinalScore = { score, saved: false };
      const tableBefore = scoreStore.list();

      setText(
        status,
        courseCompleted
          ? `Course complete — score ${score}`
          : `Game over — score ${score}`
      );
      renderScoreTable(tableBefore);
      setHudHearts(0);
      emitAudio('game-over', { score, level, state: GameState.GameOver });
      // The high-score fanfare is emitted before the transition by
      // emitEndOfRunAudio(), because 'new-high-score' is a gameplay-time
      // event in the audio module's state guard.
      setGameOverPanel(true, score);
    },
    onLevel({ level }) {
      setText(status, `Level ${level} — run the river`);
      emitAudio('level', { level, state: game.getState() });
    },
    onScoreTable(entries, payload) {
      renderScoreTable(entries);
      if (scorePanel) {
        scorePanel.setAttribute('data-score', String((payload && payload.score) || 0));
      }
      setHudScore((payload && payload.score) || 0);
    }
  });

  /**
   * End-of-run audio, emitted while the run is still live so the audio
   * module's state guards accept it. `collision` fires first, then the
   * high-score fanfare when the run made the top of the table.
   */
  function emitEndOfRunAudio(collision, score) {
    if (collision) {
      // Presentation only: dim one heart on the collision frame, matching
      // the collision audio event that fires here.
      setHudHearts(HEARTS_AT_RUN_START - 1);
      emitAudio('collision', { state: GameState.Running, cause: collision });
    }
    const summary = gameOverSummary(scoreStore.list(), score);
    if (summary.isNewHighScore) {
      emitAudio('new-high-score', { state: GameState.Running, score });
    }
  }

  function beginRun() {
    game.start({ level: 1, scoreTable: scoreStore.list() });
    setText(status, `Level ${game.getLevel()} — run the river`);
    setHudScore(0);
    setHudHearts(HEARTS_AT_RUN_START);
  }

  function setStartOverlay(open) {
    if (startOverlay) startOverlay.hidden = !open;
  }

  /** Show the start splash and hand focus to its Start button. */
  function showStartSplash() {
    setStartOverlay(true);
    if (startButton && typeof startButton.focus === 'function') startButton.focus();
  }

  // The run begins only from an explicit start press (R3 #6; Dylan-approved
  // gameplay exception over the reference's auto-run). The first user gesture
  // — the press itself — also satisfies the browser autoplay policy for the
  // audio graph. Round 4: the same press starts the next run from the splash
  // the game-over flow returns to (state stays GameOver while the splash is
  // up, so handleStartPress accepts GameOver as well as Boot) and resets the
  // run state before the new run begins.
  function handleStartPress() {
    const state = game.getState();
    if (state !== GameState.Boot && state !== GameState.GameOver) return;
    if (state === GameState.GameOver) {
      // Safety net: a run that reaches the splash without initials is still
      // recorded exactly once under the default RUNNER name.
      recordFinalScore('');
      setGameOverPanel(false);
    }
    setStartOverlay(false);
    resetRunState();
    beginRun();
  }

  if (startButton && typeof startButton.addEventListener === 'function') {
    startButton.addEventListener('click', handleStartPress);
  }

  /**
   * Persist the finished run exactly once. Arcade initials are preferred;
   * empty/invalid input falls back to a default RUNNER name so a score is
   * never lost and no second entry can ever be created.
   */
  function recordFinalScore(rawName) {
    if (!pendingFinalScore || pendingFinalScore.saved) return null;
    pendingFinalScore.saved = true;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    let table;
    try {
      table = name
        ? scoreStore.addInitials(name, pendingFinalScore.score)
        : scoreStore.add(`RUNNER ${scoreStore.list().length + 1}`, pendingFinalScore.score);
    } catch (_error) {
      pendingFinalScore.saved = false;
      return null;
    }
    renderScoreTable(table);
    return table;
  }

  function resetRunState() {
    distanceMeters = 0;
    nextKilometer = 1;
    courseCompleted = false;
    // Round 4: every run restarts the ramp from the base current (9.6 m/s,
    // level 1) so the ramp is live from the first metre of each run.
    runSpeed = SPEED_BASE_METERS_PER_SECOND;
    speedLevel = 0;
    currentForwardSpeed = SPEED_BASE_METERS_PER_SECOND * SPEED_THROTTLE_UP;
    ship.group.position.x = 0;
    ship.group.position.z = SHIP_WORLD_Z;
    course.group.position.z = 0;
    if (typeof view.update === 'function') view.update();
  }

  /**
   * Round 4 game-over hand-off: after the initials are submitted (or the
   * play-again path records a default name) the game-over panel closes and
   * the start splash shows again. The state stays GameOver until the Start
   * press begins the next run.
   */
  function returnToStartSplash() {
    setGameOverPanel(false);
    showStartSplash();
  }

  function handleInitialsSubmit(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (game.getState() !== GameState.GameOver || !initialsInput) return;
    // Empty/invalid input still records under the default RUNNER name (a
    // score is never lost and no second entry can ever be created), then the
    // game-over panel closes and the start splash shows again. The next run
    // begins only on the Start press (or Enter/Space at the splash).
    const saved = recordFinalScore(initialsInput.value);
    if (!saved) {
      setText(status, 'Enter 1–3 letters or digits, then press Enter');
      return;
    }
    returnToStartSplash();
  }

  function syncMuteButton() {
    const muted = audio.isMuted();
    if (muteButton) {
      // The circular button keeps its SVG icon at all times: the sound state
      // lives in the accessible label / tooltip, never in textContent, which
      // would replace the glyph inside the fixed 2.5rem circle (R3 #7).
      const label = muted ? 'Sound: off' : 'Sound: on';
      muteButton.setAttribute('aria-label', label);
      muteButton.setAttribute('title', label);
      muteButton.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
  }

  function toggleMute() {
    const muted = audio.toggleMuted();
    syncMuteButton();
    return muted;
  }

  function onKeyDown(event) {
    const target = event && event.target;
    const isTyping = target && typeof target.tagName === 'string' && target.tagName === 'INPUT';
    if (isTyping) return;
    const key = event && event.key;
    if (key) keyState[key] = true;
    if (key === 'm' || key === 'M') toggleMute();
    if (key === 'Enter' || key === ' ') {
      const state = game.getState();
      // The start screen accepts Enter/Space as a secondary start path, both
      // at boot and at the splash shown after game over.
      const startSplashShowing = !startOverlay || !startOverlay.hidden;
      if (state === GameState.Boot || (state === GameState.GameOver && startSplashShowing)) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        handleStartPress();
        return;
      }
      if (state === GameState.GameOver) {
        // Game-over panel open: Enter/Space is the play-again path (records
        // the run under the default name when initials were not given) and
        // lands on the start splash rather than straight into a run.
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (recordFinalScore('')) returnToStartSplash();
      }
    }
  }

  function onKeyUp(event) {
    if (event && event.key) keyState[event.key] = false;
  }

  if (typeof documentNode.addEventListener === 'function') {
    documentNode.addEventListener('keydown', onKeyDown);
    documentNode.addEventListener('keyup', onKeyUp);
  }
  if (initialsForm && typeof initialsForm.addEventListener === 'function') {
    initialsForm.addEventListener('submit', handleInitialsSubmit);
  }
  // The play-again button is type=submit inside the initials form; the submit
  // handler is the single path that saves and restarts, so no separate click
  // listener is registered here (a click listener would double-fire).
  if (muteButton && typeof muteButton.addEventListener === 'function') {
    muteButton.addEventListener('click', toggleMute);
  }

  const clock = new sceneTHREE.Clock();
  let distanceMeters = 0;
  let nextKilometer = 1;
  let running = true;
  let simulatedSeconds = 0;
  // Speed-ramp state: `runSpeed` is the eased current ramp speed in m/s
  // (target at level n = base * 1.1^(n-1), uncapped). The actual forward
  // speed multiplies it by the up-key throttle; lateral steering scales with
  // that forward speed (LATERAL_SPEED_RATIO).
  let runSpeed = SPEED_BASE_METERS_PER_SECOND;
  let speedLevel = 0;
  let currentForwardSpeed = SPEED_BASE_METERS_PER_SECOND * SPEED_THROTTLE_UP;

  /**
   * Resolve obstacle collisions for the current frame.
   *
   * World-z bookkeeping: course.js places an obstacle at course-distance d
   * on local z = -d, and the course group scrolls toward the ship with
   * group.position.z = +travel. An obstacle's world z is therefore
   * `travel - d`. The ship holds SHIP_WORLD_Z, so a group collides when its
   * world-z band overlaps the hull and any item footprint overlaps the hull
   * laterally. The channel edges are soft walls (the ship is clamped inside
   * the channel every frame), so bank collisions cannot occur by design.
   */
  function resolveCollisions() {
    const shipX = ship.group.position.x;
    for (const group of plan.obstacles) {
      const worldZ = course.group.position.z - group.distance;
      if (worldZ < SHIP_WORLD_Z - SHIP_HALF_LENGTH - 0.5 || worldZ > SHIP_WORLD_Z + SHIP_HALF_LENGTH + 0.5) {
        continue;
      }
      for (const item of group.items) {
        if (Math.abs(item.x - shipX) < item.width / 2 + SHIP_HALF_WIDTH) {
          return 'obstacle';
        }
      }
    }
    // Free-standing river rocks (visual overhaul issue #8) share the same
    // footprint contract as group items: rectangle width x 1 m downstream.
    for (const rock of plan.rocks || []) {
      const worldZ = course.group.position.z - rock.distance;
      if (worldZ < SHIP_WORLD_Z - SHIP_HALF_LENGTH - 0.5 || worldZ > SHIP_WORLD_Z + SHIP_HALF_LENGTH + 0.5) {
        continue;
      }
      if (Math.abs(rock.x - shipX) < rock.width / 2 + SHIP_HALF_WIDTH) {
        return 'obstacle';
      }
    }
    return null;
  }

  function frame(deltaSeconds) {
    simulatedSeconds += deltaSeconds;
    const state = game.getState();
    const turn = (keyState.ArrowLeft || keyState.a || keyState.A ? -1 : 0)
      + (keyState.ArrowRight || keyState.d || keyState.D ? 1 : 0);
    // Round 4: up-key throttle is 1.0 (Up held) vs 0.5 (coasting), applied
    // on top of the live uncapped ramp.
    const throttle = keyState.ArrowUp || keyState.w || keyState.W
      ? SPEED_THROTTLE_UP
      : SPEED_THROTTLE_COAST;

    // Advance the live speed ramp while a run is live. The target at level n
    // is base * 1.1^(n-1) growing from 9.6 m/s; there is no speed cap. The
    // ease is the reference ramp's shape `L.speed += (target - L.speed) *
    // br(1.6, i)` (a ~1.6 s exponential close after each level change).
    if (state === GameState.Running) {
      speedLevel = Math.min(MAX_LEVEL - 1, Math.floor(distanceMeters / SPEED_LEVEL_STEP_METERS));
      const speedTarget = SPEED_BASE_METERS_PER_SECOND
        * Math.pow(1 + SPEED_LEVEL_GAIN, speedLevel);
      const ease = 1 - Math.exp(-deltaSeconds * (3 / SPEED_EASE_SECONDS));
      runSpeed += (speedTarget - runSpeed) * ease;
    }
    const forwardSpeed = runSpeed * throttle;
    currentForwardSpeed = forwardSpeed;

    water.update(simulatedSeconds, distanceMeters);
    // Visual speed cue: the ship's wake length, bow-foam flare, heeling and
    // pennant flutter read the speed factor. Up at the base current is full
    // 1.0; coasting is 0.5 (was 0.65), so the up-key difference is visible
    // on the hull as well as on the HUD speed readout below.
    const visualSpeed = Math.min(1, forwardSpeed / SPEED_BASE_METERS_PER_SECOND);
    ship.update(simulatedSeconds, { speed: visualSpeed, turn });

    if (state === GameState.Running) {
      // The ship's cross-section sits at course distance travel + 6; clamp it
      // inside the channel there so the clamp matches the collision slice.
      const shipCourseDistance = distanceMeters + SHIP_COURSE_OFFSET;
      const centreline = plan.centrelineAt(shipCourseDistance);
      const limit = plan.channelHalfWidthMeters - SHIP_HALF_WIDTH;
      if (turn !== 0) {
        // Round 4: lateral steering scales with forward speed
        // (LATERAL_SPEED_RATIO x speed, ~0.9, was a fixed 7 m/s), so high
        // ramp speeds stay threadable and the steering-per-metre ratio is the
        // same whether Up is held or not. The channel clamp below still
        // holds the hull inside the river.
        const lateralSpeed = LATERAL_SPEED_RATIO * forwardSpeed;
        ship.group.position.x += turn * lateralSpeed * deltaSeconds;
      }
      ship.group.position.x = Math.min(
        limit + centreline,
        Math.max(-limit + centreline, ship.group.position.x)
      );

      // Downstream motion: the course scrolls at the actual forward speed
      // (ramp x up-key throttle) while the ship holds its world position, so
      // obstacles visibly approach and the generated difficulty ramp
      // (density, gap width, bends) is experienced at the ramped pace.
      const scrollMeters = forwardSpeed * deltaSeconds;
      distanceMeters += scrollMeters;
      course.group.position.z += scrollMeters;

      game.setScoreTable(scoreStore.list());
      const score = Math.floor(distanceMeters / METERS_PER_SCORE_UNIT);
      if (score > game.getScore()) game.addScore(score - game.getScore());
      setHudScore(game.getScore());
      // Visual speed cue: live speed readout in the status line plus a
      // data-speed / data-boost hook on the HUD for CSS-driven cues.
      setText(
        status,
        `Level ${game.getLevel()} — ${Math.floor(distanceMeters)} m · ${forwardSpeed.toFixed(1)} m/s`
      );
      if (hudNode) {
        hudNode.setAttribute('data-speed', forwardSpeed.toFixed(1));
        hudNode.setAttribute('data-boost', throttle === SPEED_THROTTLE_UP ? 'true' : 'false');
      }

      // Levels track distance so all nine committed level voice lines fire.
      const levelFromDistance = Math.min(MAX_LEVEL, Math.floor(distanceMeters / LEVEL_DISTANCE_METERS) + 1);
      if (levelFromDistance > game.getLevel()) {
        game.setLevel(levelFromDistance);
      }

      while (Math.floor(distanceMeters / 1000) >= nextKilometer && nextKilometer <= 3) {
        emitAudio('kilometer', { kilometer: nextKilometer, state });
        nextKilometer += 1;
      }
      audio.setEngineIntensity(throttle);

      if (distanceMeters >= plan.lengthMeters) {
        courseCompleted = true;
        game.gameOver();
      } else {
        const collision = resolveCollisions();
        if (collision) {
          emitEndOfRunAudio(collision, game.getScore());
          game.gameOver();
        }
      }
    }

    course.update(simulatedSeconds);
    // game.update is a Boot-legal no-op stub in main.js; the boot state has
    // no update transition, so skip it until the run has explicitly started.
    if (state !== GameState.Boot) game.update(deltaSeconds);
    if (typeof view.update === 'function') view.update();
    view.renderer.render(view.scene, view.camera);
  }

  function animate() {
    if (!running) return;
    frame(clock.getDelta());
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(animate);
  }

  // Start the voice load immediately; browser autoplay policy keeps the graph
  // suspended until the first user gesture, at which point auto-unlock runs.
  audio.load();
  audio.enableAutoUnlock(documentNode);
  syncMuteButton();
  // The explicit start screen gates the first run (R3 #6). When no start
  // overlay exists (injected headless runtimes), fall back to the legacy
  // auto-start so those seams keep working unchanged.
  if (startOverlay || startButton) {
    showStartSplash();
  } else {
    beginRun();
  }
  animate();

  // Tiny inspection surface used by headless harnesses and manual debugging.
  if (windowNode && typeof Object.freeze === 'function') {
    windowNode.riverRun = Object.freeze({
      game, view, water, ship, course, audio, scoreStore,
      getDistanceMeters: () => distanceMeters,
      getSpeedMetersPerSecond: () => currentForwardSpeed,
      getRampSpeedMetersPerSecond: () => runSpeed,
      getAudioEvents: () => audioEvents.slice(),
      getPendingFinalScore: () => (pendingFinalScore ? { ...pendingFinalScore } : null),
      getCourseCompleted: () => courseCompleted,
      // Explicit start seam (R3 #6): harnesses and poses use this in place of
      // the removed auto-start.
      start: () => handleStartPress(),
      step: (deltaSeconds) => frame(deltaSeconds),
      // Harness-only freeze: stops the live rAF loop so virtual-time
      // captures cannot advance the simulation past the posed frame.
      dispose: () => { running = false; }
    });
  }

  return {
    game, view, water, ship, course, audio, scoreStore,
    getDistanceMeters: () => distanceMeters,
    getSpeedMetersPerSecond: () => currentForwardSpeed,
    getRampSpeedMetersPerSecond: () => runSpeed,
    getAudioEvents: () => audioEvents.slice(),
    getPendingFinalScore: () => (pendingFinalScore ? { ...pendingFinalScore } : null),
    getCourseCompleted: () => courseCompleted,
    /** Explicit start seam: begins the run (headless harnesses). */
    start: () => handleStartPress(),
    /** Advance exactly one simulation frame (headless harness seam). */
    step: (deltaSeconds) => frame(deltaSeconds),
    dispose() { running = false; }
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => start(), { once: true });
  } else {
    start();
  }
}