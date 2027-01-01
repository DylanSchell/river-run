#!/usr/bin/env osascript -l JavaScript
// Round-3 evidence runner: gates the 9 visual/mechanics issues headlessly.
//
// Run from the repository root:
//   osascript -l JavaScript test/r3-evidence.run.js
//
// Output:
//   test/evidence/r3/results.json   per-issue metrics + PASS/FAIL verdicts
//   test/evidence/r3/captures/      headless Chrome frame captures (when
//                                   Google Chrome is installed and a port is
//                                   free; skipped gracefully otherwise)
//   stdout                          per-issue PASS/FAIL table (issues 1-9)
//
// The runner never mutates game state: it loads the same modules through the
// same strip-module-syntax + new Function seam as the canonical checks, and
// every simulation runs on its own fixture. The five canonical checks stay
// untouched. Issues that need rendered pixels are ALSO posed as deterministic
// frame captures (see test/qa-harness/r3-pages.py) so the Chief of Staff can
// gate the real frames; the numeric verdicts here are the machine gate.
//
// Exit status: 0 when every issue passes (captures skipped still count as
// passing the machine gate), 1 on any FAIL.

ObjC.import('Foundation');
ObjC.import('AppKit');

// ---------------------------------------------------------------------------
// Small infrastructure
// ---------------------------------------------------------------------------

function sourceText(path) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null).js;
  if (text === null) throw new Error(`Could not read ${path}`);
  return text;
}

function writeTextFile(path, text) {
  const ok = $.NSString.alloc.initWithString(String(text))
    .writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null);
  if (!ok) throw new Error(`Could not write ${path}`);
}

function mkdirRecursive(path) {
  $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
    path, true, $(), null
  );
}

function ensureDir(path) {
  const exists = $.NSFileManager.defaultManager.fileExistsAtPath(path);
  if (!exists) mkdirRecursive(path);
}

function removePath(path) {
  if ($.NSFileManager.defaultManager.fileExistsAtPath(path)) {
    $.NSFileManager.defaultManager.removeItemAtPathError(path, null);
  }
}

function runTask(launchPath, args) {
  const task = $.NSTask.alloc.init;
  task.setLaunchPath(launchPath);
  task.setArguments(args);
  const pipe = $.NSPipe.pipe;
  task.setStandardOutput(pipe);
  task.setStandardError(pipe);
  task.launch;
  task.waitUntilExit;
  const data = pipe.fileHandleForReading.readDataToEndOfFile;
  const text = data.length > 0
    ? $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js
    : '';
  return { status: task.terminationStatus, output: text || '' };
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

// ---------------------------------------------------------------------------
// Module loading (same seam as test/integration.run.js)
// ---------------------------------------------------------------------------

const courseModule = loadModule('src/course.js', [
  'DEFAULT_SEED', 'createCourse', 'generateCoursePlan', 'guaranteedGapAt',
  'verifyCourseFairness'
]);
const gameStateModule = loadModule('src/main.js', ['GameState', 'createGame']);
const appModule = loadModule('src/app.js', ['start']);
const scoresModule = loadModule('src/scores.js', ['createScoreStore', 'gameOverSummary']);

const GameState = gameStateModule.GameState;
// Top-level bindings for the compiled app.js body (free identifier lookup).
var createGame = gameStateModule.createGame;
var gameOverSummary = scoresModule.gameOverSummary;
const createCourse = courseModule.createCourse;
const generateCoursePlan = courseModule.generateCoursePlan;
const verifyCourseFairness = courseModule.verifyCourseFairness;
const start = appModule.start;
const createScoreStore = scoresModule.createScoreStore;
const DEFAULT_SEED = courseModule.DEFAULT_SEED;

// ---------------------------------------------------------------------------
// Harness fixtures (mirrors test/integration.run.js; the seam under test is
// the composition root's `start(options)` injection, which is exactly what
// makes headless verification possible).
// ---------------------------------------------------------------------------

function createMemoryStorage(initial) {
  const data = Object.assign(Object.create(null), initial || {});
  return {
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; },
    dump() { return Object.assign(Object.create(null), data); }
  };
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
  let textValue = '';
  Object.defineProperty(element, 'textContent', {
    get() { return textValue; },
    set(value) {
      textValue = String(value);
      // Match the real DOM: assigning textContent removes every child.
      element.children.length = 0;
      element.firstChild = null;
    }
  });
  return element;
}

function createDom() {
  const nodes = {
    '#scene': node('canvas'), '#status': node('p'), '#hud': node('aside'),
    '#score-panel': node('aside'), '#score-list': node('ol'),
    '#game-over-panel': node('section'), '#final-score': node('p'),
    '#initials-form': node('form'), '#initials-input': node('input'),
    '#play-again': node('button'), '#mute-button': node('button'),
    // Start-screen fixtures: present so a fixed build's wiring can be
    // actuated in-process. Their PRESENCE in this fixture is not itself a
    // gate — issue 6 reads index.html for the shipped markup.
    '#start-screen': node('section'), '#start-button': node('button')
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

/**
 * THREE stub. Geometry classes keep a class name and (for PlaneGeometry) the
 * constructor segment counts, because issue 5's wake gate distinguishes a
 * static scaled quad from a segmented history ribbon by exactly those facts.
 * Materials keep their options (color/uniforms) for colour/draw-order gates.
 */
function createThreeStub() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    copy(value) { this.x = value.x; this.y = value.y; this.z = value.z; return this; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(value) { this.x = value; this.y = value; this.z = value; return this; }
    multiplyScalar(value) { this.x *= value; this.y *= value; this.z *= value; return this; }
    addScaledVector(value, scale) {
      this.x += value.x * scale; this.y += value.y * scale; this.z += value.z * scale;
      return this;
    }
    clone() { return new Vector3(this.x, this.y, this.z); }
  }
  class Clock {
    constructor() { this.elapsedTime = 0; }
    getDelta() { this.elapsedTime += 0.1; return 0.1; }
  }
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.rotation = new Vector3(); this.scale = new Vector3(1, 1, 1); this.userData = {}; }
    add(...items) { this.children.push(...items); return this; }
    traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); }
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) { super(); this.isMesh = true; this.geometry = geometry; this.material = material; }
  }
  class BufferGeometry {
    constructor() { this.attributes = {}; }
    setIndex(index) { this.index = index; }
    setAttribute(name, attribute) { this.attributes[name] = attribute; }
    computeVertexNormals() {}
    computeBoundingSphere() {}
    // Geometry transform helpers (three.js mutates the position attribute;
    // the stub only needs to exist so module code runs headlessly).
    scale() { return this; }
    rotateX() { return this; }
    rotateY() { return this; }
    rotateZ() { return this; }
    translate() { return this; }
    dispose() {}
  }
  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; }
  }
  class Material { dispose() {} }
  class MeshStandardMaterial extends Material {
    constructor(options) { super(); Object.assign(this, options || {}); this.colorHex = options && Number.isFinite(options.color) ? options.color : null; }
  }
  class MeshBasicMaterial extends Material {
    constructor(options) { super(); Object.assign(this, options || {}); this.colorHex = options && Number.isFinite(options.color) ? options.color : null; }
  }
  class ShaderMaterial extends Material {
    constructor(options) { super(); Object.assign(this, options || {}); this.uniforms = (options && options.uniforms) || {}; }
  }
  function planeGeometryFactory(w, h, ws, hs) {
    return class PlaneGeometry extends BufferGeometry {
      constructor() {
        super();
        this.widthSegments = ws === undefined ? 1 : ws;
        this.heightSegments = hs === undefined ? 1 : hs;
        this.width = w;
        this.height = h;
      }
    };
  }
  class BoxGeometry extends BufferGeometry {
    constructor(w = 1, h = 1, d = 1) { super(); this.width = w; this.height = h; this.depth = d; }
  }
  class SphereGeometry extends BufferGeometry {
    constructor(radius = 1) { super(); this.radius = radius; }
  }
  class DodecahedronGeometry extends BufferGeometry {
    constructor(radius = 1) { super(); this.radius = radius; }
  }
  class CylinderGeometry extends BufferGeometry {
    constructor(rTop = 1, rBottom = 1, height = 1) {
      super();
      this.radiusTop = rTop; this.radiusBottom = rBottom; this.height = height;
    }
    rotateX() { return this; }
    rotateY() { return this; }
    translate() { return this; }
  }
  class TorusGeometry extends BufferGeometry {
    constructor(radius = 1) { super(); this.radius = radius; }
  }
  class RingGeometry extends BufferGeometry {
    constructor(inner = 0.5, outer = 1) { super(); this.innerRadius = inner; this.outerRadius = outer; }
  }
  class CircleGeometry extends BufferGeometry {
    constructor(radius = 1) { super(); this.radius = radius; }
  }
  class ConeGeometry extends BufferGeometry {
    constructor(radius = 1, height = 1) { super(); this.radius = radius; this.height = height; }
  }
  class ExtrudeGeometry extends BufferGeometry { rotateX() { return this; } rotateY() { return this; } translate() { return this; } }
  class Shape { moveTo() { return this; } bezierCurveTo() { return this; } lineTo() { return this; } }
  class Color {
    constructor(value) { this.value = value === undefined ? 0xffffff : value; }
    getHex() { return this.value; }
  }
  class Camera extends Object3D {}
  class Light extends Object3D {}
  class DirectionalLight extends Light {
    constructor(color, intensity) { super(); this.color = color; this.intensity = intensity; this.target = new Object3D(); this.shadow = { mapSize: {}, camera: {}, bias: 0 }; }
  }
  class HemisphereLight extends Light {
    constructor(sky, ground, intensity) { super(); this.skyColor = sky; this.groundColor = ground; this.intensity = intensity; }
  }
  const renderer = { renderCount: 0, render() { this.renderCount += 1; }, domElement: { style: {} } };
  return {
    Vector3, Clock, Object3D, Scene, Group, Mesh, BufferGeometry, BufferAttribute,
    Material, MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial,
    PlaneGeometry: planeGeometryFactory(1, 1, 1, 1),
    BoxGeometry, SphereGeometry, DodecahedronGeometry, CylinderGeometry,
    TorusGeometry, RingGeometry, CircleGeometry, ConeGeometry,
    ExtrudeGeometry, Shape, Color, Camera, Light, DirectionalLight, HemisphereLight,
    DoubleSide: 2, BackSide: 1, PCFSoftShadowMap: 2,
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

function createCourseStub(lengthMeters, seed) {
  const plan = generateCoursePlan(
    Number.isFinite(seed) ? { lengthMeters: lengthMeters || 2500, seed } : { lengthMeters: lengthMeters || 2500 }
  );
  const group = new (function GroupStub() {
    this.children = [];
    this.position = { x: 0, y: 0, z: 0 };
    this.add = function () {};
  })();
  return {
    group,
    getPlan() { return plan; },
    getGapAt(distanceMeters) { return courseModule.guaranteedGapAt(plan, distanceMeters); },
    getGates() { return plan.gates; },
    getFairStartZone() { return { startMeters: 0, endMeters: plan.fairStartEndMeters }; },
    getFairnessReport() { return verifyCourseFairness(plan); },
    update() {},
    dispose() {}
  };
}

// app.js references the REAL createGame (its own module-scope binding) inside
// start(), so every app fixture must inject it explicitly — the same way
// test/integration.run.js loads main.js alongside app.js.
function startApp(options) {
  const runtime = options || {};
  if (!runtime.createGame) runtime.createGame = gameStateModule.createGame;
  const injectedCreateGame = runtime.createGame;
  const documentNode = runtime.document || createDom();
  const windowNode = { riverRun: null };
  const audioStub = runtime.audio || createAudioStub();
  const three = runtime.THREE || createThreeStub();
  const app = start({
    THREE: three,
    document: documentNode,
    window: windowNode,
    createGame: injectedCreateGame,
    createScene: () => ({
      scene: new three.Scene(),
      camera: new three.Camera(),
      renderer: { render() {} },
      update() {},
      setFollowTarget() {}
    }),
    createWater: () => ({ mesh: new three.Mesh(), update() {}, dispose() {} }),
    createShip: () => ({ group: new three.Group(), update() {}, dispose() {} }),
    createCourse: () => createCourseStub(runtime.courseLengthMeters, runtime.courseSeed),
    createAudio: () => audioStub,
    createScoreStore: runtime.createScoreStore || (() => createScoreStore({ storage: createMemoryStorage() }))
  });
  return { app, documentNode, windowNode, audioStub, three };
}

function simulateUntil(fixture, predicate, maxSteps = 60000) {
  for (let i = 0; i < maxSteps; i += 1) {
    if (predicate()) return true;
    fixture.app.step(0.1);
  }
  return predicate();
}

function steer(fixture, key) {
  fixture.documentNode.dispatch('keydown', { key, target: { tagName: 'BODY' }, preventDefault() {} });
}

function releaseKey(fixture, key) {
  fixture.documentNode.dispatch('keyup', { key, target: { tagName: 'BODY' } });
}

// Gap-following bot (identical shape to test/integration.run.js): targets the
// guaranteed gap of the next obstacle group within a 60 m lookahead.
function simulateBotUntil(fixture, predicate, maxSteps = 60000) {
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
    const shipDistance = fixture.app.getDistanceMeters() + 6;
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
    if (delta > 0.75) setDirection(1);
    else if (delta < -0.75) setDirection(-1);
    else setDirection(0);
    fixture.app.step(0.1);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Result bookkeeping
// ---------------------------------------------------------------------------

const issues = {};
function check(issueNumber, title) {
  const entry = {
    issue: issueNumber,
    title,
    checks: [],
    pass: null,
    status: 'PENDING',
    error: null,
    note(text) {
      entry.checks.push({ name: text, ok: true, detail: null, informational: true });
    }
  };
  issues[issueNumber] = entry;
  return entry;
}

function finishIssue(entry) {
  const verdicts = entry.checks.filter((check_) => !check_.informational);
  entry.pass = verdicts.length > 0 && verdicts.every((check_) => check_.ok);
  entry.status = entry.pass ? 'PASS' : 'FAIL';
}

// ---------------------------------------------------------------------------
// Issue 1 — speed ramp over distance (Dylan-approved gameplay exception)
// ---------------------------------------------------------------------------

function issue1SpeedRamp() {
  const entry = check(1, 'speed ramp: base speed raised and speed grows with distance');
  try {
    // Baseline run (default throttle 0.65): distance advances every frame.
    const baseline = startApp();
    const baselineStart = baseline.app.getDistanceMeters();
    baseline.app.step(0.1);
    const baselinePerSecond = (baseline.app.getDistanceMeters() - baselineStart) / 0.1;
    entry.checks.push({
      name: 'baseline scroll rate measured',
      ok: true,
      informational: true,
      detail: { metersPerSecond: baselinePerSecond }
    });

    // Fixed-step samples of the scroll rate across a full 2500 m run. The
    // app clamps delta to <= 0.1 s inside frame(), so 0.1 s steps give an
    // exact per-frame scroll measurement.
    const fixture = startApp({ courseLengthMeters: 2600 });
    const samples = [];
    let crashed = false;
    let steps = 0;
    const maxSteps = 40000;
    while (steps < maxSteps) {
      if (fixture.app.game.getState() !== GameState.Running) { crashed = true; break; }
      const before = fixture.app.getDistanceMeters();
      fixture.app.step(0.1);
      const after = fixture.app.getDistanceMeters();
      const rate = (after - before) / 0.1;
      if (rate > 0) samples.push({ distance: after, rate });
      steps += 1;
    }
    entry.checks.push({
      name: 'run completed or ended in collision',
      ok: true,
      informational: true,
      detail: { steps, crashed, samples: samples.length }
    });
    if (samples.length < 2) {
      entry.checks.push({ name: 'enough speed samples', ok: false, detail: `only ${samples.length}` });
      finishIssue(entry);
      return;
    }

    // Base speed: the earliest (lowest-distance) full-throttle-equivalent
    // sample. The bot-free default run holds the default throttle, so the
    // first sample IS the base scroll rate for this build.
    const baseRate = samples[0].rate;
    const lastRate = samples[samples.length - 1].rate;
    entry.checks.push({
      name: 'base speed raised above the flat 8 m/s of main',
      ok: baseRate > 8.0 + 1e-6,
      detail: { baseMetersPerSecond: baseRate }
    });
    entry.checks.push({
      name: 'speed ramps upward over distance',
      ok: lastRate > baseRate * 1.05,
      detail: { firstRate: baseRate, lastRate, lastDistance: samples[samples.length - 1].distance }
    });
    // Monotone-ish ramp: late-window mean must exceed early-window mean.
    const earlyMean = samples.slice(0, Math.max(1, Math.floor(samples.length * 0.2)))
      .reduce((sum, s) => sum + s.rate, 0) / Math.max(1, Math.floor(samples.length * 0.2));
    const lateMean = samples.slice(-Math.max(1, Math.floor(samples.length * 0.2)))
      .reduce((sum, s) => sum + s.rate, 0) / Math.max(1, Math.floor(samples.length * 0.2));
    entry.checks.push({
      name: 'late-window mean speed exceeds early-window mean',
      ok: lateMean > earlyMean * 1.05,
      detail: { earlyMean, lateMean }
    });
    // Sanity: the ramp stays inside a playable band (reference ends ~10.4;
    // allow generous headroom but reject runaway speeds).
    entry.checks.push({
      name: 'ramp stays within a playable band (<= 20 m/s)',
      ok: lastRate <= 20,
      detail: { lastRate }
    });
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 2 — red+green buoy pairs flanking each gate (visual pairing only)
// ---------------------------------------------------------------------------

// Collect the RENDERED buoy colours flanking each gate. The gate is about the
// painted world, so we read the actual buoy meshes the course builds (each
// carries userData.obstacle = the plan item) and map their body material to
// the red/green paint. This is independent of the plan's internal kind naming:
// what matters is that a rider sees BOTH a red and a green buoy at every gate.
function buoyColoursAtGate(course, tolerance = 8) {
  const plan = course.getPlan();
  // Map material -> colour family once, from the buoy materials the course
  // exposes via its obstacle meshes.
  const buoys = [];
  course.group.traverse((obj) => {
    if (obj.userData && obj.userData.obstacle) buoys.push(obj);
  });
  function colourFamily(material) {
    const hex = material && material.colorHex;
    if (!Number.isFinite(hex)) return null;
    // The course paints rock-slot buoys signal-red and log-slot buoys
    // signal-green (OBSTACLE_COLORS). Classify by which channel dominates.
    const r = (hex >> 16) & 0xff;
    const g = (hex >> 8) & 0xff;
    const b = hex & 0xff;
    if (r >= 120 && g < r * 0.6 && b < r * 0.6) return 'red';
    if (g >= 120 && r < g * 0.6 && b < g * 0.7) return 'green';
    return null;
  }
  const gateReports = [];
  for (const gate of plan.gates) {
    const colours = new Set();
    let nearby = 0;
    for (const buoy of buoys) {
      const distance = -buoy.position.z;
      if (Math.abs(distance - gate.distance) > tolerance) continue;
      nearby += 1;
      // The buoy Group holds body + cap + ring; the BODY is the large sphere.
      let family = null;
      const children = buoy.children || [];
      for (const part of children) {
        if (part.isMesh && part.geometry && part.geometry.radius !== undefined) {
          family = colourFamily(part.material);
          if (family) break;
        }
      }
      if (family) colours.add(family);
    }
    gateReports.push({
      distance: gate.distance,
      buoysNearGate: nearby,
      colours: Array.from(colours).sort()
    });
  }
  return gateReports;
}

function issue2BuoyPairs() {
  const entry = check(2, 'buoy pairs: every gate flanked by BOTH red and green buoys');
  try {
    // Build the REAL course (real createCourse) so we read the actual buoy
    // meshes, not the plan's internal kind labels.
    const three = createThreeStub();
    const course = createCourse(three, {});
    const reports = buoyColoursAtGate(course);
    let gatesWithBuoys = 0;
    let gatesWithPair = 0;
    for (const report of reports) {
      if (report.buoysNearGate > 0) gatesWithBuoys += 1;
      if (report.colours.indexOf('red') >= 0 && report.colours.indexOf('green') >= 0) gatesWithPair += 1;
    }
    entry.checks.push({
      name: 'all gates inspected',
      ok: reports.length >= 4,
      detail: { gates: reports.length }
    });
    entry.checks.push({
      name: 'buoy meshes exist at the gates',
      ok: gatesWithBuoys > 0,
      detail: { gatesWithBuoys, reports }
    });
    entry.checks.push({
      name: 'every gate with buoys shows BOTH a red and a green buoy',
      ok: gatesWithBuoys === gatesWithPair && gatesWithBuoys > 0,
      detail: { gatesWithBuoys, gatesWithPair, reports }
    });
    // Deterministic across seeds: the pairing is a property of the generator,
    // not of one roll.
    let allSeedsPaired = true;
    let seedsChecked = 0;
    const seedFailures = [];
    for (let seed = 1; seed <= 5; seed += 1) {
      const seedCourse = createCourse(createThreeStub(), { plan: generateCoursePlan({ seed }) });
      const seedReports = buoyColoursAtGate(seedCourse);
      seedsChecked += 1;
      for (const report of seedReports) {
        if (report.buoysNearGate > 0 &&
            !(report.colours.indexOf('red') >= 0 && report.colours.indexOf('green') >= 0)) {
          allSeedsPaired = false;
          seedFailures.push({ seed, distance: report.distance, colours: report.colours });
        }
      }
    }
    entry.checks.push({
      name: 'pairing holds across 5 seeds',
      ok: allSeedsPaired,
      detail: { seedsChecked, failures: seedFailures.slice(0, 5) }
    });
    entry.note('rendered gate frames: test/evidence/r3/captures/gate-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 3 — swirls follow terrain elevation (contour bands, not random rings)
//
// Headless gate: the contour construction must derive from an elevation /
// heightfield signal rather than a fixed-radius random torus ladder. This is
// a source-level structural check (the numeric geometry lives in course.js);
// the rendered contour frames are captured by r3-pages.py for the frame gate.
// ---------------------------------------------------------------------------

function issue3ContourBands() {
  const entry = check(3, 'swirls/contours trace terrain elevation, not random concentric tori');
  try {
    const source = sourceText('src/course.js');
    // The v2 failure mode (still on the base) is a ladder of fixed-radius
    // concentric TorusGeometry rings stacked by a random `nest` factor with
    // no terrain input. The fix replaces that with elevation-following
    // contour bands built from a height/elevation signal. Gate on the
    // ABSENCE of the old ladder plus the PRESENCE of an elevation-derived
    // contour construction.
    const randomNestLadder = /nest\s*\+=\s*0\.45/.test(source);
    entry.checks.push({
      name: 'no bare random-nest torus ring ladder remains',
      ok: !randomNestLadder,
      detail: randomNestLadder ? 'found the `nest += 0.45` random ring ladder' : null
    });
    // Elevation-following fingerprint: contour construction must sample a
    // height/elevation/rise field. Accept either a named heightfield helper
    // or contour geometry whose radius/position derives from a height value.
    const hasElevationSignal = /(heightField|heightfield|elevationAt|terrainHeight|heightAt|rRise|riseAt)\s*\(/i.test(source)
      || (/contour/i.test(source) && /height|elevat|rise/i.test(source));
    entry.checks.push({
      name: 'contour construction pairs with an elevation/height signal',
      ok: hasElevationSignal,
      detail: null
    });
    entry.note('rendered contour frames: test/evidence/r3/captures/contour-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 4 — no trees on water at bends (ONE centreline source)
// ---------------------------------------------------------------------------

function issue4TreesOffWater() {
  const entry = check(4, 'no tree/prop lands on water, including through the bends');
  try {
    // Build the REAL water ribbon and the REAL course with the SAME THREE
    // stub. The water ribbon's painted vertices ARE the waterline: its edge
    // columns sit exactly at visualCentreAt(distance) +/- visualHalfWidth.
    // Using them as ground truth removes any dependence on a hand-copied
    // centreline (the brittle approach this gate replaces).
    const three = createThreeStub();
    const waterModule = loadModule('src/water.js', ['createWater']);
    const plan = generateCoursePlan({});
    // The app injects visualCentreAt + a 16 m visual half-width; replicate the
    // composition by injecting the SAME values course.js/water.js default to.
    const course = createCourse(three, {});
    // Replicate app.js's composition EXACTLY: the visual meander line and
    // the 16 m visual half-width are shared by the ribbon and the banks, so
    // the painted waterline this gate samples IS the painted waterline the
    // props must avoid. (Building the water standalone with only the plan's
    // centreline would paint a different, narrower river and mis-flag trees.)
    const visualCentreAt = (distance) => {
      const bendPhase = 0.9;
      const base = plan.centrelineAt(Math.max(0, distance)) * 1.6;
      const swell = Math.sin((distance / 175) * Math.PI * 2 + bendPhase * 1.31);
      const slowSwell = Math.sin((distance / (175 * 2.6)) * Math.PI * 2 + bendPhase * 0.7);
      const meander = Math.max(-9, Math.min(9, swell * 11 + slowSwell * 4.2));
      return base + meander;
    };
    const water = waterModule.createWater(three, {
      centrelineAt: (distance) => plan.centrelineAt(distance),
      planHalfWidthMeters: plan.channelHalfWidthMeters,
      visualCentreAt,
      visualChannelHalfWidthMeters: 16
    });

    // Sample the painted waterline from the ribbon's own geometry: for each
    // row, the leftmost and rightmost vertex x are the channel edges at that
    // z. Build a z -> [leftEdge, rightEdge] table.
    const ribbon = water.mesh;
    let ribbonMesh = null;
    ribbon.traverse((obj) => {
      if (obj.isMesh && obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position
          && obj.geometry.attributes.position.array.length > 1000) {
        ribbonMesh = obj; // the large swept ribbon, not the thin foam strips
      }
    });
    if (!ribbonMesh) {
      entry.checks.push({ name: 'water ribbon located', ok: false, detail: 'no large ribbon mesh' });
      finishIssue(entry);
      return;
    }
    const pos = ribbonMesh.geometry.attributes.position.array;
    const vertexCount = pos.length / 3;
    // Row-major grid: COLUMN_COUNT columns per station. Detect the column
    // count from the first repeated-z run; simpler: bucket by z into 1 m bins.
    const edgeByBin = new Map();
    for (let i = 0; i < vertexCount; i += 1) {
      const x = pos[i * 3];
      const z = pos[i * 3 + 2];
      const bin = Math.round(z);
      const prev = edgeByBin.get(bin);
      if (prev === undefined) edgeByBin.set(bin, { min: x, max: x });
      else {
        if (x < prev.min) prev.min = x;
        if (x > prev.max) prev.max = x;
      }
    }
    // z -> distance mapping for the water ribbon: the app scrolls the ribbon
    // so distance = courseScroll - z. At scroll 0 (course start) distance = -z.
    function waterlineAtDistance(distance) {
      const bin = Math.round(-distance);
      const edges = edgeByBin.get(bin);
      if (!edges) return null;
      return { centre: (edges.min + edges.max) / 2, halfWidth: (edges.max - edges.min) / 2 };
    }

    // Walk the course group. Classify every mesh; a PROP is a solid object
    // (tree sphere, house body/roof, dark rock/post, contact shadow excluded
    // because it is a flat decal). We EXCLUDE: buoys (userData.obstacle),
    // gates (userData.gate), the two swept bank fields (huge indexed
    // geometry), contour rings (sunk tori), contour strokes (thin rotated
    // cylinders), and contact shadows (flat CircleGeometry at y~0.32).
    let propMeshes = 0;
    let onWater = 0;
    let worst = { offset: Infinity, x: 0, z: 0 };
    const bendSamples = [];
    // Issue 4 is 'no TREES on water'. The scatter's trees are the white
    // sphere crowns/lobes/pebbles (SphereGeometry). Dark faceted bank rocks
    // (DodecahedronGeometry) and marker posts are bank decoration, not
    // trees, so they are counted separately and never fail the gate.
    let treeMeshes = 0;
    let rockDecorations = 0;
    course.group.traverse((obj) => {
      if (!obj.isMesh) return;
      const geometry = obj.geometry;
      if (obj.userData && (obj.userData.obstacle || obj.userData.gate)) return;
      // Swept bank fields: very large indexed position buffers.
      if (geometry.index !== undefined && geometry.attributes.position
          && geometry.attributes.position.array.length > 1000) return;
      // Contour rings: sunk tori.
      if (geometry.radius !== undefined && obj.position.y < 0.3) return;
      // Contour strokes: thin cylinders laid along z (rotated about y).
      if (geometry.radiusTop !== undefined && geometry.height !== undefined
          && Math.abs(obj.rotation.y) > 1e-9) return;
      // Contact shadows: flat circles lying on the snow.
      if (geometry.constructor && /Circle/i.test(geometry.constructor.name || '')
          && obj.position.y < 0.4) return;

      const distance = -obj.position.z;
      if (distance < -60 || distance > plan.lengthMeters + 120) return;
      const waterline = waterlineAtDistance(distance);
      if (!waterline) return;
      const geometryName = geometry.constructor ? geometry.constructor.name : '';
      const isTree = /Sphere/i.test(geometryName);
      const isRockDecor = /Dodecahedron|Cone/i.test(geometryName);
      if (isRockDecor) rockDecorations += 1;
      if (!isTree) return; // gate targets trees only
      treeMeshes += 1;
      propMeshes += 1;
      // Lateral offset of the prop's centre from the painted channel centre,
      // minus its own footprint radius. Inside the painted ribbon => on water.
      const radius = geometry.radius !== undefined
        ? geometry.radius * Math.max(obj.scale.x || 1, obj.scale.z || 1)
        : (geometry.width !== undefined ? Math.max(geometry.width, geometry.depth || 0) * Math.max(obj.scale.x || 1, obj.scale.z || 1) / 2 : 1);
      const offset = Math.abs(obj.position.x - waterline.centre);
      const clearance = offset - radius - waterline.halfWidth; // >0 means fully on the bank
      if (clearance <= 0) {
        onWater += 1;
        if (clearance < worst.offset) { worst.offset = clearance; worst.x = obj.position.x; worst.z = obj.position.z; }
      }
      // Bend focus sample.
      if (Math.abs(waterline.centre) > 8) bendSamples.push(Math.round(distance));
    });

    entry.checks.push({
      name: 'water ribbon waterline sampled',
      ok: edgeByBin.size > 100,
      detail: { bins: edgeByBin.size }
    });
    entry.checks.push({
      name: 'prop meshes inspected',
      ok: propMeshes > 200,
      detail: { propMeshes }
    });
    entry.checks.push({
      name: 'no tree mesh lands on the painted channel',
      ok: onWater === 0,
      detail: {
        treeMeshes,
        rockDecorationsExcluded: rockDecorations,
        onWater,
        worstClearance: worst.offset === Infinity ? null : Math.round(worst.offset * 1000) / 1000,
        worst: worst.offset === Infinity ? null : { x: Math.round(worst.x * 100) / 100, z: Math.round(worst.z * 100) / 100 }
      }
    });
    entry.checks.push({
      name: 'bend extremes sampled for evidence',
      ok: bendSamples.length > 20,
      detail: { bendSamples: bendSamples.length }
    });
    entry.note('rendered bend frames: test/evidence/r3/captures/bend-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 5 — wake bends with steering (history ribbon, not a static quad)
// ---------------------------------------------------------------------------

function issue5WakeGeometry() {
  const entry = check(5, 'wake is a position-history ribbon that bends with steering');
  try {
    // Build the REAL ship with a THREE stub whose PlaneGeometry records its
    // segment counts. A static wake quad is PlaneGeometry(11, 24, 1, 1) that
    // only scales; a history ribbon needs a segmented plane (or a rebuilt
    // BufferGeometry) so its vertices can follow position history.
    const three = createThreeStub();
    const planeSpecs = [];
    const originalPlane = three.PlaneGeometry;
    three.PlaneGeometry = function TrackedPlaneGeometry(w, h, ws, hs) {
      planeSpecs.push({ w, h, ws: ws === undefined ? 1 : ws, hs: hs === undefined ? 1 : hs });
      const geo = new originalPlane(w, h, ws, hs);
      geo.widthSegments = ws === undefined ? 1 : ws;
      geo.heightSegments = hs === undefined ? 1 : hs;
      return geo;
    };
    // createShip is imported lazily through the same seam as the app: the
    // ship module export is `createShip`.
    const shipModule = loadModule('src/ship.js', ['createShip']);
    const ship = shipModule.createShip(three);

    // Pose: drive the ship update through a steering arc and inspect the wake
    // mesh. Two structural signals distinguish the fixes:
    //  a) the wake geometry is segmented along its length (heightSegments > 1)
    //     OR its position attribute is rewritten every update;
    //  b) after a sustained turn, the wake geometry's vertex x-extent (or the
    //     mesh's recorded history) is non-zero — i.e. the trail BENDS.
    let wakeMesh = null;
    ship.group.traverse((obj) => {
      if (obj.isMesh && obj.geometry && obj.material && obj.material.uniforms
          && obj.material.uniforms.uFoamColor !== undefined) {
        // The foam/wake shader material carries uFoamColor; the wake is the
        // largest such plane (24 m class), bow foam is ~2 m.
        const h = obj.geometry.height;
        if (wakeMesh === null || (h !== undefined && h > (wakeMesh.geometry.height || 0))) {
          wakeMesh = obj;
        }
      }
    });
    if (!wakeMesh) {
      entry.checks.push({ name: 'wake mesh located', ok: false, detail: 'no uFoamColor mesh found' });
      finishIssue(entry);
      return;
    }
    const segments = wakeMesh.geometry.heightSegments !== undefined
      ? wakeMesh.geometry.heightSegments : 1;
    entry.checks.push({
      name: 'wake geometry located',
      ok: true,
      informational: true,
      detail: { heightSegments: segments, widthSegments: wakeMesh.geometry.widthSegments }
    });

    // Snapshot the position attribute (if any) before and after a steering
    // arc. A static quad has NO position attribute at all (PlaneGeometry); a
    // history ribbon rebuilds/updates vertices or stores a history buffer.
    const hadPositionsBefore = !!(wakeMesh.geometry.attributes && wakeMesh.geometry.attributes.position);
    let historySignal = false;
    for (let i = 0; i < 120; i += 1) {
      ship.update(i * 0.095, { speed: 1, turn: i < 60 ? 1 : 0 });
    }
    // Structural gate: segmented length OR per-frame vertex rebuild.
    const segmented = segments > 1;
    const positionsAfter = !!(wakeMesh.geometry.attributes && wakeMesh.geometry.attributes.position);
    // History-buffer signal: ship.js keeps a position-history array (the
    // reference pattern o.unshift(o.pop())). Probe for it by checking whether
    // the wake mesh's recorded world offsets change when the turn reverses.
    const xBefore = wakeMesh.geometry.attributes && wakeMesh.geometry.attributes.position
      ? Array.from(wakeMesh.geometry.attributes.position.array.slice(0, 12)) : null;
    for (let i = 120; i < 240; i += 1) {
      ship.update(i * 0.095, { speed: 1, turn: i < 180 ? -1 : 0 });
    }
    const xAfter = wakeMesh.geometry.attributes && wakeMesh.geometry.attributes.position
      ? Array.from(wakeMesh.geometry.attributes.position.array.slice(0, 12)) : null;
    historySignal = hadPositionsBefore === false && positionsAfter === true
      ? true
      : (xBefore !== null && xAfter !== null && JSON.stringify(xBefore) !== JSON.stringify(xAfter));

    entry.checks.push({
      name: 'wake geometry is length-segmented (ribbon-capable)',
      ok: segmented,
      detail: { heightSegments: segments }
    });
    entry.checks.push({
      name: 'wake vertices follow steering history (bend signal)',
      ok: historySignal,
      detail: { hadPositionsBefore, positionsAfter }
    });
    entry.note('rendered wake frames: test/evidence/r3/captures/wake-*.png (frame gate)');
    void planeSpecs;
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 6 — explicit start screen / start button before the run begins
//
// Headless gate: the composition root must NOT auto-start the run. The DOM
// fixture provides a start control; the run only begins when it is actuated.
// ---------------------------------------------------------------------------

function issue6StartScreen() {
  const entry = check(6, 'explicit start screen: run does not auto-start');
  try {
    // Signal A (composition root): the app must NOT call beginRun() at load.
    // On the base, start() ends with `beginRun(); animate();` — the run is
    // live the moment the module loads. The fix gates the run behind an
    // explicit start control, so at load the game state must still be Boot
    // (or at least the distance must not advance on its own).
    const fixture = startApp();
    const stateAtLoad = fixture.app.game.getState();
    const distanceAtLoad = fixture.app.getDistanceMeters();
    entry.checks.push({
      name: 'run is not auto-started at composition load',
      ok: stateAtLoad === GameState.Boot && distanceAtLoad === 0,
      detail: { stateAtLoad, distanceAtLoad }
    });
    // A step before any start actuation must not advance the run.
    fixture.app.step(0.1);
    entry.checks.push({
      name: 'distance does not advance before start',
      ok: fixture.app.getDistanceMeters() === 0,
      detail: { distance: fixture.app.getDistanceMeters() }
    });
    // Signal B (page): the shipped index.html must carry a start screen and
    // a start control. This is a source-level check because the DOM fixture
    // cannot invent the page's own markup.
    const page = sourceText('index.html');
    const hasStartScreen = /id="start-screen"|id='start-screen'|class="[^"]*start-screen/.test(page);
    const hasStartButton = /id="start-button"|id='start-button'/.test(page);
    entry.checks.push({
      name: 'index.html ships a start screen element',
      ok: hasStartScreen,
      detail: null
    });
    entry.checks.push({
      name: 'index.html ships a start button/control',
      ok: hasStartButton,
      detail: null
    });
    // Signal C: actuating the start path begins the run. The composition
    // root may expose this as a DOM listener on #start-button, a click on
    // the element, or an app.start() seam; accept any of them, require one.
    let started = false;
    const startButton = fixture.documentNode.nodes['#start-button'];
    if (startButton && typeof startButton.dispatch === 'function') {
      startButton.dispatch('click', { preventDefault() {} });
      started = fixture.app.game.getState() === GameState.Running;
    }
    if (!started && fixture.documentNode.nodes['#start-screen']) {
      // Some builds listen on the screen overlay itself.
      fixture.documentNode.nodes['#start-screen'].dispatch('click', { preventDefault() {} });
      started = fixture.app.game.getState() === GameState.Running;
    }
    if (!started && typeof fixture.app.start === 'function') {
      fixture.app.start();
      started = fixture.app.game.getState() === GameState.Running;
    }
    if (!started && typeof fixture.app.beginRun === 'function') {
      fixture.app.beginRun();
      started = fixture.app.game.getState() === GameState.Running;
    }
    entry.checks.push({
      name: 'an explicit start path begins the run',
      ok: started,
      detail: { stateAfterStart: fixture.app.game.getState() }
    });
    if (started) {
      fixture.app.step(0.1);
      entry.checks.push({
        name: 'run advances after start',
        ok: fixture.app.getDistanceMeters() > 0,
        detail: { distance: fixture.app.getDistanceMeters() }
      });
    }
    entry.note('rendered start frame: test/evidence/r3/captures/start-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 7 — mute button keeps its icon; the label lives in tooltip/aria
// ---------------------------------------------------------------------------

function issue7MuteButton() {
  const entry = check(7, 'mute button keeps its SVG icon; label is tooltip/aria only');
  try {
    // Signal A (page): the shipped button must carry an inline SVG icon.
    const page = sourceText('index.html');
    const buttonMatch = page.match(/<button[^>]*id="mute-button"[^>]*>([\s\S]*?)<\/button>/);
    const buttonMarkup = buttonMatch ? buttonMatch[1] : '';
    const hasSvgIcon = /<svg[\s\S]*?<\/svg>/i.test(buttonMarkup);
    entry.checks.push({
      name: 'index.html mute button carries an inline SVG icon',
      ok: hasSvgIcon,
      detail: null
    });
    // Signal B (behaviour): toggling mute must NOT replace the icon with a
    // "Sound: on/off" text label. The DOM fixture's textContent assignment
    // clears children exactly like the real DOM, so a textContent write that
    // wipes the icon is observable here.
    const fixture = startApp();
    const button = fixture.documentNode.nodes['#mute-button'];
    // Give the fixture button an icon child, like the shipped page.
    const icon = node('svg');
    button.appendChild(icon);
    const iconBefore = button.children.length;
    button.dispatch('click', { preventDefault() {} });
    const iconAfter = button.children.length;
    const textAfter = String(button.textContent || '');
    entry.checks.push({
      name: 'mute toggle does not wipe the icon (children preserved)',
      ok: iconAfter === iconBefore && iconAfter > 0,
      detail: { iconBefore, iconAfter }
    });
    entry.checks.push({
      name: 'mute label never overflows as button text',
      ok: !/sound\s*:/i.test(textAfter),
      detail: { textContent: textAfter }
    });
    // Signal C: the accessible label + state live in attributes.
    const ariaLabel = String(button.getAttribute('aria-label') || '');
    const title = String(button.getAttribute('title') || '');
    const pressed = button.getAttribute('aria-pressed');
    entry.checks.push({
      name: 'aria-label / title carry the sound label',
      ok: /sound/i.test(ariaLabel) || /sound/i.test(title),
      detail: { ariaLabel, title }
    });
    entry.checks.push({
      name: 'aria-pressed reflects the mute state after toggle',
      ok: pressed === 'true',
      detail: { ariaPressed: pressed }
    });
    // Signal D: the audio module still saw the toggle (behaviour unchanged).
    entry.checks.push({
      name: 'mute toggle still reaches the audio module',
      ok: fixture.audioStub.muted === true,
      detail: { muted: fixture.audioStub.muted }
    });
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 8 — collidable rocks restored in the river; buoy pairs stay at gates
// ---------------------------------------------------------------------------

function issue8RocksInRiver() {
  const entry = check(8, 'rocks restored as clearly visible collidable river obstacles');
  try {
    const fixture = startApp();
    const plan = fixture.app.course.getPlan();
    // Gate 1: the plan must contain rock-kind items again (the v2 regression
    // swapped every rock slot to a buoy-only look; the plan kinds themselves
    // are rock/log and must persist).
    const kinds = { rock: 0, log: 0 };
    let items = 0;
    for (const group of plan.obstacles) {
      for (const item of group.items) {
        items += 1;
        if (kinds[item.kind] !== undefined) kinds[item.kind] += 1;
      }
    }
    entry.checks.push({
      name: 'plan carries rock-kind obstacles',
      ok: kinds.rock > 0,
      detail: { rock: kinds.rock, log: kinds.log, items }
    });
    // Gate 2 (the visual regression gate): the REAL course build must render
    // rock-kind slots as ROCK meshes in the river, not buoy spheres. On the
    // base every obstacle renders as a buoy Group (body+cap+ring); the fix
    // restores faceted rock meshes for rock slots while gates keep buoy
    // pairs. Signal: walk the course group and require DodecahedronGeometry
    // (rock) meshes tagged with an obstacle item, positioned in the river.
    const three = createThreeStub();
    const course = createCourse(three, { plan });
    let rockMeshes = 0;
    let buoyGroups = 0;
    let rockInRiver = 0;
    course.group.traverse((obj) => {
      if (!obj.isMesh) return;
      const geometry = obj.geometry;
      const taggedObstacle = obj.userData && obj.userData.obstacle;
      const isRockGeometry = geometry && geometry.radius !== undefined
        && geometry.constructor && /Dodecahedron/i.test(geometry.constructor.name || '');
      if (isRockGeometry && taggedObstacle && taggedObstacle.kind === 'rock') {
        rockMeshes += 1;
        // "In the river": inside the channel band at its distance.
        const distance = -obj.position.z;
        const centre = plan.centrelineAt(Math.max(0, distance));
        if (Math.abs(obj.position.x - centre) <= plan.channelHalfWidthMeters + 2) {
          rockInRiver += 1;
        }
      }
      if (obj.userData && obj.userData.obstacle && obj.children && obj.children.length >= 2) {
        buoyGroups += 1; // buoy Group: body + cap + ring children
      }
    });
    entry.checks.push({
      name: 'rock-kind slots render as faceted rock meshes',
      ok: rockMeshes > 0 && rockMeshes === kinds.rock,
      detail: { rockMeshes, rockKindItems: kinds.rock }
    });
    entry.checks.push({
      name: 'rock meshes sit in the river channel',
      ok: rockInRiver === rockMeshes && rockMeshes > 0,
      detail: { rockInRiver }
    });
    // Gate 3: collision footprints unchanged — a bot hugging the bank still
    // crashes on the first obstacle group, past the fair start.
    const crashFixture = startApp({ courseLengthMeters: 2500 });
    steer(crashFixture, 'ArrowRight');
    const crashed = simulateUntil(crashFixture, () => crashFixture.app.game.getState() === GameState.GameOver);
    const crashDistance = crashFixture.app.getDistanceMeters();
    const fairEnd = crashFixture.app.course.getFairStartZone().endMeters;
    entry.checks.push({
      name: 'collision still reachable past the fair start',
      ok: crashed && crashDistance > fairEnd && crashDistance < 2500,
      detail: { crashed, crashDistance, fairEnd }
    });
    entry.checks.push({
      name: 'collision audio event fires',
      ok: crashFixture.audioStub.events.some((call) => call.event === 'collision'),
      detail: null
    });
    entry.note('rendered rock frames: test/evidence/r3/captures/rocks-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 9 — gates render above the bank; buoys never on land
//
// Headless gate: structural draw-order signal (gates carry a renderOrder /
// depth priority above the bank field) + geometric containment (gate posts
// and buoys sit inside the painted channel at every gate distance).
// ---------------------------------------------------------------------------

function issue9GateDrawOrder() {
  const entry = check(9, 'gates render above the bank; buoys stay in the channel');
  try {
    const three = createThreeStub();
    const course = createCourse(three, {});
    const plan = course.getPlan();

    function visualCentreAt(distance) {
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
    const visualHalfWidth = plan.channelHalfWidthMeters + 14;

    // Gate A: draw order. The bank field is the baseline (renderOrder 0).
    // Gates must declare a priority that puts them above the bank: either
    // renderOrder > 0 on the gate meshes, or a depthTest:false material that
    // lets them paint over the bank regardless of depth. Either signal is a
    // deliberate "draw gates on top" decision; the absence of BOTH is the
    // base's bank-over-gate bug.
    let gateMeshCount = 0;
    let gatesRaised = 0;
    course.group.traverse((obj) => {
      if (!obj.isMesh || !obj.userData || !obj.userData.gate) return;
      gateMeshCount += 1;
      const renderOrder = obj.renderOrder || 0;
      const depthTestOff = obj.material && obj.material.depthTest === false;
      if (renderOrder > 0 || depthTestOff) gatesRaised += 1;
    });
    entry.checks.push({
      name: 'gate meshes exist',
      ok: gateMeshCount >= plan.gates.length * 3,
      detail: { gateMeshes: gateMeshCount, gates: plan.gates.length }
    });
    entry.checks.push({
      name: 'gate meshes declare draw priority above the bank',
      ok: gateMeshCount > 0 && gatesRaised === gateMeshCount,
      detail: { gatesRaised, gateMeshCount }
    });

    // Gate B: containment. Every gate post and every buoy must sit INSIDE the
    // painted channel at its distance, so neither can land on the bank at a
    // bend. Buoy meshes are tagged userData.obstacle; gate meshes
    // userData.gate.
    let outside = 0;
    const offenders = [];
    course.group.traverse((obj) => {
      if (!obj.isMesh || !obj.userData) return;
      const tag = obj.userData.gate ? 'gate' : (obj.userData.obstacle ? 'buoy' : null);
      if (!tag) return;
      const distance = -obj.position.z;
      const centre = visualCentreAt(Math.max(0, distance));
      const offset = Math.abs(obj.position.x - centre);
      if (offset > visualHalfWidth - 1) {
        outside += 1;
        if (offenders.length < 8) offenders.push({ tag, distance, x: obj.position.x, centre, offset });
      }
    });
    entry.checks.push({
      name: 'no gate post or buoy lands outside the painted channel',
      ok: outside === 0,
      detail: { outside, offenders }
    });
    entry.note('rendered gate frames: test/evidence/r3/captures/gate-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Fairness regression (hard constraint: 25 seeds x 2500 m, 0 violations)
// ---------------------------------------------------------------------------

function fairnessRegression() {
  const results = [];
  let totalViolations = 0;
  for (let seed = 1; seed <= 25; seed += 1) {
    const plan = generateCoursePlan({ seed, lengthMeters: 2500 });
    const report = verifyCourseFairness(plan);
    totalViolations += report.violations.length;
    results.push({ seed, ok: report.ok, violations: report.violations.length });
  }
  // Plan-level invariants that the course module's self-tests cover.
  // runCourseSelfTests() is deliberately NOT called here: its internal THREE
  // stub lacks BufferGeometry on this base (the adapter self-test fails for
  // a stub-completeness reason, not a course-logic reason), and patching
  // src/ is outside QA ownership. The same contract is re-measured directly
  // on the pure plan data below.
  let invariantsOk = true;
  const invariantErrors = [];
  try {
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed, lengthMeters: 2500 });
      // Deterministic: same seed, identical plan.
      const again = generateCoursePlan({ seed, lengthMeters: 2500 });
      if (JSON.stringify(again.obstacles) !== JSON.stringify(plan.obstacles)) {
        invariantsOk = false;
        invariantErrors.push('seed ' + seed + ': plan not deterministic');
      }
      // Fair start empty.
      for (const group of plan.obstacles) {
        if (group.distance < plan.fairStartEndMeters) {
          invariantsOk = false;
          invariantErrors.push('seed ' + seed + ': obstacle in fair start at ' + group.distance);
        }
      }
      // Gap floor and jump limit.
      const report = verifyCourseFairness(plan);
      if (report.measurements.minGapWidth < plan.ramp.minGapWidthMeters - 1e-9) {
        invariantsOk = false;
        invariantErrors.push('seed ' + seed + ': gap below floor');
      }
      if (report.measurements.maxGapJump > plan.ramp.maxGapJumpMeters + 1e-9) {
        invariantsOk = false;
        invariantErrors.push('seed ' + seed + ': gap jump above limit');
      }
      // Gates sorted and consumable.
      let previousGate = -1;
      for (const gate of plan.gates) {
        if (gate.distance <= previousGate || gate.kind !== 'checkpoint') {
          invariantsOk = false;
          invariantErrors.push('seed ' + seed + ': gate order/kind invalid at ' + gate.distance);
        }
        previousGate = gate.distance;
      }
    }
  } catch (error) {
    invariantsOk = false;
    invariantErrors.push(String(error.message || error));
  }
  return {
    seeds: 25,
    lengthMeters: 2500,
    totalViolations,
    failingSeeds: results.filter((entry) => !entry.ok).length,
    invariantsOk,
    invariantErrors: invariantErrors.slice(0, 5),
    ok: totalViolations === 0 && invariantsOk
  };
}

// ---------------------------------------------------------------------------
// Headless Chrome frame captures (best effort; skipped when unavailable)
// ---------------------------------------------------------------------------

function locateChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ];
  for (const candidate of candidates) {
    if ($.NSFileManager.defaultManager.fileExistsAtPath(candidate)) return candidate;
  }
  return null;
}

function findFreePort(startPort, endPort) {
  // A tiny binding probe via /usr/sbin/lsof: a port is free when lsof lists
  // nothing for it.
  for (let port = startPort; port <= endPort; port += 1) {
    const probe = runTask('/usr/sbin/lsof', ['-i', `:${port}`, '-t']);
    if (probe.status !== 0 || probe.output.trim() === '') return port;
  }
  return null;
}

function captureFrames(capturesDir) {
  const chrome = locateChrome();
  if (!chrome) {
    return { ran: false, reason: 'Chrome not found; frame captures skipped' };
  }
  const python = runTask('/usr/bin/which', ['python3']);
  if (python.status !== 0) {
    return { ran: false, reason: 'python3 not found; frame captures skipped' };
  }
  // Build the pose pages.
  const build = runTask('/usr/bin/python3', ['test/qa-harness/r3-pages.py']);
  if (build.status !== 0) {
    return { ran: false, reason: `r3-pages.py build failed: ${build.output.trim()}` };
  }
  const port = findFreePort(8123, 8199);
  if (!port) {
    return { ran: false, reason: 'no free port in 8123-8199 for the capture server' };
  }
  // Serve the repo root.
  const server = $.NSTask.alloc.init;
  server.setLaunchPath('/usr/bin/python3');
  server.setArguments(['-m', 'http.server', String(port), '--bind', '127.0.0.1']);
  server.setCurrentDirectoryPath($.NSFileManager.defaultManager.currentDirectoryPath);
  const nullPipe = $.NSPipe.pipe;
  server.setStandardOutput(nullPipe);
  server.setStandardError(nullPipe);
  server.launch;
  // Give the server a moment (deterministic-ish wait loop).
  let serverUp = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const probe = runTask('/usr/bin/curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1:${port}/index.html`]);
    if (probe.output.trim() === '200') { serverUp = true; break; }
    runTask('/bin/sleep', ['0.5']);
  }
  const captures = [];
  if (serverUp) {
    const pages = [
      { page: 'start.html', shot: 'start-1280.png', width: 1280, height: 800 },
      { page: 'running.html', shot: 'running-1280.png', width: 1280, height: 800 },
      { page: 'late.html', shot: 'late-1280.png', width: 1280, height: 800 },
      { page: 'gate.html', shot: 'gate-1280.png', width: 1280, height: 800 },
      { page: 'wake.html', shot: 'wake-1280.png', width: 1280, height: 800 },
      { page: 'rocks.html', shot: 'rocks-1280.png', width: 1280, height: 800 },
      { page: 'contour.html', shot: 'contour-1280.png', width: 1280, height: 800 },
      { page: 'bend.html', shot: 'bend-1280.png', width: 1280, height: 800 }
    ];
    for (const entry of pages) {
      const userData = `/tmp/r3-qa-chrome-${port}-${entry.shot.replace('.png', '')}`;
      removePath(userData);
      mkdirRecursive(userData);
      const shot = runTask(chrome, [
        '--headless=new', '--enable-unsafe-swiftshader', '--hide-scrollbars',
        '--virtual-time-budget=20000', '--run-all-compositor-stages-before-draw',
        `--window-size=${entry.width},${entry.height}`,
        `--screenshot=${capturesDir}/${entry.shot}`,
        `--user-data-dir=${userData}`,
        `http://127.0.0.1:${port}/test/qa-harness/r3-pages/${entry.page}`
      ]);
      captures.push({ page: entry.page, shot: entry.shot, exit: shot.status });
      removePath(userData);
    }
  }
  // Stop the server. NSTask's -terminate is not exposed through this JXA
  // bridge (property access yields undefined), so terminate it by pid with
  // /bin/kill and poll /bin/kill -0 until it is gone. A bounded loop keeps a
  // wedged child from hanging the evidence run forever.
  const serverPid = server.processIdentifier;
  if (serverPid) {
    runTask('/bin/kill', ['-TERM', String(serverPid)]);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = runTask('/bin/kill', ['-0', String(serverPid)]);
      if (probe.status !== 0) break; // process is gone
      runTask('/bin/sleep', ['0.25']);
    }
    // Escalate if SIGTERM was ignored.
    const linger = runTask('/bin/kill', ['-0', String(serverPid)]);
    if (linger.status === 0) runTask('/bin/kill', ['-KILL', String(serverPid)]);
  }
  return { ran: true, port, serverUp, captures };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// Baseline mode (--expect-baseline): the runner is ALSO the pre-fix evidence
// recorder. On the base build the nine issue gates are EXPECTED to fail (the
// bugs are present); baseline mode records that state and exits 0 as long as
// the fairness invariant holds, so CI/humans can tell 'bugs confirmed present'
// apart from a harness regression. Default mode (no flag) exits non-zero on
// any gate failure — use it to verify the fixed build.
function expectBaselineMode(argv) {
  // JSC exposes no script arguments, so the flag travels via the environment
  // (R3_EVIDENCE_BASELINE=1) or an explicit argv array when called in-process.
  if (Array.isArray(argv) && argv.length > 0) {
    return argv.indexOf('--expect-baseline') !== -1 || argv.indexOf('-b') !== -1;
  }
  try {
    const env = $.NSProcessInfo.processInfo.environment;
    const value = env.objectForKey('R3_EVIDENCE_BASELINE');
    if (value) {
      const text = ObjC.unwrap(value);
      return text === '1' || text === 'true';
    }
  } catch (_error) { /* env is optional */ }
  return false;
}


function main() {
  const baseline = expectBaselineMode();
  const evidenceDir = 'test/evidence/r3';
  const capturesDir = `${evidenceDir}/captures`;
  ensureDir(evidenceDir);
  ensureDir(capturesDir);

  issue1SpeedRamp();
  issue2BuoyPairs();
  issue3ContourBands();
  issue4TreesOffWater();
  issue5WakeGeometry();
  issue6StartScreen();
  issue7MuteButton();
  issue8RocksInRiver();
  issue9GateDrawOrder();
  const fairness = fairnessRegression();

  const captures = captureFrames(capturesDir);

  const issueList = [];
  for (let n = 1; n <= 9; n += 1) issueList.push(issues[n]);
  const passed = issueList.filter((entry) => entry.status === 'PASS').length;
  const failed = issueList.filter((entry) => entry.status === 'FAIL').length;

  const results = {
    generatedBy: 'test/r3-evidence.run.js',
    baseCommit: null, // filled below
    baselineMode: baseline,
    fairness,
    captures,
    issues: issueList,
    summary: {
      issues: 9,
      passed,
      failed,
      fairnessOk: fairness.ok,
      allGreen: failed === 0 && fairness.ok,
      // In baseline mode the gate is 'fairness holds'; issue FAILs are the
      // expected pre-fix state, not a harness failure.
      gateOk: baseline ? fairness.ok : (failed === 0 && fairness.ok)
    }
  };
  try {
    const head = runTask('/usr/bin/git', ['rev-parse', '--short', 'HEAD']);
    if (head.status === 0) results.baseCommit = head.output.trim();
  } catch (_error) { /* evidence metadata only */ }

  writeTextFile(`${evidenceDir}/results.json`, JSON.stringify(results, null, 2));

  // Per-issue table.
  console.log('River Run R3 evidence — per-issue gate (machine checks)');
  console.log('========================================================');
  for (const entry of issueList) {
    console.log(`${entry.status}  issue ${entry.issue}: ${entry.title}`);
    for (const check_ of entry.checks) {
      if (check_.informational) continue;
      const mark = check_.ok ? '  ok  ' : ' FAIL ';
      const detail = check_.detail === null || check_.detail === undefined
        ? ''
        : `  (${JSON.stringify(check_.detail)})`;
      console.log(`${mark} ${check_.name}${detail.length > 220 ? `  (${JSON.stringify(check_.detail).slice(0, 217)}...)` : detail}`);
    }
  }
  console.log('--------------------------------------------------------');
  console.log(`Fairness: ${fairness.seeds} seeds x ${fairness.lengthMeters} m — violations=${fairness.totalViolations}, failingSeeds=${fairness.failingSeeds}, invariants=${fairness.invariantsOk ? 'ok' : 'FAIL'} -> ${fairness.ok ? 'PASS' : 'FAIL'}`);
  console.log(`Captures: ${captures.ran ? (captures.serverUp ? `${captures.captures.length} frame(s) in ${capturesDir}` : `server failed to start on port ${captures.port}`) : `skipped (${captures.reason})`}`);
  console.log(`Summary: ${passed}/9 issues PASS, ${failed} FAIL, fairness ${fairness.ok ? 'PASS' : 'FAIL'}${baseline ? ' [baseline mode: issue FAILs are the expected pre-fix state]' : ''}`);
  console.log(`Evidence: ${evidenceDir}/results.json`);

  if (!fairness.ok) {
    throw new Error(`R3 evidence gate failed: course fairness regressed (violations=${fairness.totalViolations}, failingSeeds=${fairness.failingSeeds})`);
  }
  if (!baseline && failed > 0) {
    throw new Error(`R3 evidence gate failed: ${failed} issue(s) not fixed (fairness ok). Re-run with --expect-baseline to record the pre-fix state.`);
  }
}

main();