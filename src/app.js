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
const LATERAL_SPEED_METERS_PER_SECOND = 7;

// Issue #1: downstream speed ramp. The base current runs 20% faster
// (8 -> 9.6 m/s) and each level adds +10% of the CURRENT speed, eased in
// over the first 1.6 s of each level (reference ramp shape:
// `L.speed += (target - L.speed) * br(1.6, i)` taking 7 -> ~10.4 m/s).
// A safety cap (see frame()) holds the speed at or below 1.4x the lateral
// speed so the hull can always re-centre between obstacle groups; the
// course plan, collision footprints, and scoring are untouched.
const SPEED_BASE_METERS_PER_SECOND = BASE_SPEED_METERS_PER_SECOND * 1.2; // 9.6
const SPEED_LEVEL_GAIN = 0.1; // +10% of current speed per level
const SPEED_LEVEL_STEP_METERS = 250;
/** Seconds of the exponential ease time constant (reference: br(1.6, i)). */
const SPEED_EASE_SECONDS = 1.6;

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

  // The run begins only from an explicit start press (R3 #6; Dylan-approved
  // gameplay exception over the reference's auto-run). The first user gesture
  // — the press itself — also satisfies the browser autoplay policy for the
  // audio graph.
  function handleStartPress() {
    if (game.getState() !== GameState.Boot) return;
    setStartOverlay(false);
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
    ship.group.position.x = 0;
    ship.group.position.z = SHIP_WORLD_Z;
    course.group.position.z = 0;
    if (typeof view.update === 'function') view.update();
  }

  function restartRun() {
    if (game.getState() !== GameState.GameOver) return;
    // Persist the abandoned run under a default name before restarting, so
    // the score is recorded exactly once no matter how the run ends.
    recordFinalScore('');
    resetRunState();
    game.restart({ level: 1, scoreTable: scoreStore.list() });
  }

  function handleInitialsSubmit(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (game.getState() !== GameState.GameOver || !initialsInput) return;
    // Invalid (or empty) input keeps the panel open and the score pending:
    // the run is never restarted without recording, and retrying the form
    // stays possible. The Enter/Space and play-again paths restart anyway,
    // recording under a default name when initials were never given.
    const saved = recordFinalScore(initialsInput.value);
    if (!saved) {
      setText(status, 'Enter 1–3 letters or digits, then press Enter');
      return;
    }
    setGameOverPanel(false);
    restartRun();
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
      // The start screen accepts Enter/Space as a secondary start path.
      if (game.getState() === GameState.Boot) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        handleStartPress();
        return;
      }
      if (game.getState() === GameState.GameOver) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        restartRun();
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
  // Issue #1 speed-ramp state: `runSpeed` is the eased current speed in
  // m/s. It eases toward the level target on a wall-clock time constant
  // (the reference ramp's shape) and is additionally held under a safety
  // cap tied to the lateral speed, so the hull can always re-centre
  // between obstacle groups.
  let runSpeed = SPEED_BASE_METERS_PER_SECOND;
  let speedLevel = 0;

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
    const speed = keyState.ArrowUp || keyState.w || keyState.W ? 1 : 0.65;

    water.update(simulatedSeconds, distanceMeters);
    ship.update(simulatedSeconds, { speed, turn });

    if (state === GameState.Running) {
      // The ship's cross-section sits at course distance travel + 6; clamp it
      // inside the channel there so the clamp matches the collision slice.
      const shipCourseDistance = distanceMeters + SHIP_COURSE_OFFSET;
      const centreline = plan.centrelineAt(shipCourseDistance);
      const limit = plan.channelHalfWidthMeters - SHIP_HALF_WIDTH;
      if (turn !== 0) {
        ship.group.position.x += turn * LATERAL_SPEED_METERS_PER_SECOND * deltaSeconds;
      }
      ship.group.position.x = Math.min(
        limit + centreline,
        Math.max(-limit + centreline, ship.group.position.x)
      );

      // Downstream motion: the course scrolls at the run speed while the ship
      // holds its world position, so obstacles visibly approach and the
      // generated difficulty ramp (density, gap width, bends) is experienced.
      // Issue #1: the run speed ramps with level — base 9.6 m/s, +10% of
      // the current speed per level, eased with the reference ramp's shape
      // `L.speed += (target - L.speed) * br(1.6, i)` (a ~1.6 s exponential
      // close after each level change). A reachability cap keeps the speed
      // at or below the rate at which the level's gap positions can be
      // threaded laterally (7 m/s lateral vs the bounded gap jumps), so
      // fairness is preserved at every speed.
      speedLevel = Math.min(MAX_LEVEL - 1, Math.floor(distanceMeters / SPEED_LEVEL_STEP_METERS));
      const speedTarget = SPEED_BASE_METERS_PER_SECOND
        * Math.pow(1 + SPEED_LEVEL_GAIN, speedLevel);
      const ease = 1 - Math.exp(-deltaSeconds * (3 / SPEED_EASE_SECONDS));
      runSpeed += (speedTarget - runSpeed) * ease;
      // Safety cap: the forward speed stays within 1.4x the lateral speed
      // (9.8 m/s) so the hull can always re-centre inside the channel
      // between obstacle groups. Higher targets (level 9 reaches ~20.6
      // m/s unclipped) are held at the cap, which keeps every run
      // threadable by the shipped steering response.
      const safetyCap = LATERAL_SPEED_METERS_PER_SECOND * 1.4; // 9.8 m/s
      runSpeed = Math.min(runSpeed, safetyCap);
      const scrollMeters = runSpeed * speed * deltaSeconds;
      distanceMeters += scrollMeters;
      course.group.position.z += scrollMeters;

      game.setScoreTable(scoreStore.list());
      const score = Math.floor(distanceMeters / METERS_PER_SCORE_UNIT);
      if (score > game.getScore()) game.addScore(score - game.getScore());
      setHudScore(game.getScore());
      setText(status, `Level ${game.getLevel()} — ${Math.floor(distanceMeters)} m`);

      // Levels track distance so all nine committed level voice lines fire.
      const levelFromDistance = Math.min(MAX_LEVEL, Math.floor(distanceMeters / LEVEL_DISTANCE_METERS) + 1);
      if (levelFromDistance > game.getLevel()) {
        game.setLevel(levelFromDistance);
      }

      while (Math.floor(distanceMeters / 1000) >= nextKilometer && nextKilometer <= 3) {
        emitAudio('kilometer', { kilometer: nextKilometer, state });
        nextKilometer += 1;
      }
      audio.setEngineIntensity(speed);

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
    setStartOverlay(true);
    if (typeof startButton === 'object' && startButton && typeof startButton.focus === 'function') {
      startButton.focus();
    }
  } else {
    beginRun();
  }
  animate();

  // Tiny inspection surface used by headless harnesses and manual debugging.
  if (windowNode && typeof Object.freeze === 'function') {
    windowNode.riverRun = Object.freeze({
      game, view, water, ship, course, audio, scoreStore,
      getDistanceMeters: () => distanceMeters,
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