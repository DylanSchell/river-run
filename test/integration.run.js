#!/usr/bin/env osascript -l JavaScript
// Headless composition-root tests for River Run. Run from the repository root:
//   osascript -l JavaScript test/integration.run.js
//
// The browser-only Three.js, DOM, WebAudio, and requestAnimationFrame surfaces
// are injected or stubbed. This verifies the app lifecycle and event wiring,
// not GPU rendering or audible output.

ObjC.import('Foundation');

function sourceText(path) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null).js;
  if (text === null) throw new Error(`Could not read ${path}`);
  return text;
}

function stripModuleSyntax(source) {
  return source
    .replace(/^import\s+[^;]+;\s*$/gm, '')
    .replace(/^#!.*\n/, '')
    .replace(/^export\s+default\s+[A-Za-z_$][\w$]*;?\s*$/gm, '')
    .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
}

function loadModule(path, names) {
  const source = stripModuleSyntax(sourceText(path));
  const exports = names.map((name) => `${name}: ${name}`).join(', ');
  const loaded = new Function(`${source}\nreturn { ${exports} };`)();
  for (const name of names) {
    if (loaded[name] === undefined) throw new Error(`${path} export missing: ${name}`);
  }
  return loaded;
}

var gameStateModule = loadModule('src/main.js', ['GameState', 'createGame']);
var scoresModule = loadModule('src/scores.js', ['createScoreStore', 'gameOverSummary']);
var courseModule = loadModule('src/course.js', ['createCourse', 'generateCoursePlan', 'guaranteedGapAt', 'measureDensity', 'verifyCourseFairness']);
var audioModule = loadModule('src/audio.js', ['createAudio', 'eventAllowedInState', 'resolveVoiceEvent']);
var appModule = loadModule('src/app.js', ['start']);

var GameState = gameStateModule.GameState;
var createGame = gameStateModule.createGame;
var createScoreStore = scoresModule.createScoreStore;
var gameOverSummary = scoresModule.gameOverSummary;
var createCourse = courseModule.createCourse;
var generateCoursePlan = courseModule.generateCoursePlan;
var measureDensity = courseModule.measureDensity;
var verifyCourseFairness = courseModule.verifyCourseFairness;
var guaranteedGapAt = courseModule.guaranteedGapAt;
var createAudio = audioModule.createAudio;
var eventAllowedInState = audioModule.eventAllowedInState;
var resolveVoiceEvent = audioModule.resolveVoiceEvent;
var start = appModule.start;

const results = [];
function assert(value, message) { if (!value) throw new Error(message || 'Assertion failed'); }
function equal(actual, expected, message) {
  assert(actual === expected, `${message || 'Values differ'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: error.message || String(error) }); }
}

function createMemoryStorage(initial) {
  const data = Object.assign(Object.create(null), initial || {});
  return {
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; },
    dump() { return Object.assign(Object.create(null), data); }
  };
}

function fakeClass() {
  return function Fake() { this.calls = []; };
}

function node(tagName) {
  const element = {
    tagName: String(tagName || 'div').toUpperCase(),
    children: [],
    firstChild: null,
    hidden: false,
    textContent: '',
    value: '',
    attributes: {},
    listeners: {},
    classList: {
      toggled: {},
      toggle(name, value) { this.toggled[name] = Boolean(value); },
      add(name) { this.toggled[name] = true; },
      remove(name) { this.toggled[name] = false; }
    },
    appendChild(child) { this.children.push(child); this.firstChild = this.children[0]; return child; },
    removeChild(child) { this.children = this.children.filter((item) => item !== child); this.firstChild = this.children[0] || null; },
    append(...children) { children.forEach((child) => this.appendChild(child)); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(type, handler) { (this.listeners[type] || (this.listeners[type] = [])).push(handler); },
    removeEventListener(type, handler) { this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler); },
    dispatch(type, event) { (this.listeners[type] || []).forEach((handler) => handler(event || { preventDefault() {} })); },
    focus() { this.focused = true; }
  };
  return element;
}

function createDom() {
  const nodes = {
    '#scene': node('canvas'), '#status': node('p'), '#hud': node('aside'),
    '#score-panel': node('aside'), '#score-list': node('ol'),
    '#game-over-panel': node('section'), '#final-score': node('p'),
    '#initials-form': node('form'), '#initials-input': node('input'),
    '#play-again': node('button'), '#mute-button': node('button'),
    '#start-overlay': node('div'), '#start-button': node('button')
  };
  const listeners = Object.create(null);
  return {
    readyState: 'complete',
    nodes,
    querySelector(selector) { return nodes[selector] || null; },
    createElement(tagName) { return node(tagName); },
    addEventListener(type, handler) { (listeners[type] || (listeners[type] = [])).push(handler); },
    dispatch(type, event) { (listeners[type] || []).forEach((handler) => handler(event || { preventDefault() {} })); }
  };
}

function createThreeStub() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    copy(value) { this.x = value.x; this.y = value.y; this.z = value.z; return this; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Clock {
    constructor() { this.elapsedTime = 0; }
    getDelta() { this.elapsedTime += 0.1; return 0.1; }
  }
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.rotation = new Vector3(); this.scale = new Vector3(1, 1, 1); this.userData = {}; }
    add(...items) { this.children.push(...items); return this; }
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
  class BufferGeometry {}
  class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; } }
  class Material {}
  class MeshStandardMaterial extends Material { constructor(options) { super(); Object.assign(this, options); } dispose() {} }
  class MeshBasicMaterial extends Material { constructor(options) { super(); Object.assign(this, options); } dispose() {} }
  class ShaderMaterial extends Material { constructor(options) { super(); Object.assign(this, options); this.uniforms = options.uniforms || {}; } dispose() {} }
  class PlaneGeometry extends BufferGeometry {}
  class BoxGeometry extends BufferGeometry {}
  class DodecahedronGeometry extends BufferGeometry {}
  class CylinderGeometry extends BufferGeometry {}
  class ExtrudeGeometry extends BufferGeometry { rotateX() { return this; } rotateY() { return this; } translate() { return this; } }
  class Shape { moveTo() { return this; } bezierCurveTo() { return this; } lineTo() { return this; } }
  class Color {}
  class Camera extends Object3D {}
  class Light extends Object3D {}
  class DirectionalLight extends Light {}
  class HemisphereLight extends Light {}
  const renderer = { renderCount: 0, render() { this.renderCount += 1; } };
  return {
    Vector3, Clock, Object3D, Scene, Group, Mesh, BufferGeometry, BufferAttribute,
    Material, MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial,
    PlaneGeometry, BoxGeometry, DodecahedronGeometry, CylinderGeometry,
    ExtrudeGeometry, Shape, Color, Camera, DirectionalLight, HemisphereLight,
    DoubleSide: 2,
    createScene() { return { scene: new Scene(), camera: new Camera(), renderer }; }
  };
}

function createAudioStub() {
  return {
    events: [],
    loaded: 0,
    unlockCalls: 0,
    intensity: [],
    onGameEvent(event, payload) { this.events.push({ event, payload }); return true; },
    load() { this.loaded += 1; return Promise.resolve({}); },
    enableAutoUnlock() { this.unlockCalls += 1; return () => {}; },
    setEngineIntensity(value) { this.intensity.push(value); return true; },
    toggleMuted() { this.muted = !this.muted; return this.muted; },
    isMuted() { return Boolean(this.muted); },
    dispose() {}
  };
}

function createCourseStub(lengthMeters, clean) {
  const plan = generateCoursePlan({ lengthMeters: lengthMeters || 2500 });
  // `clean` drops obstacles and free-standing rocks: used by the distance-driven
  // checks (the kilometre voice events, the level ramp) so they test the app's
  // distance logic without depending on a bot surviving the harder round-4
  // course. The real plan is still the one the app reads.
  const effectivePlan = clean
    ? Object.assign({}, plan, { obstacles: [], rocks: [] })
    : plan;
  const group = new (function GroupStub() {
    this.children = [];
    this.position = { x: 0, y: 0, z: 0 };
    this.add = function () {};
  })();
  return {
    group,
    getPlan() { return effectivePlan; },
    getGapAt(distanceMeters) { return guaranteedGapAt(effectivePlan, distanceMeters); },
    getGates() { return effectivePlan.gates; },
    getFairStartZone() { return { startMeters: 0, endMeters: effectivePlan.fairStartEndMeters }; },
    getFairnessReport() { return verifyCourseFairness(effectivePlan); },
    update() {},
    dispose() {}
  };
}

function startApp(options) {
  const documentNode = (options && options.document) || createDom();
  const windowNode = { riverRun: null };
  const audioStub = (options && options.audio) || createAudioStub();
  const three = (options && options.THREE) || createThreeStub();
  const app = start({
    THREE: three,
    document: documentNode,
    window: windowNode,
    createScene: () => ({ scene: new three.Scene(), camera: new three.Camera(), renderer: { render() {} } }),
    createWater: () => ({ mesh: new three.Mesh(), update() {}, dispose() {} }),
    createShip: () => ({ group: new three.Group(), update() {}, dispose() {} }),
    createCourse: () => createCourseStub(options && options.courseLengthMeters, options && options.clean),
    createAudio: () => audioStub,
    createScoreStore: (options && options.createScoreStore) || (() => createScoreStore({ storage: createMemoryStorage() }))
  });
  return { app, documentNode, windowNode, audioStub, three };
}

/** Press the start screen exactly like a browser user would (R3 #6). */
function pressStart(fixture) {
  fixture.documentNode.nodes['#start-button'].dispatch('click');
}

test('run waits on the start screen until the start button is pressed', () => {
  const fixture = startApp();
  equal(fixture.app.game.getState(), GameState.Boot, 'no run before the start press');
  equal(fixture.documentNode.nodes['#start-overlay'].hidden, false, 'start overlay shown');
  equal(fixture.audioStub.events.map((call) => call.event).indexOf('start') >= 0, false, 'no start audio before press');
  pressStart(fixture);
  equal(fixture.app.game.getState(), GameState.Running, 'press starts the run');
  equal(fixture.documentNode.nodes['#start-overlay'].hidden, true, 'start overlay dismissed');
  const names = fixture.audioStub.events.map((call) => call.event);
  equal(names.indexOf('start') >= 0, true, 'start voice event fires on press');
  // A second press is a no-op: the run is already live.
  const eventsBefore = fixture.audioStub.events.length;
  pressStart(fixture);
  equal(fixture.audioStub.events.length, eventsBefore, 'duplicate start press ignored');
});

test('Enter and Space also start the run from the start screen', () => {
  for (const key of ['Enter', ' ']) {
    const fixture = startApp();
    fixture.documentNode.dispatch('keydown', { key, target: { tagName: 'BODY' }, preventDefault() {} });
    equal(fixture.app.game.getState(), GameState.Running, key + ' starts the run');
    equal(fixture.documentNode.nodes['#start-overlay'].hidden, true, key + ' dismisses the overlay');
  }
});

test('composition root loads audio and starts the run', () => {
  const fixture = startApp();
  equal(fixture.audioStub.loaded, 1, 'voice manifest load requested');
  equal(fixture.audioStub.unlockCalls, 1, 'autoplay unlock wired');
  pressStart(fixture);
  equal(fixture.app.game.getState(), GameState.Running);
  equal(fixture.documentNode.nodes['#status'].textContent.indexOf('Level 1') === 0, true);
});

test('start lifecycle emits state-correct audio events', () => {
  const fixture = startApp();
  pressStart(fixture);
  const names = fixture.audioStub.events.map((call) => call.event);
  equal(names.indexOf('start') >= 0, true, 'start voice event');
  equal(names.indexOf('engine-start') >= 0, true, 'engine loop event');
  equal(names.indexOf('water-start') >= 0, true, 'water loop event');
  const startCall = fixture.audioStub.events.find((call) => call.event === 'start');
  equal(startCall.payload.state, GameState.Running);
});

test('score updates render the persistent table', () => {
  const storage = createMemoryStorage();
  const fixture = startApp({ createScoreStore: () => createScoreStore({ storage }) });
  pressStart(fixture);
  fixture.app.game.addScore(250);
  equal(fixture.documentNode.nodes['#score-panel'].getAttribute('data-score'), '250');
  equal(fixture.documentNode.nodes['#score-list'].children.length > 0, true);
});

/**
 * Drive the composition root until the run ends (collision or course end) or
 * the step budget is exhausted. The stub clock advances 0.1 s per getDelta().
 */
function simulateUntil(fixture, predicate, maxSteps = 60000) {
  for (let i = 0; i < maxSteps; i += 1) {
    if (predicate()) return true;
    fixture.app.step(0.1);
  }
  return predicate();
}

/** Steer the ship laterally (fake key state through the document listeners). */
function steer(fixture, key) {
  fixture.documentNode.dispatch('keydown', { key, target: { tagName: 'BODY' }, preventDefault() {} });
}

function releaseKey(fixture, key) {
  fixture.documentNode.dispatch('keyup', { key, target: { tagName: 'BODY' } });
}

/**
 * Round-4 60 fps gap-follower (1/60 s step, deadband = ONE lateral step).
 *
 * Contract (Dylan calibration 2027-01-01): a 1/60 s gap-following bot whose
 * deadband is one lateral step completes the full 3500 m course on the harder
 * round-4 settings (density 4.0/100 m at 2 km, gap 3.4 m, min gap 3.2 m,
 * uncapped speed ramp, lateral steering 0.9 x forward speed). The old 0.1 s
 * bot is NOT a gate any more: it cannot thread the harder course and its
 * result is only reported (see the coarse-bot report test below).
 *
 * The deadband is measured from the ship itself: one steered frame moves the
 * hull `lateralSpeed * dt` = 0.9 x the forward step, so comparing the gap
 * error against 0.9 x the last forward step is "one lateral step" without
 * hard-coding a speed. It is refreshed whenever the bot steers.
 */
function simulateGapBotUntil(fixture, predicate, options) {
  const config = options || {};
  const dt = config.dt === undefined ? 1 / 60 : config.dt;
  const lookahead = config.lookahead === undefined ? 60 : config.lookahead;
  const maxSteps = config.maxSteps || 400000;
  const plan = fixture.app.course.getPlan();
  let direction = 0;
  const setDirection = (next) => {
    if (next === direction) return;
    if (direction !== 0) releaseKey(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
    direction = next;
    if (direction !== 0) steer(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
  };
  let forwardStep = 0;
  let previousDistance = fixture.app.getDistanceMeters();
  for (let i = 0; i < maxSteps; i += 1) {
    if (predicate()) return true;
    if (fixture.app.game.getState() !== GameState.Running) return false;
    const shipDistance = fixture.app.getDistanceMeters() + 6; // SHIP_COURSE_OFFSET
    // Target the nearest group the ship is crossing or approaching within the
    // lookahead; otherwise drift to the centreline of the current cross-section.
    // The -3.5 lower bound keeps a group targeted for its whole collision band
    // (the hull is +/-3.4 m around the cross-section), so the bot never abandons
    // a gap while still inside it.
    let targetX = plan.centrelineAt(shipDistance);
    let bestDistance = Infinity;
    for (const group of plan.obstacles) {
      const delta = group.distance - shipDistance;
      if (delta >= -3.5 && delta < lookahead && delta < bestDistance) {
        bestDistance = delta;
        targetX = group.gapCentre;
      }
    }
    const shipX = fixture.app.ship.group.position.x;
    const delta = targetX - shipX;
    const deadband = Math.max(0.9 * forwardStep, 1e-6);
    if (delta > deadband) setDirection(1);
    else if (delta < -deadband) setDirection(-1);
    else setDirection(0);
    fixture.app.step(dt);
    const distance = fixture.app.getDistanceMeters();
    if (distance - previousDistance > 1e-9) forwardStep = distance - previousDistance;
    previousDistance = distance;
  }
  return false;
}

/** The retired round-3 coarse bot (0.1 s steps, fixed 0.75 m deadband). */
function simulateCoarseBotUntil(fixture, predicate, maxSteps = 60000) {
  const plan = fixture.app.course.getPlan();
  const lookahead = 60;
  let direction = 0;
  const setDirection = (next) => {
    if (next === direction) return;
    if (direction !== 0) releaseKey(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
    direction = next;
    if (direction !== 0) steer(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
  };
  for (let i = 0; i < maxSteps; i += 1) {
    if (fixture.app.game.getState() !== GameState.Running) return false;
    if (predicate()) return true;
    const shipDistance = fixture.app.getDistanceMeters() + 6; // SHIP_COURSE_OFFSET
    // Target the nearest group the ship is crossing or approaching within the
    // lookahead; otherwise drift to the centreline of the current cross-section.
    // The -3.5 lower bound keeps a group targeted for its whole collision band
    // (the hull is +/-3.4 m around the cross-section), so the bot never abandons
    // a gap while still inside it.
    let targetX = plan.centrelineAt(shipDistance);
    let bestDistance = Infinity;
    for (const group of plan.obstacles) {
      const delta = group.distance - shipDistance;
      if (delta >= -3.5 && delta < lookahead && delta < bestDistance) {
        bestDistance = delta;
        targetX = group.gapCentre;
      }
    }
    // Steer toward the target with a deadband of at least the per-frame lateral
    // step (7 m/s * 0.1 s = 0.7 m), so the ship settles instead of oscillating
    // across a deadband smaller than one step.
    const shipX = fixture.app.ship.group.position.x;
    const delta = targetX - shipX;
    if (delta > 0.75) setDirection(1);
    else if (delta < -0.75) setDirection(-1);
    else setDirection(0);
    fixture.app.step(0.1);
  }
  return false;
}

test('bot survives the fair-start zone by following the centreline', () => {
  const fixture = startApp();
  pressStart(fixture);
  const zone = fixture.app.course.getFairStartZone();
  // A centreline-following bot must pass the whole fair-start zone untouched.
  const survived = simulateUntil(
    fixture,
    () => fixture.app.getDistanceMeters() >= zone.endMeters
      || fixture.app.game.getState() === GameState.GameOver
  );
  equal(survived, true, 'bot should reach the end of the fair-start zone');
  equal(fixture.app.getDistanceMeters() >= zone.endMeters, true, 'bot crossed the fair start');
  equal(fixture.app.game.getState(), GameState.Running, 'bot still running after fair start');
});

test('course motion: obstacle groups scroll toward the ship', () => {
  const fixture = startApp();
  pressStart(fixture);
  const zBefore = fixture.app.course.group.position.z;
  fixture.app.step(0.1);
  assert(fixture.app.course.group.position.z > zBefore, 'course must scroll downstream (+z) each running frame');
  equal(fixture.app.getDistanceMeters() > 0, true, 'distance advances with the scroll');
});

test('collision is reachable: a bot hugging the bank crashes on the first obstacle group', () => {
  const storage = createMemoryStorage();
  const fixture = startApp({ createScoreStore: () => createScoreStore({ storage }) });
  pressStart(fixture);
  // Hold the right arrow: the ship rides the bank-clamped limit and meets the
  // first obstacle group head-on.
  steer(fixture, 'ArrowRight');
  const crashed = simulateUntil(fixture, () => fixture.app.game.getState() === GameState.GameOver);
  equal(crashed, true, 'bank-hugging run must end on an obstacle collision');
  const names = fixture.audioStub.events.map((call) => call.event);
  equal(names.indexOf('collision') >= 0, true, 'collision audio event fired');
  equal(names.indexOf('game-over') >= 0, true, 'game-over voice event fired');
  equal(fixture.app.game.getState(), GameState.GameOver);
  equal(fixture.documentNode.nodes['#game-over-panel'].hidden, false);
  const distance = fixture.app.getDistanceMeters();
  assert(distance > fixture.app.course.getPlan().fairStartEndMeters, 'crash must happen past the fair start');
  assert(distance < fixture.app.course.getPlan().lengthMeters, 'crash must happen before course end');
});

test('game over shows initials and records exactly one normalized entry', () => {
  const storage = createMemoryStorage();
  const fixture = startApp({ createScoreStore: () => createScoreStore({ storage }) });
  pressStart(fixture);
  fixture.app.game.addScore(420);
  fixture.app.game.gameOver();
  equal(fixture.app.game.getState(), GameState.GameOver);
  equal(fixture.documentNode.nodes['#game-over-panel'].hidden, false);
  equal(fixture.documentNode.nodes['#final-score'].textContent, 'Score: 420');
  const names = fixture.audioStub.events.map((call) => call.event);
  equal(names.indexOf('game-over') >= 0, true);
  // Nothing is persisted before the initials form is submitted.
  equal(createScoreStore({ storage }).list().length, 0, 'no entry before initials saved');
  fixture.documentNode.nodes['#initials-input'].value = 'abc';
  fixture.documentNode.nodes['#initials-form'].dispatch('submit');
  const table = createScoreStore({ storage }).list();
  equal(table.length, 1, 'exactly one entry after save');
  equal(table[0].name, 'ABC');
  equal(table[0].score, 420);
  // Round 4 (plan step C): after the initials are entered the game-over panel
  // closes and the START SPLASH returns — the run must not restart straight
  // into gameplay. State stays GameOver until the next Start press.
  equal(fixture.app.game.getState(), GameState.GameOver, 'run stays ended after initials');
  equal(fixture.documentNode.nodes['#game-over-panel'].hidden, true, 'game-over panel closes');
  equal(fixture.documentNode.nodes['#start-overlay'].hidden, false, 'start splash returns');
  const distanceAtSplash = fixture.app.getDistanceMeters();
  fixture.app.step(0.1);
  fixture.app.step(0.1);
  equal(fixture.app.getDistanceMeters(), distanceAtSplash, 'nothing advances while the splash is up');
});

test('restart without initials records one default entry and returns to the splash', () => {
  const storage = createMemoryStorage();
  const fixture = startApp({ createScoreStore: () => createScoreStore({ storage }) });
  pressStart(fixture);
  fixture.app.game.addScore(420);
  fixture.app.game.gameOver();
  // Play-again via the same path a browser uses: submit the initials form with
  // empty input (the play-again button is type=submit, so it submits too).
  // Round 4: this records the default name and lands on the START SPLASH.
  fixture.documentNode.nodes['#initials-form'].dispatch('submit');
  const table = createScoreStore({ storage }).list();
  equal(table.length, 1, 'one default entry after unsaved restart');
  equal(table[0].score, 420);
  equal(table[0].name, 'RUNNER 1');
  equal(fixture.app.game.getState(), GameState.GameOver, 'still ended until Start is pressed');
  equal(fixture.documentNode.nodes['#game-over-panel'].hidden, true, 'game-over panel closes');
  equal(fixture.documentNode.nodes['#start-overlay'].hidden, false, 'start splash returns');
  // The Start button at the returned splash begins the next run cleanly.
  pressStart(fixture);
  equal(fixture.app.game.getState(), GameState.Running, 'Start at the splash begins a run');
  equal(fixture.documentNode.nodes['#start-overlay'].hidden, true, 'splash dismissed');
  equal(fixture.app.getDistanceMeters(), 0, 'distance reset on restart');
  equal(fixture.app.game.getScore(), 0, 'score reset on restart');
  equal(fixture.app.game.getLevel(), 1, 'level reset on restart');
  equal(fixture.app.course.group.position.z, 0, 'course scroll reset on restart');
  equal(createScoreStore({ storage }).list().length, 1, 'no duplicate entry from the splash round-trip');
});

test('levels 2-9 fire in play and each has a committed voice line', () => {
  const fixture = startApp({ courseLengthMeters: 3500 });
  pressStart(fixture);
  // The level voice set covers 1-9 and levels advance every 250 m, so level
  // 9 fires at 2 km. The 60 fps gap-following bot threads the harder
  // round-4 course that far (it completes the full 3500 m).
  const reached = simulateGapBotUntil(fixture, () => fixture.app.game.getLevel() >= 9);
  equal(reached, true, 'level 9 reached within a 2 km run');
  const levelCalls = fixture.audioStub.events
    .filter((call) => call.event === 'level')
    .map((call) => call.payload.level);
  for (let level = 2; level <= 9; level += 1) {
    equal(levelCalls.indexOf(level) >= 0, true, `level ${level} voice event fired`);
  }
  equal(resolveVoiceEvent('level', { level: 9 }), 'level-9', 'level 9 has a committed voice line');
});

test('kilometer voice events fire at 1, 2, and 3 km', () => {
  // Round 4 retired the "bot reaches 3 km" gate: the harder calibrated course
  // may kill a bot before then. The kilometre voice events are app distance
  // logic, so they are driven on a CLEAN course stub (same real plan and
  // speed ramp, no obstacles in the way).
  const fixture = startApp({ courseLengthMeters: 3500, clean: true });
  pressStart(fixture);
  for (let i = 0; i < 400000 && fixture.app.getDistanceMeters() < 3000; i += 1) {
    if (fixture.app.game.getState() !== GameState.Running) break;
    fixture.app.step(1 / 60);
  }
  equal(fixture.app.getDistanceMeters() >= 3000, true, 'run reaches 3 km on a clean course');
  const kmCalls = fixture.audioStub.events
    .filter((call) => call.event === 'kilometer')
    .map((call) => call.payload.kilometer);
  equal(kmCalls.join(','), '1,2,3', 'kilometer events in order');
});

test('the 60 fps gap-follower completes the full 3500 m round-4 course', () => {
  const fixture = startApp({ courseLengthMeters: 3500 });
  pressStart(fixture);
  const plan = fixture.app.course.getPlan();
  const finished = simulateGapBotUntil(
    fixture,
    () => fixture.app.getCourseCompleted() === true
      || fixture.app.game.getState() === GameState.GameOver,
    { maxSteps: 500000 }
  );
  assert(finished, 'bot run ended');
  equal(fixture.app.getCourseCompleted(), true, 'bot completed the 3500 m course');
  assert(fixture.app.getDistanceMeters() >= plan.lengthMeters - 1,
    `bot reached ${fixture.app.getDistanceMeters()} of ${plan.lengthMeters} m`);
});

test('coarse 0.1 s bot result is reported, never gated (retired contract)', () => {
  // The old coarse bot (0.1 s steps, fixed 0.75 m deadband) is no longer a
  // gate: on the harder calibration it is expected to die well before 3 km.
  // It is only reported so a regression in the difficulty curve stays visible.
  const fixture = startApp({ courseLengthMeters: 3500 });
  pressStart(fixture);
  const reached = simulateCoarseBotUntil(
    fixture,
    () => fixture.app.getDistanceMeters() >= 3500
  );
  console.log(`INFO coarse 0.1 s bot: reached ${fixture.app.getDistanceMeters().toFixed(1)} m ` +
    `(${fixture.app.getCourseCompleted() ? 'completed' : 'ended: ' + fixture.app.game.getState()})`);
  assert(reached === true || reached === false, 'coarse bot run terminated');
});

test('mute button reflects persisted mute state at startup', () => {
  const audioStub = createAudioStub();
  audioStub.muted = true; // persisted mute state as the audio module would load it
  const fixture = startApp({ audio: audioStub });
  // R3 #7: the circular button keeps its SVG icon; the sound state lives in
  // the accessible label and tooltip, never in textContent.
  equal(fixture.documentNode.nodes['#mute-button'].textContent, '', 'textContent never touches the icon button');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('title'), 'Sound: off');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-label'), 'Sound: off');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-pressed'), 'true');
});

test('mute toggle updates button label and persists through audio module', () => {
  const fixture = startApp();
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('title'), 'Sound: on');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-label'), 'Sound: on');
  fixture.documentNode.nodes['#mute-button'].dispatch('click');
  equal(fixture.documentNode.nodes['#mute-button'].textContent, '', 'textContent untouched by the toggle');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('title'), 'Sound: off');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-label'), 'Sound: off');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-pressed'), 'true');
  fixture.documentNode.nodes['#mute-button'].dispatch('click');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('title'), 'Sound: on');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-pressed'), 'false');
});

test('course fair-start zone has no obstacles and ramps to 2 km', () => {
  const plan = generateCoursePlan({ lengthMeters: 2500 });
  const startDensity = measureDensity(plan, 0, 250);
  const farDensity = measureDensity(plan, 2000, 2200);
  const report = verifyCourseFairness(plan);
  equal(report.ok, true, 'fairness report');
  equal(startDensity, 0, 'fair-start groups per 100m');
  assert(farDensity > 1.5, 'far course has materially more obstacles');
});

test('voice mappings remain state-correct for all required event classes', () => {
  equal(resolveVoiceEvent('start'), 'start');
  equal(resolveVoiceEvent('level', { level: 9 }), 'level-9');
  equal(resolveVoiceEvent('kilometer', { kilometer: 3 }), 'kilometer-3');
  equal(eventAllowedInState('game-over', GameState.GameOver), true);
  equal(eventAllowedInState('game-over', GameState.Running), false);
  equal(eventAllowedInState('level', GameState.Running), true);
});

const failures = results.filter((result) => !result.ok);
for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.ok ? '' : `: ${result.error}`}`);
}
console.log(`${results.length - failures.length}/${results.length} integration tests passed`);
if (failures.length) throw new Error(`${failures.length} integration test(s) failed`);