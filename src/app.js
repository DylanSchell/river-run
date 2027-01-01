import * as THREE from '../vendor/three/three.module.min.js';
import { GameState, createGame } from './main.js';
import { createScene } from './scene.js';
import { createWater } from './water.js';
import { createShip } from './ship.js';
import { createCourse } from './course.js';
import { createAudio } from './audio.js';
import { createScoreStore, gameOverSummary } from './scores.js';

const METERS_PER_SCORE_UNIT = 10;
const LEVEL_SCORE_STEP = 500;
const BASE_SPEED_METERS_PER_SECOND = 8;

/**
 * Browser composition root. It connects the validated specialist modules but
 * deliberately contains no gameplay, shader, asset-loading, or persistence
 * logic. `start` accepts injected dependencies so the same composition seam can
 * be exercised headlessly without WebGL, WebAudio, or DOM implementations.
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
  const now = typeof runtime.now === 'function' ? runtime.now : () => Date.now();

  const canvas = documentNode.querySelector('#scene');
  const status = documentNode.querySelector('#status');
  const hud = documentNode.querySelector('#hud');
  const scorePanel = documentNode.querySelector('#score-panel');
  const scoreList = documentNode.querySelector('#score-list');
  const gameOverPanel = documentNode.querySelector('#game-over-panel');
  const finalScore = documentNode.querySelector('#final-score');
  const initialsForm = documentNode.querySelector('#initials-form');
  const initialsInput = documentNode.querySelector('#initials-input');
  const playAgainButton = documentNode.querySelector('#play-again');
  const muteButton = documentNode.querySelector('#mute-button');

  const scoreStore = createScoreStoreImpl();
  const view = createSceneImpl(sceneTHREE, { canvas });
  const water = createWaterImpl(sceneTHREE);
  const ship = createShipImpl(sceneTHREE);
  const course = createCourseImpl(sceneTHREE);
  const audio = createAudioImpl({ volume: 0.6 });
  const audioEvents = [];
  const keyState = Object.create(null);

  view.scene.add(water.mesh, course.group, ship.group);

  function emitAudio(event, payload = {}) {
    const call = { event, payload };
    audioEvents.push(call);
    audio.onGameEvent(event, payload);
    return call;
  }

  function setText(node, value) {
    if (node) node.textContent = value;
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
    gameOverPanel.hidden = !open;
    gameOverPanel.classList.toggle('is-open', Boolean(open));
    if (open) {
      setText(finalScore, `Score: ${score}`);
      if (initialsInput) {
        initialsInput.value = '';
        if (typeof initialsInput.focus === 'function') initialsInput.focus();
      }
    }
  }

  const game = createGameImpl({
    onStart({ level, scoreTable: entries }) {
      setText(status, `Level ${level} — run the river`);
      setGameOverPanel(false);
      renderScoreTable(entries || scoreStore.list());
      emitAudio('start', { level, state: GameState.Running });
      emitAudio('engine-start', { state: GameState.Running });
      emitAudio('water-start', { state: GameState.Running });
    },
    onGameOver({ score, level }) {
      const tableBefore = scoreStore.list();
      const summary = gameOverSummary(tableBefore, score);
      const tableAfter = summary.madeCut
        ? scoreStore.add(`RUNNER ${tableBefore.length + 1}`, score)
        : tableBefore;

      setText(status, `Game over — score ${score}`);
      renderScoreTable(tableAfter);
      emitAudio('game-over', { score, level, state: GameState.GameOver });
      if (summary.isNewHighScore) {
        emitAudio('new-high-score', { score, level, state: GameState.GameOver });
      }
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
    }
  });

  function beginRun() {
    game.start({ level: 1, scoreTable: scoreStore.list() });
    setText(status, `Level ${game.getLevel()} — run the river`);
  }

  function restartRun() {
    if (game.getState() !== GameState.GameOver) return;
    game.restart({ level: game.getLevel(), scoreTable: scoreStore.list() });
  }

  function handleInitialsSubmit(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (game.getState() !== GameState.GameOver || !initialsInput) return;
    const score = game.getScore();
    try {
      const table = scoreStore.addInitials(initialsInput.value, score);
      renderScoreTable(table);
      setGameOverPanel(false);
      setText(status, `Initials saved — score ${score}`);
    } catch (_error) {
      setText(status, 'Enter 1–3 letters or digits, then press Enter');
    }
  }

  function toggleMute() {
    const muted = audio.toggleMuted();
    if (muteButton) {
      muteButton.textContent = muted ? 'Sound: off' : 'Sound: on';
      muteButton.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
    return muted;
  }

  function onKeyDown(event) {
    const target = event && event.target;
    const isTyping = target && typeof target.tagName === 'string' && target.tagName === 'INPUT';
    if (isTyping) return;
    const key = event && event.key;
    if (key) keyState[key] = true;
    if (key === 'm' || key === 'M') toggleMute();
    if ((key === 'Enter' || key === ' ') && game.getState() === GameState.GameOver) {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      restartRun();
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
  if (playAgainButton && typeof playAgainButton.addEventListener === 'function') {
    playAgainButton.addEventListener('click', restartRun);
  }
  if (muteButton && typeof muteButton.addEventListener === 'function') {
    muteButton.addEventListener('click', toggleMute);
  }

  const clock = new sceneTHREE.Clock();
  let distanceMeters = 0;
  let nextLevel = 2;
  let nextKilometer = 1;
  let running = true;

  function animate() {
    if (!running) return;
    const deltaSeconds = clock.getDelta();
    const elapsedSeconds = clock.elapsedTime;
    const state = game.getState();
    const turn = (keyState.ArrowLeft || keyState.a || keyState.A ? -1 : 0)
      + (keyState.ArrowRight || keyState.d || keyState.D ? 1 : 0);
    const speed = keyState.ArrowUp || keyState.w || keyState.W ? 1 : 0.65;

    water.update(elapsedSeconds);
    ship.update(elapsedSeconds, { speed, turn });
    course.update(elapsedSeconds);

    if (state === GameState.Running) {
      distanceMeters += BASE_SPEED_METERS_PER_SECOND * speed * deltaSeconds;
      game.setScoreTable(scoreStore.list());
      const score = Math.floor(distanceMeters / METERS_PER_SCORE_UNIT);
      if (score > game.getScore()) game.addScore(score - game.getScore());
      while (game.getLevel() + 1 <= nextLevel && game.getScore() >= (nextLevel - 1) * LEVEL_SCORE_STEP) {
        game.setLevel(nextLevel);
        nextLevel += 1;
      }
      while (Math.floor(distanceMeters / 1000) >= nextKilometer && nextKilometer <= 3) {
        emitAudio('kilometer', { kilometer: nextKilometer, state });
        nextKilometer += 1;
      }
      audio.setEngineIntensity(speed);
    }

    game.update(deltaSeconds);
    view.renderer.render(view.scene, view.camera);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(animate);
  }

  // Start the voice load immediately; browser autoplay policy keeps the graph
  // suspended until the first user gesture, at which point auto-unlock runs.
  audio.load();
  audio.enableAutoUnlock(documentNode);
  beginRun();
  animate();

  // Tiny inspection surface used by headless harnesses and manual debugging.
  if (windowNode && typeof Object.freeze === 'function') {
    windowNode.riverRun = Object.freeze({
      game, view, water, ship, course, audio, scoreStore,
      getDistanceMeters: () => distanceMeters,
      getAudioEvents: () => audioEvents.slice()
    });
  }

  return { game, view, water, ship, course, audio, scoreStore, dispose() { running = false; } };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => start(), { once: true });
  } else {
    start();
  }
}