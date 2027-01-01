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
var courseModule = loadModule('src/course.js', ['createCourse', 'generateCoursePlan', 'measureDensity', 'verifyCourseFairness']);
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
    '#play-again': node('button'), '#mute-button': node('button')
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
    constructor() { this.children = []; this.position = new Vector3(); this.rotation = new Vector3(); this.userData = {}; }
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
    dispose() {}
  };
}

function createCourseStub() {
  const plan = generateCoursePlan({ lengthMeters: 2500 });
  const group = new (function GroupStub() { this.children = []; this.add = function () {}; })();
  return {
    group,
    getPlan() { return plan; },
    getGapAt() { return { centreX: 0, width: 9 }; },
    getGates() { return plan.gates; },
    getFairStartZone() { return { startMeters: 0, endMeters: plan.fairStartEndMeters }; },
    getFairnessReport() { return verifyCourseFairness(plan); },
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
    createCourse: () => createCourseStub(),
    createAudio: () => audioStub,
    createScoreStore: (options && options.createScoreStore) || (() => createScoreStore({ storage: createMemoryStorage() }))
  });
  return { app, documentNode, windowNode, audioStub };
}

test('composition root loads audio and starts the run', () => {
  const fixture = startApp();
  equal(fixture.audioStub.loaded, 1, 'voice manifest load requested');
  equal(fixture.audioStub.unlockCalls, 1, 'autoplay unlock wired');
  equal(fixture.app.game.getState(), GameState.Running);
  equal(fixture.documentNode.nodes['#status'].textContent.indexOf('Level 1') === 0, true);
});

test('start lifecycle emits state-correct audio events', () => {
  const fixture = startApp();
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
  fixture.app.game.addScore(250);
  equal(fixture.documentNode.nodes['#score-panel'].getAttribute('data-score'), '250');
  equal(fixture.documentNode.nodes['#score-list'].children.length > 0, true);
});

test('game over shows initials and records normalized entry', () => {
  const storage = createMemoryStorage();
  const fixture = startApp({ createScoreStore: () => createScoreStore({ storage }) });
  fixture.app.game.addScore(420);
  fixture.app.game.gameOver();
  equal(fixture.app.game.getState(), GameState.GameOver);
  equal(fixture.documentNode.nodes['#game-over-panel'].hidden, false);
  equal(fixture.documentNode.nodes['#final-score'].textContent, 'Score: 420');
  const names = fixture.audioStub.events.map((call) => call.event);
  equal(names.indexOf('game-over') >= 0, true);
  equal(names.indexOf('new-high-score') >= 0, true);
  fixture.documentNode.nodes['#initials-input'].value = 'abc';
  fixture.documentNode.nodes['#initials-form'].dispatch('submit');
  const table = createScoreStore({ storage }).list();
  equal(table[0].name, 'ABC');
  equal(table[0].score, 420);
});

test('mute toggle updates button and persists through audio module', () => {
  const fixture = startApp();
  fixture.documentNode.nodes['#mute-button'].dispatch('click');
  equal(fixture.documentNode.nodes['#mute-button'].textContent, 'Sound: off');
  equal(fixture.documentNode.nodes['#mute-button'].getAttribute('aria-pressed'), 'true');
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