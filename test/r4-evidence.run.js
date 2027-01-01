#!/usr/bin/env osascript -l JavaScript
// River Run round 4 evidence harness. Run from the repository root:
//   osascript -l JavaScript test/r4-evidence.run.js
//
// Round 4 is the playtest-fix round (plan 4de82b04 rev 2):
//   1. Difficulty: live uncapped speed ramp, steering scaled with forward
//      speed, harder generated course (density 4.0/100 m at 2 km, gap 3.4 m,
//      min gap 3.2 m, steerable hand-off k = 0.65).
//   2. Gate-side buoy colours: red (port/left) + green (starboard/right)
//      pairs flanking every obstacle group, both sides buoys.
//   3. Game over keeps the initials entry, then returns to the start splash
//      (not straight into a running game).
//   4. World-space wake ribbon: turning must not rotate the trail.
//   5. Up-key contrast + visual speed cue.
//   6. Water surface: flow streaks, crests, sparkles, bank foam; no milky wash.
//
// The harness injects a THREE stub (with a working Color.lerp — the round-3
// stub lacked it, which broke course.js's terrain colour lerp), the REAL
// #start-overlay / #start-button selectors, and the same composition seam
// test/integration.run.js uses. No node: JXA runs this synchronously.
//
// Exit status: 0 when every gate passes, 1 on any FAIL (the exception is
// rethrown at the end so osascript exits non-zero).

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
  'measureDensity', 'verifyCourseFairness', 'obstacleDensityAtDistance',
  'steerableGapJumpMeters', 'usableTravelMeters'
]);
const gameStateModule = loadModule('src/main.js', ['GameState', 'createGame']);
const scoresModule = loadModule('src/scores.js', ['createScoreStore', 'gameOverSummary']);
const appModule = loadModule('src/app.js', ['start']);

const GameState = gameStateModule.GameState;
// app.js references createGame/gameOverSummary as module-scope bindings; a
// stripped module resolves them as free identifiers, so they must be global.
var createGame = gameStateModule.createGame;
var gameOverSummary = scoresModule.gameOverSummary;
const start = appModule.start;
const createScoreStore = scoresModule.createScoreStore;
const createCourse = courseModule.createCourse;
const generateCoursePlan = courseModule.generateCoursePlan;
const guaranteedGapAt = courseModule.guaranteedGapAt;
const measureDensity = courseModule.measureDensity;
const verifyCourseFairness = courseModule.verifyCourseFairness;
const DEFAULT_SEED = courseModule.DEFAULT_SEED;
const obstacleDensityAtDistance = courseModule.obstacleDensityAtDistance;
const steerableGapJumpMeters = courseModule.steerableGapJumpMeters;
const usableTravelMeters = courseModule.usableTravelMeters;

// App constants mirrored from src/app.js (documented collision footprint).
const SHIP_HALF_LENGTH = 2.9;
const SHIP_COURSE_OFFSET = 6; // the ship's cross-section sits at travel + 6

// ---------------------------------------------------------------------------
// THREE stub (round-4: Color.lerp works, geometries keep segment metadata)
// ---------------------------------------------------------------------------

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
    constructor() {
      this.children = [];
      this.parent = null;
      this.name = '';
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.userData = {};
      this.visible = true;
      this.renderOrder = 0;
    }
    add(...items) {
      for (const item of items) {
        if (item && typeof item === 'object') item.parent = this;
        this.children.push(item);
      }
      return this;
    }
    remove(item) { this.children = this.children.filter((child) => child !== item); return this; }
    traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); }
    lookAt() {}
    updateMatrixWorld() {}
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) {
      super();
      this.isMesh = true;
      this.geometry = geometry;
      this.material = material;
    }
  }
  class BufferGeometry {
    constructor() {
      this.attributes = {};
      this.kind = 'buffer';
    }
    setIndex(index) { this.index = index; }
    setAttribute(name, attribute) { this.attributes[name] = attribute; }
    setDrawRange() {}
    computeVertexNormals() {}
    computeBoundingSphere() {}
    scale() { return this; }
    rotateX() { return this; }
    rotateY() { return this; }
    rotateZ() { return this; }
    translate() { return this; }
    dispose() {}
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.needsUpdate = false;
      this.count = itemSize ? array.length / itemSize : array.length;
    }
  }
  class Material {
    dispose() {}
    clone() { return this; }
  }
  class MeshStandardMaterial extends Material {
    constructor(options) {
      super();
      const opts = options || {};
      Object.assign(this, opts);
      this.colorHex = colorHexValue(opts.color);
    }
  }
  class MeshBasicMaterial extends Material {
    constructor(options) {
      super();
      const opts = options || {};
      Object.assign(this, opts);
      this.colorHex = colorHexValue(opts.color);
    }
  }
  class ShaderMaterial extends Material {
    constructor(options) {
      super();
      const opts = options || {};
      Object.assign(this, opts);
      this.uniforms = opts.uniforms || {};
    }
  }
  function planeGeometryFactory(w, h, ws, hs) {
    return class PlaneGeometry extends BufferGeometry {
      constructor() {
        super();
        this.kind = 'plane';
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
      this.radiusTop = rTop; this.radiusBottom = rBottom; this.height = height; this.radius = rBottom;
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
  class ExtrudeGeometry extends BufferGeometry {
    rotateX() { return this; } rotateY() { return this; } translate() { return this; }
  }
  class Shape { moveTo() { return this; } bezierCurveTo() { return this; } lineTo() { return this; } }
  // Color with a REAL channels + lerp (round-3's stub lacked Color.lerp, so
  // course.js's terrainHighColor lerp threw before any buoy could be read).
  class Color {
    constructor(value) {
      this.r = 1; this.g = 1; this.b = 1; this.value = 0xffffff;
      if (value instanceof Color) this.copy(value);
      else this.setHex(colorHexValue(value) === null ? 0xffffff : colorHexValue(value));
    }
    setHex(hex) {
      const value = hex & 0xffffff;
      this.value = value;
      this.r = ((value >> 16) & 0xff) / 255;
      this.g = ((value >> 8) & 0xff) / 255;
      this.b = (value & 0xff) / 255;
      return this;
    }
    set(value) {
      if (value instanceof Color) return this.copy(value);
      return this.setHex(Number.isFinite(value) ? value : 0xffffff);
    }
    setRGB(r, g, b) {
      this.r = r; this.g = g; this.b = b;
      this.value = ((Math.round(r * 255) & 0xff) << 16)
        | ((Math.round(g * 255) & 0xff) << 8)
        | (Math.round(b * 255) & 0xff);
      return this;
    }
    setScalar(scalar) { return this.setRGB(scalar, scalar, scalar); }
    copy(other) {
      this.r = other.r; this.g = other.g; this.b = other.b;
      this.value = Number.isFinite(other.value) ? other.value : this.value;
      return this;
    }
    clone() { return new Color(0).copy(this); }
    lerp(other, alpha) {
      this.r += (other.r - this.r) * alpha;
      this.g += (other.g - this.g) * alpha;
      this.b += (other.b - this.b) * alpha;
      this.value = ((Math.round(this.r * 255) & 0xff) << 16)
        | ((Math.round(this.g * 255) & 0xff) << 8)
        | (Math.round(this.b * 255) & 0xff);
      return this;
    }
    lerpColors(a, b, alpha) { return this.copy(a).lerp(b, alpha); }
    multiplyScalar(scalar) {
      return this.setRGB(this.r * scalar, this.g * scalar, this.b * scalar);
    }
    getHex() {
      return ((Math.round(this.r * 255) & 0xff) << 16)
        | ((Math.round(this.g * 255) & 0xff) << 8)
        | (Math.round(this.b * 255) & 0xff);
    }
    getHexString() { return (`000000${this.getHex().toString(16)}`).slice(-6); }
    convertSRGBToLinear() { return this; }
    convertLinearToSRGB() { return this; }
  }
  class Camera extends Object3D {}
  class PerspectiveCamera extends Camera {
    constructor(fov = 50, aspect = 1, near = 0.1, far = 1000) {
      super();
      this.fov = fov; this.aspect = aspect; this.near = near; this.far = far;
    }
    updateProjectionMatrix() {}
  }
  class Light extends Object3D {}
  class DirectionalLight extends Light {
    constructor(color, intensity) {
      super();
      this.color = color; this.intensity = intensity;
      this.target = new Object3D();
      this.shadow = { mapSize: {}, camera: {}, bias: 0 };
    }
  }
  class HemisphereLight extends Light {
    constructor(sky, ground, intensity) {
      super();
      this.skyColor = sky; this.groundColor = ground; this.intensity = intensity;
    }
  }
  class WebGLRenderer {
    constructor() {
      this.domElement = { style: {} };
      this.shadowMap = { enabled: false, type: 0 };
      this.renderCount = 0;
    }
    setSize() {}
    setPixelRatio() {}
    render() { this.renderCount += 1; }
    dispose() {}
  }
  const renderer = { renderCount: 0, render() { this.renderCount += 1; }, domElement: { style: {} } };
  return {
    Vector3, Clock, Object3D, Scene, Group, Mesh, BufferGeometry, BufferAttribute,
    Material, MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial,
    PlaneGeometry: planeGeometryFactory(1, 1, 1, 1),
    BoxGeometry, SphereGeometry, DodecahedronGeometry, CylinderGeometry,
    TorusGeometry, RingGeometry, CircleGeometry, ConeGeometry,
    ExtrudeGeometry, Shape, Color, Camera, PerspectiveCamera, Light,
    DirectionalLight, HemisphereLight, WebGLRenderer,
    DoubleSide: 2, BackSide: 1, PCFSoftShadowMap: 2,
    createScene() { return { scene: new Scene(), camera: new Camera(), renderer }; }
  };
}

// ---------------------------------------------------------------------------
// Round-4 colour classification (used only by the visual gates)
// ---------------------------------------------------------------------------

function colorHexValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object' && typeof value.getHex === 'function') return value.getHex();
  if (typeof value === 'number' && Number.isFinite(value)) return value & 0xffffff;
  return null;
}

/** Red/green buoy paint family from a material's colour. */
function colourFamilyOf(material) {
  if (!material) return null;
  let r = null;
  let g = null;
  let b = null;
  const color = material.color;
  if (color && typeof color === 'object' && Number.isFinite(color.r)) {
    r = color.r * 255; g = color.g * 255; b = color.b * 255;
  } else {
    const hex = colorHexValue(color) !== null ? colorHexValue(color) : colorHexValue(material.colorHex);
    if (hex === null) return null;
    r = (hex >> 16) & 0xff; g = (hex >> 8) & 0xff; b = hex & 0xff;
  }
  if (r >= 110 && g < r * 0.65 && b < r * 0.65) return 'red';
  if (g >= 110 && r < g * 0.65 && b < g * 0.80) return 'green';
  return null;
}

/**
 * THREE Euler 'XYZ' rotation applied to a vector (matches the math in
 * Matrix4.makeRotationFromEuler, so a headless read is the same as the GPU's
 * MODELVIEW composition). The stub does not compose transforms itself, so the
 * harness walks the parent chain explicitly.
 */
function applyEulerXYZ(rotation, x, y, z) {
  const rx = rotation ? rotation.x || 0 : 0;
  const ry = rotation ? rotation.y || 0 : 0;
  const rz = rotation ? rotation.z || 0 : 0;
  const a = Math.cos(rx), b = Math.sin(rx);
  const c = Math.cos(ry), d = Math.sin(ry);
  const e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  return {
    x: (c * e) * x + (-c * f) * y + d * z,
    y: (af + be * d) * x + (ae - bf * d) * y + (-b * c) * z,
    z: (bf - ae * d) * x + (be + af * d) * y + (a * c) * z
  };
}

/** World position of a point given in `node`'s local frame. */
function worldPoint(node, lx, ly, lz) {
  let x = lx === undefined ? 0 : lx;
  let y = ly === undefined ? 0 : ly;
  let z = lz === undefined ? 0 : lz;
  let cursor = node;
  while (cursor) {
    const rotated = applyEulerXYZ(cursor.rotation, x, y, z);
    const position = cursor.position || { x: 0, y: 0, z: 0 };
    x = rotated.x + position.x;
    y = rotated.y + position.y;
    z = rotated.z + position.z;
    cursor = cursor.parent || null;
  }
  return { x, y, z };
}

/**
 * Walk the course group in WORLD space (full ancestor transform) and tag each
 * mesh with the nearest ancestor obstacle / gate. Returns every mesh under an
 * obstacle or gate tag so the buoy gates can read the RENDERED paint.
 */
function collectCourseMarkers(course) {
  const markers = [];
  const walk = (node, context) => {
    const world = worldPoint(node, 0, 0, 0);
    const x = world.x;
    const y = world.y;
    const z = world.z;
    const userData = node.userData || {};
    let ctx = context;
    if (userData.obstacle) ctx = { item: userData.obstacle, gate: context ? context.gate : null };
    if (userData.gate) ctx = { item: context ? context.item : null, gate: userData.gate };
    if (node.isMesh && node.geometry && node.material && ctx) {
      const geometryName = node.geometry.constructor ? node.geometry.constructor.name : '';
      markers.push({
        item: ctx.item,
        gate: ctx.gate,
        x,
        y,
        z,
        distance: -z,
        geometryName,
        isSphere: /Sphere/i.test(geometryName),
        family: colourFamilyOf(node.material)
      });
    }
    for (const child of node.children || []) walk(child, ctx);
  };
  walk(course.group, null);
  return markers;
}

/**
 * Per obstacle group: which painted buoy markers flank the gap, and are the
 * left ones red and the right ones green? A gate with no buoy on one side
 * (e.g. a boulder) reports that side as empty.
 */
function gateSideReport(course, plan, markers, tolerance = 2.5) {
  const buoyMarkers = markers.filter((marker) => marker.item && marker.isSphere && marker.family);
  const reports = [];
  for (const group of plan.obstacles) {
    const near = buoyMarkers.filter((marker) => Math.abs(marker.distance - group.distance) <= tolerance);
    const left = near.filter((marker) => marker.x < group.gapCentre - 1e-6);
    const right = near.filter((marker) => marker.x > group.gapCentre + 1e-6);
    reports.push({
      distance: Math.round(group.distance * 100) / 100,
      gapCentre: Math.round(group.gapCentre * 100) / 100,
      gapWidth: Math.round(group.gapWidth * 100) / 100,
      left: left.map((marker) => ({ family: marker.family, kind: marker.item.kind })),
      right: right.map((marker) => ({ family: marker.family, kind: marker.item.kind }))
    });
  }
  return reports;
}

function gateCheckpointReport(plan, markers) {
  const buoyMarkers = markers.filter((marker) => marker.gate && marker.isSphere && marker.family);
  const reports = [];
  for (const gate of plan.gates) {
    const near = buoyMarkers.filter((marker) => Math.abs(marker.distance - gate.distance) <= 2.5);
    const left = near.filter((marker) => marker.x < gate.centreX - 1e-6);
    const right = near.filter((marker) => marker.x > gate.centreX + 1e-6);
    reports.push({
      distance: gate.distance,
      left: left.map((marker) => marker.family),
      right: right.map((marker) => marker.family)
    });
  }
  return reports;
}

// ---------------------------------------------------------------------------
// DOM / audio / app fixtures (mirror test/integration.run.js)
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
    removeChild(child) {
      this.children = this.children.filter((item) => item !== child);
      this.firstChild = this.children[0] || null;
    },
    append(...children) { children.forEach((child) => this.appendChild(child)); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(type, handler) { (this.listeners[type] || (this.listeners[type] = [])).push(handler); },
    removeEventListener(type, handler) {
      this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler);
    },
    dispatch(type, event) { (this.listeners[type] || []).forEach((handler) => handler(event || { preventDefault() {} })); },
    focus() { this.focused = true; }
  };
  let textValue = '';
  Object.defineProperty(element, 'textContent', {
    get() { return textValue; },
    set(value) {
      textValue = String(value);
      element.children.length = 0;
      element.firstChild = null;
    }
  });
  return element;
}

/**
 * DOM fixture with the REAL round-4 selectors (#start-overlay /
 * #start-button). Initial hidden flags mirror the shipped index.html: both
 * overlays start hidden except the start splash (shown at boot) and the
 * game-over panel (hidden until a run ends).
 */
function createDom() {
  const nodes = {
    '#scene': node('canvas'), '#status': node('p'), '#hud': node('aside'),
    '#score-panel': node('aside'), '#score-list': node('ol'),
    '#game-over-panel': node('section'), '#final-score': node('p'),
    '#initials-form': node('form'), '#initials-input': node('input'),
    '#play-again': node('button'), '#mute-button': node('button'),
    '#start-overlay': node('div'), '#start-button': node('button')
  };
  nodes['#game-over-panel'].hidden = true;
  nodes['#start-overlay'].hidden = false;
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

/**
 * Headless course stub over a REAL generated plan. `clean` strips obstacles
 * and free-standing rocks so a run can drive to any distance without a bot
 * (used by the kilometre voice-event and speed-ramp gates).
 */
function createCourseStub(plan, clean) {
  const effectivePlan = clean
    ? Object.assign({}, plan, { obstacles: [], rocks: [] })
    : plan;
  const group = { children: [], position: { x: 0, y: 0, z: 0 }, add() {} };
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
  const runtime = options || {};
  const documentNode = runtime.document || createDom();
  const windowNode = { riverRun: null };
  const audioStub = runtime.audio || createAudioStub();
  const three = runtime.THREE || createThreeStub();
  const plan = runtime.plan || generateCoursePlan(
    runtime.seed === undefined
      ? { lengthMeters: runtime.courseLengthMeters || 2500 }
      : { lengthMeters: runtime.courseLengthMeters || 2500, seed: runtime.seed }
  );
  const courseStub = createCourseStub(plan, runtime.clean === true);
  const app = start({
    THREE: three,
    document: documentNode,
    window: windowNode,
    createGame: gameStateModule.createGame,
    createScene: () => ({
      scene: new three.Scene(),
      camera: new three.Camera(),
      renderer: { render() {} },
      update() {},
      setFollowTarget() {}
    }),
    createWater: () => ({ mesh: new three.Mesh(), update() {}, dispose() {} }),
    createShip: () => ({ group: new three.Group(), update() {}, dispose() {} }),
    createCourse: () => courseStub,
    createAudio: () => audioStub,
    createScoreStore: runtime.createScoreStore || (() => createScoreStore({ storage: createMemoryStorage() }))
  });
  return { app, documentNode, windowNode, audioStub, three, plan: courseStub.getPlan() };
}

function steer(fixture, key) {
  fixture.documentNode.dispatch('keydown', { key, target: { tagName: 'BODY' }, preventDefault() {} });
}

function releaseKey(fixture, key) {
  fixture.documentNode.dispatch('keyup', { key, target: { tagName: 'BODY' } });
}

function pressStart(fixture) {
  fixture.documentNode.nodes['#start-button'].dispatch('click', { preventDefault() {} });
}

// ---------------------------------------------------------------------------
// Round-4 gap-following bot
// ---------------------------------------------------------------------------
// Contract (Dylan calibration, 2027-01-01):
//   - 60 fps gap-follower (1/60 s step, deadband = ONE lateral step) completes
//     the full 3500 m course on the harder settings;
//   - 20 fps (0.05 s) dies ~2.06 km and 10 fps (0.1 s) dies ~1.80 km — the old
//     coarse 0.1 s bot is reported for evidence but is NOT a gate;
//   - lateral steering scales with forward speed, so the deadband is measured
//     from the ship itself (one steered frame's displacement) and refreshed
//     every time the bot steers.

/** Measure one lateral step at the current forward speed (probe + undo). */
function measureLateralStep(fixture, dt) {
  const x0 = fixture.app.ship.group.position.x;
  let direction = 0;
  const setDirection = (next) => {
    if (next === direction) return;
    if (direction !== 0) releaseKey(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
    direction = next;
    if (direction !== 0) steer(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
  };
  setDirection(1);
  const xr = fixture.app.ship.group.position.x;
  fixture.app.step(dt);
  const rightStep = Math.abs(fixture.app.ship.group.position.x - xr);
  setDirection(-1);
  const xl = fixture.app.ship.group.position.x;
  fixture.app.step(dt);
  const leftStep = Math.abs(fixture.app.ship.group.position.x - xl);
  setDirection(0);
  fixture.app.ship.group.position.x = x0;
  return Math.max(rightStep, leftStep);
}

/**
 * Gap-following bot. Targets the guaranteed gap of the next obstacle group
 * within `lookahead` metres (and holds the current target while the hull band
 * is still inside it). Steers only when the lateral error exceeds the
 * deadband (one lateral step), so the ship settles instead of chattering.
 */
function driveGapBot(fixture, options) {
  const config = options || {};
  const dt = config.dt === undefined ? 1 / 60 : config.dt;
  const lookahead = config.lookahead === undefined ? 60 : config.lookahead;
  const maxSteps = config.maxSteps || 400000;
  const targetDistance = config.targetDistance === undefined ? Infinity : config.targetDistance;
  const plan = fixture.app.course.getPlan();
  if (config.holdUp) steer(fixture, 'ArrowUp');

  let direction = 0;
  const setDirection = (next) => {
    if (next === direction) return;
    if (direction !== 0) releaseKey(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
    direction = next;
    if (direction !== 0) steer(fixture, direction < 0 ? 'ArrowLeft' : 'ArrowRight');
  };

  let lateralStep = measureLateralStep(fixture, dt);
  let previousDistance = fixture.app.getDistanceMeters();
  let topSpeed = 0;
  let steps = 0;
  let started = fixture.app.game.getState() === GameState.Running;

  while (steps < maxSteps) {
    if (fixture.app.game.getState() !== GameState.Running) break;
    if (fixture.app.getDistanceMeters() >= targetDistance) break;
    const shipDistance = fixture.app.getDistanceMeters() + SHIP_COURSE_OFFSET;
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
    const error = targetX - shipX;
    const deadband = Math.max(lateralStep, 1e-6);
    if (error > deadband) setDirection(1);
    else if (error < -deadband) setDirection(-1);
    else setDirection(0);

    const xBefore = shipX;
    fixture.app.step(dt);
    steps += 1;
    if (direction !== 0) {
      const moved = Math.abs(fixture.app.ship.group.position.x - xBefore);
      if (moved > 1e-9) lateralStep = moved;
    }
    const distance = fixture.app.getDistanceMeters();
    if (distance > previousDistance) {
      topSpeed = Math.max(topSpeed, (distance - previousDistance) / dt);
    }
    previousDistance = distance;
  }
  setDirection(0);
  if (config.holdUp) releaseKey(fixture, 'ArrowUp');

  const state = fixture.app.game.getState();
  const completed = fixture.app.getCourseCompleted() === true;
  return {
    dt: Math.round((1 / dt) * 100) / 100,
    started,
    steps,
    seconds: Math.round(steps * dt * 10) / 10,
    distance: Math.round(fixture.app.getDistanceMeters() * 10) / 10,
    courseLength: plan.lengthMeters,
    state,
    courseCompleted: completed,
    completed: completed === true,
    endedBy: completed ? 'course-complete' : (state === GameState.GameOver ? 'collision' : 'step-budget'),
    topSpeed: Math.round(topSpeed * 100) / 100,
    finalLateralStep: Math.round(lateralStep * 1000) / 1000
  };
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
  const verdicts = entry.checks.filter((item) => !item.informational);
  entry.pass = verdicts.length > 0 && verdicts.every((item) => item.ok);
  entry.status = entry.pass ? 'PASS' : 'FAIL';
}

// ---------------------------------------------------------------------------
// Issue 1 — gate-side buoy colours: red (port/left) + green (starboard/right)
// ---------------------------------------------------------------------------

function issue1GateBuoys() {
  const entry = check(1, 'gate buoys: red-left / green-right pairs at every obstacle group');
  try {
    const three = createThreeStub();
    const course = createCourse(three, {});
    const plan = course.getPlan();
    const markers = collectCourseMarkers(course);
    const reports = gateSideReport(course, plan, markers);

    entry.checks.push({
      name: 'course plan carries obstacle groups to inspect',
      ok: reports.length >= 4 && plan.obstacles.length >= 4,
      detail: { groups: reports.length }
    });
    if (reports.length === 0) {
      entry.checks.push({ name: 'no obstacle groups: cannot judge buoy colours', ok: false });
      finishIssue(entry);
      return;
    }

    const missingSide = [];
    const wrongColour = [];
    for (const report of reports) {
      if (report.left.length === 0 || report.right.length === 0) {
        missingSide.push({ distance: report.distance, left: report.left.length, right: report.right.length });
        continue;
      }
      const leftAllRed = report.left.every((item) => item.family === 'red');
      const rightAllGreen = report.right.every((item) => item.family === 'green');
      if (!leftAllRed || !rightAllGreen) {
        wrongColour.push({ distance: report.distance, left: report.left, right: report.right });
      }
    }

    entry.checks.push({
      name: 'every obstacle group carries a buoy on BOTH sides of its gap (not a boulder)',
      ok: missingSide.length === 0,
      detail: {
        groups: reports.length,
        missingSides: missingSide.length,
        sample: missingSide.slice(0, 6)
      }
    });
    entry.checks.push({
      name: 'every left (port) buoy is red and every right (starboard) buoy is green',
      ok: wrongColour.length === 0,
      detail: { groups: reports.length, wrong: wrongColour.length, sample: wrongColour.slice(0, 6) }
    });

    // The first gate (the first obstacle group, d = 280 m on the default
    // plan) must read red-left / green-right: on the base it was log+log and
    // rendered two green buoys.
    const first = reports[0];
    const firstOk = first.left.length > 0 && first.right.length > 0
      && first.left.every((item) => item.family === 'red')
      && first.right.every((item) => item.family === 'green');
    entry.checks.push({
      name: 'first gate reads red-left / green-right',
      ok: firstOk,
      detail: { firstGate: first }
    });

    // Checkpoint gate frames keep their red/green buoy pairs too (the round-3
    // pairing): reported and gated so a colour refactor cannot drop them.
    const checkpointReports = gateCheckpointReport(plan, markers);
    const checkpointBad = checkpointReports.filter((report) =>
      report.left.length === 0 || report.right.length === 0
      || !report.left.every((family) => family === 'red')
      || !report.right.every((family) => family === 'green'));
    entry.checks.push({
      name: 'checkpoint gates keep red-left / green-right buoy pairs',
      ok: checkpointReports.length > 0 && checkpointBad.length === 0,
      detail: { gates: checkpointReports.length, bad: checkpointBad.slice(0, 3) }
    });

    // Deterministic across seeds: colour-by-side is a property of the
    // generator/build, not one roll.
    const seedFailures = [];
    let seedsChecked = 0;
    for (let seed = 1; seed <= 5; seed += 1) {
      const seedPlan = generateCoursePlan({ seed, lengthMeters: 2500 });
      const seedCourse = createCourse(createThreeStub(), { plan: seedPlan });
      const seedReports = gateSideReport(seedCourse, seedPlan, collectCourseMarkers(seedCourse));
      seedsChecked += 1;
      for (const report of seedReports) {
        const ok = report.left.length > 0 && report.right.length > 0
          && report.left.every((item) => item.family === 'red')
          && report.right.every((item) => item.family === 'green');
        if (!ok && seedFailures.length < 6) {
          seedFailures.push({ seed, distance: report.distance, left: report.left, right: report.right });
        }
      }
    }
    entry.checks.push({
      name: 'red-left / green-right pairing holds across 5 seeds',
      ok: seedFailures.length === 0,
      detail: { seedsChecked, failures: seedFailures }
    });
    entry.note('rendered gate frames: test/evidence/r4/captures/gate-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 2 — game over -> start splash flow (initials entry kept)
// ---------------------------------------------------------------------------

function issue2GameOverSplash() {
  const entry = check(2, 'game over keeps initials entry, then returns to the start splash (not a running game)');
  try {
    const storage = createMemoryStorage();
    const fixture = startApp({
      courseLengthMeters: 3500,
      createScoreStore: () => createScoreStore({ storage })
    });
    const nodes = fixture.documentNode.nodes;
    const overlay = nodes['#start-overlay'];
    const startButton = nodes['#start-button'];
    const panel = nodes['#game-over-panel'];

    // Boot: the splash is up, nothing runs.
    entry.checks.push({
      name: 'boot shows the start splash and no run',
      ok: fixture.app.game.getState() === GameState.Boot
        && overlay.hidden === false && panel.hidden === true
        && fixture.app.getDistanceMeters() === 0,
      detail: {
        state: fixture.app.game.getState(),
        startOverlayHidden: overlay.hidden,
        gameOverPanelHidden: panel.hidden,
        distance: fixture.app.getDistanceMeters()
      }
    });

    // Start press begins the run and hides the splash.
    pressStart(fixture);
    entry.checks.push({
      name: 'start press begins the run and dismisses the splash',
      ok: fixture.app.game.getState() === GameState.Running
        && overlay.hidden === true && panel.hidden === true,
      detail: {
        state: fixture.app.game.getState(),
        startOverlayHidden: overlay.hidden,
        gameOverPanelHidden: panel.hidden
      }
    });

    // Run a little, then end it.
    for (let i = 0; i < 30; i += 1) fixture.app.step(1 / 60);
    fixture.app.game.addScore(420);
    fixture.app.game.gameOver();
    entry.checks.push({
      name: 'game over opens the initials panel (splash stays hidden)',
      ok: fixture.app.game.getState() === GameState.GameOver
        && panel.hidden === false && overlay.hidden === true
        && nodes['#final-score'].textContent === 'Score: 420',
      detail: {
        state: fixture.app.game.getState(),
        gameOverPanelHidden: panel.hidden,
        startOverlayHidden: overlay.hidden,
        finalScore: nodes['#final-score'].textContent
      }
    });

    // Submit initials: the score is recorded once and the START SPLASH
    // returns — the run does NOT restart into a running game.
    nodes['#initials-input'].value = 'abc';
    nodes['#initials-form'].dispatch('submit', { preventDefault() {} });
    const tableAfterSubmit = createScoreStore({ storage }).list();
    entry.checks.push({
      name: 'submitting initials records exactly one normalized entry',
      ok: tableAfterSubmit.length === 1
        && tableAfterSubmit[0].name === 'ABC' && tableAfterSubmit[0].score === 420,
      detail: { table: tableAfterSubmit }
    });
    const distanceAtSplash = fixture.app.getDistanceMeters();
    fixture.app.step(1 / 60);
    fixture.app.step(1 / 60);
    entry.checks.push({
      name: 'submitting initials returns to the start splash and STOPS the run',
      ok: fixture.app.game.getState() === GameState.GameOver
        && panel.hidden === true
        && overlay.hidden === false
        && fixture.app.getDistanceMeters() === distanceAtSplash,
      detail: {
        state: fixture.app.game.getState(),
        gameOverPanelHidden: panel.hidden,
        startOverlayHidden: overlay.hidden,
        distanceAtSplash,
        distanceAfterSteps: fixture.app.getDistanceMeters()
      }
    });

    // The Start press at the splash begins the next run with clean state.
    pressStart(fixture);
    const freshState = {
      state: fixture.app.game.getState(),
      startOverlayHidden: overlay.hidden,
      distance: fixture.app.getDistanceMeters(),
      score: fixture.app.game.getScore(),
      level: fixture.app.game.getLevel(),
      courseZ: fixture.app.course.group.position.z
    };
    entry.checks.push({
      name: 'start press at the returned splash begins a clean run',
      ok: freshState.state === GameState.Running
        && freshState.startOverlayHidden === true
        && freshState.distance === 0 && freshState.score === 0
        && freshState.level === 1 && freshState.courseZ === 0,
      detail: freshState
    });
    fixture.app.step(1 / 60);
    entry.checks.push({
      name: 'the next run advances again',
      ok: fixture.app.getDistanceMeters() > 0
        && fixture.app.game.getState() === GameState.Running,
      detail: {
        distance: Math.round(fixture.app.getDistanceMeters() * 1000) / 1000,
        state: fixture.app.game.getState()
      }
    });
    entry.checks.push({
      name: 'no duplicate score entry is created by the splash round-trip',
      ok: createScoreStore({ storage }).list().length === 1,
      detail: { entries: createScoreStore({ storage }).list().length }
    });

    // --- Second run: the play-again path (Enter at the game-over panel) -----
    // records a default RUNNER entry and lands on the SPLASH, not a run.
    fixture.app.game.addScore(90);
    fixture.app.game.gameOver();
    const eventsBefore = fixture.audioStub.events.length;
    fixture.documentNode.dispatch('keydown', { key: 'Enter', target: { tagName: 'BODY' }, preventDefault() {} });
    fixture.documentNode.dispatch('keyup', { key: 'Enter' });
    const tableAfterEnter = createScoreStore({ storage }).list();
    entry.checks.push({
      name: 'Enter at the game-over panel records a default entry and lands on the splash',
      ok: fixture.app.game.getState() === GameState.GameOver
        && panel.hidden === true && overlay.hidden === false
        && tableAfterEnter.length === 2
        && fixture.audioStub.events.length >= eventsBefore,
      detail: {
        state: fixture.app.game.getState(),
        gameOverPanelHidden: panel.hidden,
        startOverlayHidden: overlay.hidden,
        entries: tableAfterEnter.length
      }
    });
    // Enter at the SPLASH starts the next run (the secondary start path).
    fixture.documentNode.dispatch('keydown', { key: 'Enter', target: { tagName: 'BODY' }, preventDefault() {} });
    fixture.documentNode.dispatch('keyup', { key: 'Enter' });
    entry.checks.push({
      name: 'Enter at the returned splash begins the next run',
      ok: fixture.app.game.getState() === GameState.Running && overlay.hidden === true,
      detail: { state: fixture.app.game.getState(), startOverlayHidden: overlay.hidden }
    });

    // --- Shipped markup carries the real selectors -------------------------
    const page = sourceText('index.html');
    const hasOverlay = /id="start-overlay"|id='start-overlay'/.test(page);
    const hasButton = /id="start-button"|id='start-button'/.test(page);
    entry.checks.push({
      name: 'index.html ships #start-overlay and #start-button (the selectors app.js binds)',
      ok: hasOverlay && hasButton,
      detail: { hasOverlay, hasButton }
    });
    // Source-level guard: handleStartPress accepts GameOver (the returned
    // splash) as well as Boot, and the round-4 app.js has no 9.8 m/s cap.
    const appSource = sourceText('src/app.js');
    const acceptsGameOver = /state\s*!==\s*GameState\.Boot\s*&&\s*state\s*!==\s*GameState\.GameOver/.test(appSource)
      || /getState\(\)\s*!==\s*GameState\.Boot\s*&&\s*game\.getState\(\)\s*!==\s*GameState\.GameOver/.test(appSource);
    entry.checks.push({
      name: 'app.js binds #start-overlay / #start-button and accepts GameOver on starting a run',
      ok: /#start-overlay/.test(appSource) && /#start-button/.test(appSource) && acceptsGameOver,
      detail: {
        overlaySelector: /#start-overlay/.test(appSource),
        buttonSelector: /#start-button/.test(appSource),
        acceptsGameOver
      }
    });
    entry.note('rendered splash frames: test/evidence/r4/captures/splash-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 3 — wake world-space invariance: turning does not rotate the ribbon
// ---------------------------------------------------------------------------

function issue3WakeWorldSpace() {
  const entry = check(3, 'wake ribbon lives in world space: turning bends the trail without rotating it');
  try {
    const three = createThreeStub();
    const shipModule = loadModule('src/ship.js', ['createShip']);
    const ship = shipModule.createShip(three);
    ship.group.position.set(0, 0, -6);

    // Locate the wake mesh: the uFoamColor surface mesh that is NOT a
    // THREEE.PlaneGeometry (bow foam and bow spray are planes; the wake is a
    // rebuilt BufferGeometry ribbon).
    function findWake() {
      let wake = null;
      ship.group.traverse((obj) => {
        if (!obj.isMesh || !obj.geometry || !obj.material) return;
        const uniforms = obj.material.uniforms;
        if (!uniforms || uniforms.uFoamColor === undefined) return;
        if (obj.geometry.kind === 'plane') return;
        if (!obj.geometry.attributes || !obj.geometry.attributes.position) return;
        if (wake === null) wake = obj;
      });
      return wake;
    }
    const wake = findWake();
    if (!wake) {
      entry.checks.push({
        name: 'wake ribbon mesh located (rebuilt BufferGeometry with uFoamColor)',
        ok: false,
        detail: 'no non-plane uFoamColor mesh with a position attribute under ship.group'
      });
      finishIssue(entry);
      return;
    }
    entry.checks.push({
      name: 'wake ribbon mesh located',
      ok: true,
      informational: true,
      detail: {
        geometryKind: wake.geometry.kind,
        attributes: Object.keys(wake.geometry.attributes)
      }
    });

    // Ancestors of the wake (the ship group carries the steering rotation on
    // the base) must never rotate: the ribbon is parented to unrotated nodes.
    function ancestorRotations(mesh) {
      const rotations = [];
      let node = mesh;
      while (node) {
        rotations.push({
          name: node.name || (node === mesh ? 'wake' : 'group'),
          x: node.rotation ? node.rotation.x : 0,
          y: node.rotation ? node.rotation.y : 0,
          z: node.rotation ? node.rotation.z : 0
        });
        node = node.parent || null;
      }
      return rotations;
    }
    const restRotations = ancestorRotations(wake);

    // Drive a realistic turn: 60 straight frames, 150 frames hard right while
    // the ship translates laterally (as app.js steers group.position.x), then
    // 90 frames hard left. 1/60 s steps.
    const dt = 1 / 60;
    let t = 0;
    const lateralStep = 0.15;
    const run = (frames, turn, dx) => {
      for (let i = 0; i < frames; i += 1) {
        t += dt;
        ship.group.position.x += dx;
        ship.update(t, { speed: 1, turn });
      }
    };
    run(60, 0, 0);
    run(150, 1, lateralStep);
    run(90, -1, -lateralStep);

    const turnRotations = ancestorRotations(wake);
    // A static axis orientation (the old flat-lying quad's rotation.x = -90°)
    // is NOT steering: the gate is that STEERING never changes any ancestor's
    // or the mesh's own rotation, so the ribbon can never be dragged around
    // the bow by the yaw.
    const steerRotated = [];
    for (let i = 0; i < turnRotations.length; i += 1) {
      const before = restRotations[i];
      const after = turnRotations[i];
      const delta = Math.max(
        Math.abs(after.x - before.x),
        Math.abs(after.y - before.y),
        Math.abs(after.z - before.z)
      );
      if (delta > 1e-9) steerRotated.push({ name: after.name, delta: round(delta, 4), after });
    }
    entry.checks.push({
      name: 'steering never rotates the wake ribbon or any of its ancestors (world-aligned XZ)',
      ok: steerRotated.length === 0,
      detail: {
        restRotations,
        changed: steerRotated,
        shipAnchorRotation: ship.group.rotation ? {
          x: round(ship.group.rotation.x, 3),
          y: round(ship.group.rotation.y, 3),
          z: round(ship.group.rotation.z, 3)
        } : null
      }
    });

    // Read the ribbon vertices in WORLD space (full ancestor transform: the
    // own rotation/position and every parent's).
    const position = wake.geometry.attributes && wake.geometry.attributes.position;
    const array = position && position.array ? position.array : [];
    const stride = position ? position.itemSize || 3 : 3;
    if (array.length < 12) {
      entry.checks.push({ name: 'wake ribbon has rows to inspect', ok: false, detail: { floats: array.length } });
      finishIssue(entry);
      return;
    }
    const rowCount = Math.floor(array.length / (2 * stride));
    const rows = [];
    for (let row = 0; row < rowCount; row += 1) {
      const a = row * 2 * stride;
      const b = a + stride;
      const worldA = worldPoint(wake, array[a], array[a + 1], array[a + 2]);
      const worldB = worldPoint(wake, array[b], array[b + 1], array[b + 2]);
      rows.push({
        ax: worldA.x, ay: worldA.y, az: worldA.z,
        bx: worldB.x, by: worldB.y, bz: worldB.z
      });
    }

    // Rows are across-world-X bands: both vertices of a row share world z and
    // y and differ only in x. (A ribbon whose local axes follow the hull fails
    // here as soon as the hull is rotated.)
    const misalignedRows = rows.filter((row) =>
      Math.abs(row.az - row.bz) > 1e-6
      || Math.abs(row.ay - row.by) > 1e-6
      || Math.abs(row.bx - row.ax) < 0.2);
    entry.checks.push({
      name: 'every ribbon row spans world X at constant world Z (never rotated with the hull)',
      ok: misalignedRows.length === 0,
      detail: { rows: rows.length, misaligned: misalignedRows.length, sample: misalignedRows.slice(0, 3) }
    });

    // The ribbon streams aft: world z increases down the rows.
    let monotone = true;
    for (let i = 1; i < rows.length; i += 1) {
      const previous = (rows[i - 1].az + rows[i - 1].bz) / 2;
      const current = (rows[i].az + rows[i].bz) / 2;
      if (!(current > previous - 1e-9)) monotone = false;
    }
    entry.checks.push({
      name: 'ribbon rows run downstream in world z (stern row first)',
      ok: monotone,
      detail: {
        firstRowZ: rows.length ? Math.round(((rows[0].az + rows[0].bz) / 2) * 100) / 100 : null,
        lastRowZ: rows.length ? Math.round(((rows[rows.length - 1].az + rows[rows.length - 1].bz) / 2) * 100) / 100 : null
      }
    });

    // The trail stays on the water where the stern HAS BEEN: after the turn,
    // the far end of the ribbon lags behind the near end laterally (the ribbon
    // bends in world space) and its far rows still sit near the pre-turn lane.
    const nearX = rows.length ? (rows[0].ax + rows[0].bx) / 2 : 0;
    const farX = rows.length ? (rows[rows.length - 1].ax + rows[rows.length - 1].bx) / 2 : 0;
    const lag = nearX - farX;
    entry.checks.push({
      name: 'turning bends the trail in world space (far end lags the stern lane)',
      ok: lag > 0.5,
      detail: {
        nearX: Math.round(nearX * 100) / 100,
        farX: Math.round(farX * 100) / 100,
        lag: Math.round(lag * 100) / 100,
        shipX: Math.round(ship.group.position.x * 100) / 100
      }
    });

    // World-space anchor: the ribbon's stern row tracks the ship's world x,
    // not a rotated hull-local offset. (The stern is the yawed hull point, so
    // it may sit up to about a hull length off the group anchor.)
    const sternRowX = rows.length ? (rows[0].ax + rows[0].bx) / 2 : 0;
    entry.checks.push({
      name: 'stern row stays anchored to the ship in world space',
      ok: Math.abs(sternRowX - ship.group.position.x) < 4,
      detail: {
        sternRowX: Math.round(sternRowX * 100) / 100,
        shipX: Math.round(ship.group.position.x * 100) / 100
      }
    });

    // Speed-sensation: the ribbon lengthens at full throttle vs coasting.
    const lengthAt = (speed) => {
      const probe = shipModule.createShip(createThreeStub());
      probe.group.position.set(0, 0, -6);
      let target = null;
      probe.group.traverse((obj) => {
        if (target || !obj.isMesh || !obj.geometry || !obj.material) return;
        const uniforms = obj.material.uniforms;
        if (!uniforms || uniforms.uFoamColor === undefined) return;
        if (obj.geometry.kind === 'plane') return;
        if (!obj.geometry.attributes || !obj.geometry.attributes.position) return;
        target = obj;
      });
      if (!target) return null;
      for (let i = 1; i <= 90; i += 1) probe.update(i / 60, { speed, turn: 0 });
      const arr = target.geometry.attributes.position.array;
      const probeStride = target.geometry.attributes.position.itemSize || 3;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i + 2 < arr.length; i += probeStride) {
        const world = worldPoint(target, arr[i], arr[i + 1], arr[i + 2]);
        if (world.z < minZ) minZ = world.z;
        if (world.z > maxZ) maxZ = world.z;
      }
      return maxZ - minZ;
    };
    const cruiseLength = lengthAt(0.5);
    const fullLength = lengthAt(1);
    entry.checks.push({
      name: 'wake lengthens with throttle (speed cue: Up vs coasting reads)',
      ok: cruiseLength !== null && fullLength !== null && fullLength > cruiseLength * 1.3,
      detail: { cruiseLength, fullLength }
    });
    entry.note('rendered wake frames: test/evidence/r4/captures/wake-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 4 — live speed ramp (no flat 9.8 m/s cap) + steering scaled with speed
// ---------------------------------------------------------------------------

function round(value, places) {
  const factor = Math.pow(10, places === undefined ? 2 : places);
  return Math.round(value * factor) / factor;
}

function issue4SpeedAndSteering() {
  const entry = check(4, 'speed ramp is live (no 9.8 m/s cap) and lateral steering scales with forward speed');
  try {
    const dt = 1 / 60;

    // --- Speed ramp: clean course, Up held (full throttle). ---------------
    // A clean (obstacle-free) plan lets the ramp be sampled at distance
    // without a bot in the loop: the gate is the speed law, not survival.
    const rampFixture = startApp({ courseLengthMeters: 4000, clean: true });
    pressStart(rampFixture);
    steer(rampFixture, 'ArrowUp');
    const samples = {}; // distance bucket -> speed
    const buckets = [100, 500, 1000, 1500, 2000, 2500, 3000];
    let nextBucket = 0;
    let previous = rampFixture.app.getDistanceMeters();
    let guard = 0;
    while (nextBucket < buckets.length && guard < 200000) {
      rampFixture.app.step(dt);
      guard += 1;
      const distance = rampFixture.app.getDistanceMeters();
      const speed = (distance - previous) / dt;
      previous = distance;
      if (distance >= buckets[nextBucket]) {
        samples[buckets[nextBucket]] = { speed, distance };
        nextBucket += 1;
      }
    }
    releaseKey(rampFixture, 'ArrowUp');
    const speedAt = (bucket) => (samples[bucket] ? samples[bucket].speed : null);
    const rampReport = buckets.map((bucket) => ({
      distance: bucket,
      speed: samples[bucket] ? round(samples[bucket].speed, 2) : null
    }));
    entry.checks.push({
      name: 'speed samples collected across the ramp (Up held, clean course)',
      ok: buckets.every((bucket) => speedAt(bucket) !== null),
      detail: { ramp: rampReport }
    });

    const baseSpeed = speedAt(100);
    entry.checks.push({
      name: 'base current is the round-4 9.6 m/s (full throttle)',
      ok: baseSpeed !== null && baseSpeed > 9.2 && baseSpeed < 10.2,
      detail: { baseSpeed: baseSpeed === null ? null : round(baseSpeed, 3) }
    });
    entry.checks.push({
      name: 'ramp is live past 1 km: speed exceeds the old 9.8 m/s cap',
      ok: speedAt(1000) !== null && speedAt(1000) > 12.0,
      detail: { speedAt1000: speedAt(1000) === null ? null : round(speedAt(1000), 2) }
    });
    entry.checks.push({
      name: 'speed keeps growing to 2 km+ (uncapped: > 16 m/s at 2 km)',
      ok: speedAt(2000) !== null && speedAt(2000) > 16.0,
      detail: { speedAt2000: speedAt(2000) === null ? null : round(speedAt(2000), 2) }
    });
    const monotone = speedAt(500) !== null && speedAt(1000) !== null && speedAt(1500) !== null
      && speedAt(2000) !== null && speedAt(2500) !== null
      && speedAt(1000) > speedAt(500)
      && speedAt(1500) > speedAt(1000)
      && speedAt(2000) > speedAt(1500)
      && speedAt(2500) > speedAt(2000) * 0.999;
    entry.checks.push({
      name: 'ramp increases with distance (500 -> 1000 -> 1500 -> 2000 -> 2500 m)',
      ok: monotone,
      detail: { ramp: rampReport }
    });
    entry.checks.push({
      name: 'ramp stays in a playable band (<= 22 m/s at 3 km)',
      ok: speedAt(3000) !== null && speedAt(3000) <= 22,
      detail: { speedAt3000: speedAt(3000) === null ? null : round(speedAt(3000), 2) }
    });

    // --- Up-key contrast: 1.0 vs 0.5 throttle on top of the live ramp -----
    const coastFixture = startApp({ courseLengthMeters: 4000, clean: true });
    pressStart(coastFixture);
    const coastSamples = {};
    let coastNext = 0;
    const coastBuckets = [300, 1500];
    let coastPrevious = coastFixture.app.getDistanceMeters();
    let coastGuard = 0;
    while (coastNext < coastBuckets.length && coastGuard < 200000) {
      coastFixture.app.step(dt);
      coastGuard += 1;
      const distance = coastFixture.app.getDistanceMeters();
      const speed = (distance - coastPrevious) / dt;
      coastPrevious = distance;
      if (distance >= coastBuckets[coastNext]) {
        coastSamples[coastBuckets[coastNext]] = speed;
        coastNext += 1;
      }
    }
    // Rerun the Up-held fixture? Reuse the ramp samples at the same buckets:
    // the ramp sample at 500 m is close enough to 300 m to read the throttle
    // ratio against the coasting run at 300 m; the 1500 m bucket is exact.
    const coastAt300 = coastSamples[300];
    const coastAt1500 = coastSamples[1500];
    // Up-held equivalents: run a second short fixture sampling 300 m and
    // 1500 m exactly so the ratio is measured at the same distances.
    const upFixture = startApp({ courseLengthMeters: 4000, clean: true });
    pressStart(upFixture);
    steer(upFixture, 'ArrowUp');
    const upSamples = {};
    let upNext = 0;
    const upBuckets = [300, 1500];
    let upPrevious = upFixture.app.getDistanceMeters();
    let upGuard = 0;
    while (upNext < upBuckets.length && upGuard < 200000) {
      upFixture.app.step(dt);
      upGuard += 1;
      const distance = upFixture.app.getDistanceMeters();
      const speed = (distance - upPrevious) / dt;
      upPrevious = distance;
      if (distance >= upBuckets[upNext]) {
        upSamples[upBuckets[upNext]] = speed;
        upNext += 1;
      }
    }
    releaseKey(upFixture, 'ArrowUp');
    const ratio300 = coastAt300 ? upSamples[300] / coastAt300 : null;
    const ratio1500 = coastAt1500 ? upSamples[1500] / coastAt1500 : null;
    entry.checks.push({
      name: 'Up vs coasting throttle contrast is ~2x at the start and deep in the run',
      ok: ratio300 !== null && ratio1500 !== null
        && ratio300 > 1.75 && ratio300 < 2.25
        && ratio1500 > 1.75 && ratio1500 < 2.25,
      detail: {
        at300: { up: round(upSamples[300] || 0, 2), coast: round(coastAt300 || 0, 2), ratio: round(ratio300 || 0, 3) },
        at1500: { up: round(upSamples[1500] || 0, 2), coast: round(coastAt1500 || 0, 2), ratio: round(ratio1500 || 0, 3) }
      }
    });

    // --- Steering scales with forward speed --------------------------------
    // Measure lateral speed at the base current and at ~2 km on clean runs.
    function lateralProbe(startAtDistance) {
      const fixture = startApp({ courseLengthMeters: 4000, clean: true });
      pressStart(fixture);
      steer(fixture, 'ArrowUp');
      let guardCount = 0;
      while (fixture.app.getDistanceMeters() < startAtDistance && guardCount < 200000) {
        fixture.app.step(dt);
        guardCount += 1;
      }
      // Hold Up through the measurement (full throttle): the calibration's
      // "lateral steering 0.9 x forward speed" is stated at the run's own
      // speed, and the ratio must be the same at every distance.
      const xBefore = fixture.app.ship.group.position.x;
      const dBefore = fixture.app.getDistanceMeters();
      steer(fixture, 'ArrowRight');
      const frames = 12;
      for (let i = 0; i < frames; i += 1) fixture.app.step(dt);
      releaseKey(fixture, 'ArrowRight');
      releaseKey(fixture, 'ArrowUp');
      const lateral = fixture.app.ship.group.position.x - xBefore;
      const forward = fixture.app.getDistanceMeters() - dBefore;
      const seconds = frames * dt;
      return {
        lateralSpeed: lateral / seconds,
        forwardSpeed: forward / seconds,
        ratio: lateral / forward,
        distance: dBefore
      };
    }
    const baseProbe = lateralProbe(20);
    const highProbe = lateralProbe(2000);
    entry.checks.push({
      name: 'lateral velocity is ~0.9 x forward speed at the base current',
      ok: baseProbe.ratio > 0.80 && baseProbe.ratio < 1.00,
      detail: {
        atDistance: round(baseProbe.distance, 1),
        lateralSpeed: round(baseProbe.lateralSpeed, 2),
        forwardSpeed: round(baseProbe.forwardSpeed, 2),
        ratio: round(baseProbe.ratio, 3)
      }
    });
    entry.checks.push({
      name: 'lateral velocity is ~0.9 x forward speed at 2 km (steering-per-metre ratio held)',
      ok: highProbe.ratio > 0.80 && highProbe.ratio < 1.00,
      detail: {
        atDistance: round(highProbe.distance, 1),
        lateralSpeed: round(highProbe.lateralSpeed, 2),
        forwardSpeed: round(highProbe.forwardSpeed, 2),
        ratio: round(highProbe.ratio, 3)
      }
    });
    entry.checks.push({
      name: 'lateral speed scales with speed (deep-run steering is > 1.5x the base 7 m/s-class authority)',
      ok: highProbe.lateralSpeed > baseProbe.lateralSpeed * 1.5
        && highProbe.lateralSpeed > 10.5,
      detail: {
        baseLateralSpeed: round(baseProbe.lateralSpeed, 2),
        deepLateralSpeed: round(highProbe.lateralSpeed, 2),
        scale: round(highProbe.lateralSpeed / baseProbe.lateralSpeed, 3)
      }
    });
    entry.checks.push({
      name: 'the old fixed 7 m/s lateral authority is gone',
      ok: Math.abs(highProbe.lateralSpeed - 7) > 1.5 && highProbe.lateralSpeed > 7,
      detail: { deepLateralSpeed: round(highProbe.lateralSpeed, 2) }
    });

    // --- Visual speed cue: HUD data-speed / data-boost + status readout ---
    // The Up-vs-coast contrast must also be readable from the DOM: app.js
    // tags #hud with data-speed (m/s) and data-boost (true only while Up is
    // held) and writes the live speed into the #status readout.
    const cueFixture = startApp({ courseLengthMeters: 4000, clean: true });
    pressStart(cueFixture);
    const cueHud = cueFixture.documentNode.nodes['#hud'];
    const cueStatus = cueFixture.documentNode.nodes['#status'];
    for (let i = 0; i < 600; i += 1) cueFixture.app.step(dt); // coast ~5 s
    const coastCue = {
      speed: parseFloat(cueHud.attributes['data-speed']),
      boost: cueHud.attributes['data-boost'],
      status: cueStatus.textContent
    };
    steer(cueFixture, 'ArrowUp');
    for (let i = 0; i < 120; i += 1) cueFixture.app.step(dt); // Up held ~2 s
    const upCue = {
      speed: parseFloat(cueHud.attributes['data-speed']),
      boost: cueHud.attributes['data-boost'],
      status: cueStatus.textContent
    };
    releaseKey(cueFixture, 'ArrowUp');
    entry.checks.push({
      name: 'speed cue reads from the HUD/status: data-speed + data-boost flip with Up, status carries m/s',
      ok: Number.isFinite(coastCue.speed) && Number.isFinite(upCue.speed)
        && coastCue.boost === 'false' && upCue.boost === 'true'
        && upCue.speed > coastCue.speed * 1.5
        && /m\/s/.test(upCue.status) && /m\/s/.test(coastCue.status),
      detail: {
        coast: { speed: coastCue.speed, boost: coastCue.boost, status: coastCue.status },
        up: { speed: upCue.speed, boost: upCue.boost, status: upCue.status }
      }
    });

    // Source-level guard: the 9.8 m/s safety cap expression must be gone.
    const appSource = sourceText('src/app.js');
    entry.checks.push({
      name: 'src/app.js no longer clamps the ramp with the 1.4x lateral-speed safety cap',
      ok: !/safetyCap/.test(appSource) && !/LATERAL_SPEED_METERS_PER_SECOND\s*\*\s*1\.4/.test(appSource),
      detail: {
        safetyCapMention: /safetyCap/.test(appSource),
        fixedLateralConstant: /LATERAL_SPEED_METERS_PER_SECOND\s*=\s*7/.test(appSource)
      }
    });
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 5 — water shader structure
// ---------------------------------------------------------------------------

function issue5WaterShader() {
  const entry = check(5, 'water surface: flow streaks, crests, sparkles, bank foam; no milky wash');
  try {
    const source = sourceText('src/water.js');
    // The shaders are named consts (`const RIVER_FRAGMENT_SHADER = /* glsl */ `…``)
    // referenced by `fragmentShader: NAME`; resolve the river surface's
    // fragment shader through that indirection instead of matching one
    // literal site (round-3's regex broke as soon as the shader moved).
    const shaderConsts = {};
    const constPattern = /const\s+([A-Z0-9_]+)\s*=\s*\/\* glsl \*\/\s*`([\s\S]*?)`;/g;
    let match = constPattern.exec(source);
    while (match !== null) {
      shaderConsts[match[1]] = match[2];
      match = constPattern.exec(source);
    }
    const fragmentRefs = [];
    const refPattern = /fragmentShader:\s*([A-Za-z0-9_`'"]+)/g;
    let refMatch = refPattern.exec(source);
    while (refMatch !== null) {
      const ref = refMatch[1];
      if (shaderConsts[ref]) fragmentRefs.push({ name: ref, source: shaderConsts[ref] });
      refMatch = refPattern.exec(source);
    }
    // The river surface is the fragment shader that declares the water
    // uniforms (uWaterColor + uScroll); the bow-foam shader is the other.
    const river = fragmentRefs.find((item) => /uWaterColor/.test(item.source) && /uScroll/.test(item.source))
      || fragmentRefs.find((item) => /uWaterColor/.test(item.source))
      || null;
    const fragment = river ? river.source : '';
    entry.checks.push({
      name: 'water fragment shader located',
      ok: fragment.length > 400,
      detail: {
        characters: fragment.length,
        shaderConst: river ? river.name : null,
        candidates: fragmentRefs.map((item) => item.name)
      }
    });
    if (fragment.length < 400) {
      finishIssue(entry);
      return;
    }
    // Split into statements so each near-white use can be judged in context.
    const statements = fragment.split(';').map((item) => item.trim()).filter((item) => item.length > 0);

    // --- No milky wash -----------------------------------------------------
    const nearWhiteMix = /mix\([^;]*vec3\(\s*(?:0?\.\d+|1(?:\.0+)?)\s*,\s*(?:0?\.\d+|1(?:\.0+)?)\s*,\s*1(?:\.0+)?\s*\)/;
    const milkedStatements = statements.filter((statement) =>
      nearWhiteMix.test(statement) && !/foam|sparkle|whitecap|glint/i.test(statement));
    entry.checks.push({
      name: 'no milky near-white body wash: near-white mixes only feed foam / sparkle',
      ok: milkedStatements.length === 0,
      detail: { offenders: milkedStatements.slice(0, 4) }
    });
    entry.checks.push({
      name: 'the old two-layer white streak wash is gone',
      ok: !/streak\s*\*\s*0\.30/.test(fragment)
        && !/smoothstep\(0\.66,\s*0\.90,\s*streak2\)/.test(fragment),
      detail: null
    });

    // --- Depth + caustics (replaces flat blue) ----------------------------
    entry.checks.push({
      name: 'depth basin: body colour varies from deep channel to shallow banks',
      ok: /depth/i.test(fragment) && /shallow/i.test(fragment) && /deep/i.test(fragment),
      detail: null
    });

    // --- Flow-aligned streak structure with real contrast -----------------
    const hasRidge = /ridge/i.test(fragment);
    const hasTrough = /trough/i.test(fragment);
    entry.checks.push({
      name: 'flow streaks: lit ridges AND dark troughs (real contrast, follows the flow)',
      ok: /streak/i.test(fragment) && hasRidge && hasTrough,
      detail: { ridge: hasRidge, trough: hasTrough }
    });

    // --- Travelling crests -------------------------------------------------
    entry.checks.push({
      name: 'travelling crests: a wind/wave phase driven by the flow and time',
      ok: /crest/i.test(fragment)
        && /sin\s*\(\s*crest|crestPhase|crestWave/i.test(fragment),
      detail: null
    });

    // --- Sparkles ----------------------------------------------------------
    entry.checks.push({
      name: 'sparkle glints: sparse points with a twinkle clock',
      ok: /sparkle/i.test(fragment)
        && /sin\s*\(\s*uTime[^)]*spark|sparkClock/i.test(fragment),
      detail: null
    });

    // --- Irregular bank foam ----------------------------------------------
    entry.checks.push({
      name: 'irregular bank foam: lacy fringe / streamers / whitecaps at the banks',
      ok: /bankFoam|foamEdge/i.test(fragment)
        && /streamer|whitecap|lace/i.test(fragment),
      detail: null
    });

    // --- Runtime sanity: the real water module builds with the r4 stub -----
    const waterModule = loadModule('src/water.js', ['createWater']);
    const three = createThreeStub();
    const plan = generateCoursePlan({ lengthMeters: 500 });
    const water = waterModule.createWater(three, {
      centrelineAt: (distance) => plan.centrelineAt(distance),
      planHalfWidthMeters: plan.channelHalfWidthMeters,
      visualCentreAt: (distance) => plan.centrelineAt(distance),
      visualChannelHalfWidthMeters: 16
    });
    water.update(1.5, 120);
    entry.checks.push({
      name: 'createWater builds and updates headlessly (r4 THREE stub)',
      ok: !!water.mesh && typeof water.update === 'function',
      detail: { uniforms: water.mesh && water.mesh.material && water.mesh.material.uniforms
        ? Object.keys(water.mesh.material.uniforms) : null }
    });
    entry.note('rendered water frames: test/evidence/r4/captures/water-*.png (frame gate)');
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 6 — bot contract: 60 fps gap-follower completes 3500 m
// ---------------------------------------------------------------------------

function issue6BotContract() {
  const entry = check(6, 'bot contract: a 60 fps gap-follower completes the full 3500 m course');
  try {
    // 60 fps gap-follower (1/60 s step, deadband = one lateral step): the
    // round-4 gate. Up is NOT held (coasting throttle), matching the round-3
    // bot so the contract measures steering-per-metre, not throttle.
    const sixtyFixture = startApp({ courseLengthMeters: 3500 });
    pressStart(sixtyFixture);
    const sixty = driveGapBot(sixtyFixture, { dt: 1 / 60 });
    entry.checks.push({
      name: '60 fps gap-follower completes the full 3500 m course',
      ok: sixty.completed === true && sixty.distance >= 3500,
      detail: sixty
    });
    entry.checks.push({
      name: 'the bot runs the generated 3500 m course plan (evidence)',
      ok: true,
      informational: true,
      detail: {
        groups: sixtyFixture.plan.obstacles.length,
        lengthMeters: sixtyFixture.plan.lengthMeters
      }
    });

    // Up held: a second 60 fps contract with full throttle (faster, riskier).
    const sixtyUpFixture = startApp({ courseLengthMeters: 3500 });
    pressStart(sixtyUpFixture);
    const sixtyUp = driveGapBot(sixtyUpFixture, { dt: 1 / 60, holdUp: true });
    entry.checks.push({
      name: '60 fps gap-follower at full throttle (Up held) also completes 3500 m',
      ok: sixtyUp.completed === true,
      informational: true,
      detail: sixtyUp
    });

    // Extra seeds (evidence only): determinism of the contract across plans.
    const seedRuns = [];
    for (const seed of [2, 3]) {
      const seedFixture = startApp({ courseLengthMeters: 3500, seed });
      pressStart(seedFixture);
      seedRuns.push(Object.assign({ seed }, driveGapBot(seedFixture, { dt: 1 / 60 })));
    }
    entry.checks.push({
      name: '60 fps gap-follower on seeds 2 and 3 (evidence)',
      ok: true,
      informational: true,
      detail: seedRuns
    });

    // Coarse steps: REPORTED, never a gate. Calibration: 0.05 s dies ~2.06 km,
    // 0.1 s dies ~1.80 km — the old coarse bot cannot finish the harder course.
    const coarse = [];
    for (const fps of [20, 10]) {
      const fixture = startApp({ courseLengthMeters: 3500 });
      pressStart(fixture);
      coarse.push(Object.assign({ fps }, driveGapBot(fixture, { dt: 1 / fps })));
    }
    entry.checks.push({
      name: 'coarse-step bots (20 fps / 10 fps) reported — not a gate',
      ok: true,
      informational: true,
      detail: coarse
    });
    entry.note(`coarse bots: ${coarse.map((run) => `${run.fps} fps -> ${run.distance} m (${run.endedBy})`).join('; ')}`);
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 7 — difficulty calibration (density 4.0/100 m @ 2 km, gap 3.4,
// min gap 3.2, steerable hand-off k = 0.65)
// ---------------------------------------------------------------------------

function issue7DifficultyCalibration() {
  const entry = check(7, 'difficulty calibration: density 4.0/100 m at 2 km, gap 3.4, min gap 3.2, hand-off k 0.65');
  try {
    const plan = generateCoursePlan({ lengthMeters: 2500 });

    // The ramp TARGET at 2 km is the calibration statement; the observed
    // spawn density in a 200 m band is a binomial draw around it (one seed
    // swings 2.5-6.5 groups/100 m), so the observed gate is the MEAN over the
    // 25 seeds (and the default seed is reported for evidence).
    const targetDensity = obstacleDensityAtDistance(2000, plan.ramp) * 100;
    entry.checks.push({
      name: 'ramp target at 2 km is the calibrated 4.0 groups per 100 m',
      ok: targetDensity > 3.95 && targetDensity < 4.05,
      detail: { targetPer100m: round(targetDensity, 3), baseWas: 3.0 }
    });
    const densities = [];
    for (let seed = 1; seed <= 25; seed += 1) {
      densities.push(measureDensity(generateCoursePlan({ seed, lengthMeters: 2500 }), 2000, 2200));
    }
    const meanDensity = densities.reduce((sum, value) => sum + value, 0) / densities.length;
    entry.checks.push({
      name: 'observed 2 km density averages the calibrated 4.0 groups per 100 m (25 seeds)',
      ok: meanDensity > 3.7 && meanDensity < 4.4,
      detail: {
        meanPer100m: round(meanDensity, 3),
        defaultSeedPer100m: round(measureDensity(plan, 2000, 2200), 3),
        min: round(Math.min.apply(null, densities), 2),
        max: round(Math.max.apply(null, densities), 2),
        baseWas: 3.0
      }
    });
    entry.checks.push({
      name: 'the ramp is materially harder than the round-3 3.0/100 m at 2 km',
      ok: meanDensity > 3.3,
      detail: { meanPer100m: round(meanDensity, 3) }
    });

    // Gap width at 2 km (mean of the groups in the 1900-2100 m band).
    const band = plan.obstacles.filter((group) => group.distance >= 1900 && group.distance <= 2100);
    const meanGap = band.length
      ? band.reduce((sum, group) => sum + group.gapWidth, 0) / band.length : null;
    entry.checks.push({
      name: 'gap width at 2 km is the calibrated 3.4 m',
      ok: meanGap !== null && meanGap > 3.15 && meanGap < 3.65,
      detail: { meanGap: meanGap === null ? null : round(meanGap, 3), groups: band.length, baseWas: 4.2 }
    });

    const report = verifyCourseFairness(plan);
    const minObserved = report.measurements.minGapWidth;
    entry.checks.push({
      name: 'minimum gap floor is 3.2 m and no group goes below it',
      ok: plan.ramp.minGapWidthMeters >= 3.2 - 1e-9
        && plan.ramp.minGapWidthMeters <= 3.3
        && minObserved >= plan.ramp.minGapWidthMeters - 1e-9,
      detail: {
        rampMinGap: plan.ramp.minGapWidthMeters,
        measuredMinGap: round(minObserved, 3),
        baseWas: 4.0
      }
    });

    // Steerable hand-off (k = 0.65): the gap's ABSOLUTE centre may shift at
    // most k x usable travel (spacing - 2 x hull half-length) between
    // consecutive groups — the hull's lateral position is absolute, so this is
    // the distance it has to cover. The bound and the usable-travel definition
    // come from course.js's own exported rule, so the gate cannot drift from
    // the generator's contract.
    const expectedBound = 0.65 * usableTravelMeters(plan.crossSectionSpacingMeters, 2.9);
    entry.checks.push({
      name: 'hand-off bound is k = 0.65 x the usable travel (spacing - hull length)',
      ok: Math.abs(plan.ramp.maxGapJumpMeters - expectedBound) < 1e-6
        && Math.abs(plan.ramp.steerableHandoffFactor - 0.65) < 1e-9,
      detail: {
        rampBound: round(plan.ramp.maxGapJumpMeters, 4),
        expectedBound: round(expectedBound, 4),
        usableTravel: round(usableTravelMeters(plan.crossSectionSpacingMeters, 2.9), 3),
        k: plan.ramp.steerableHandoffFactor
      }
    });
    let worstRatio = 0;
    let worstPair = null;
    const overBudget = [];
    for (let i = 1; i < plan.obstacles.length; i += 1) {
      const previous = plan.obstacles[i - 1];
      const current = plan.obstacles[i];
      const spacing = current.distance - previous.distance;
      const allowed = steerableGapJumpMeters(spacing, plan.ramp);
      if (!(allowed > 0)) continue;
      const shift = Math.abs(current.gapCentre - previous.gapCentre);
      const ratio = shift / allowed;
      if (ratio > worstRatio) {
        worstRatio = ratio;
        worstPair = {
          distance: round(current.distance, 1),
          spacing: round(spacing, 2),
          shift: round(shift, 3),
          allowed: round(allowed, 3)
        };
      }
      if (ratio > 1 + 1e-9) overBudget.push({ distance: round(current.distance, 1), ratio: round(ratio, 3) });
    }
    entry.checks.push({
      name: 'steerable hand-off: every absolute gap-centre shift is <= k x usable travel (0.65 budget)',
      ok: overBudget.length === 0,
      detail: {
        worstRatio: round(worstRatio, 4),
        worstPair,
        overBudget: overBudget.slice(0, 4),
        kTarget: 0.65
      }
    });

    // Fairness holds on the calibrated plan itself.
    entry.checks.push({
      name: 'fairness report clean on the default 2500 m plan',
      ok: report.ok === true && report.violations.length === 0,
      detail: { violations: report.violations.slice(0, 3) }
    });
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
}

// ---------------------------------------------------------------------------
// Issue 8 — fairness regression (25 seeds x 2500 m, 0 violations)
// ---------------------------------------------------------------------------

function issue8Fairness() {
  const entry = check(8, 'fairness regression: 25 seeds x 2500 m, 0 violations');
  try {
    const results = [];
    let totalViolations = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed, lengthMeters: 2500 });
      const report = verifyCourseFairness(plan);
      totalViolations += report.violations.length;
      results.push({ seed, ok: report.ok, violations: report.violations.length, minGap: round(report.measurements.minGapWidth, 2) });
    }
    const failing = results.filter((item) => !item.ok);
    entry.checks.push({
      name: '25 seeds x 2500 m: zero fairness violations',
      ok: totalViolations === 0 && failing.length === 0,
      detail: { seeds: 25, totalViolations, failingSeeds: failing.slice(0, 5) }
    });

    // Plan invariants (determinism, empty fair start, gate order) re-measured
    // directly on the pure plan data.
    const invariantErrors = [];
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed, lengthMeters: 2500 });
      const again = generateCoursePlan({ seed, lengthMeters: 2500 });
      if (JSON.stringify(again.obstacles) !== JSON.stringify(plan.obstacles)) {
        invariantErrors.push(`seed ${seed}: plan not deterministic`);
      }
      for (const group of plan.obstacles) {
        if (group.distance < plan.fairStartEndMeters) {
          invariantErrors.push(`seed ${seed}: obstacle in fair start at ${group.distance}`);
        }
      }
      let previousGate = -1;
      for (const gate of plan.gates) {
        if (gate.distance <= previousGate || gate.kind !== 'checkpoint') {
          invariantErrors.push(`seed ${seed}: gate order/kind invalid at ${gate.distance}`);
        }
        previousGate = gate.distance;
      }
    }
    entry.checks.push({
      name: 'plan invariants hold across 25 seeds (determinism, empty fair start, gate order)',
      ok: invariantErrors.length === 0,
      detail: { errors: invariantErrors.slice(0, 5) }
    });
  } catch (error) {
    entry.error = error.message || String(error);
    entry.checks.push({ name: `error: ${entry.error}`, ok: false });
  }
  finishIssue(entry);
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
  const build = runTask('/usr/bin/python3', ['test/qa-harness/r4-pages.py']);
  if (build.status !== 0) {
    return { ran: false, reason: `r4-pages.py build failed: ${build.output.trim()}` };
  }
  const port = findFreePort(8123, 8199);
  if (!port) {
    return { ran: false, reason: 'no free port in 8123-8199 for the capture server' };
  }
  const server = $.NSTask.alloc.init;
  server.setLaunchPath('/usr/bin/python3');
  server.setArguments(['-m', 'http.server', String(port), '--bind', '127.0.0.1']);
  server.setCurrentDirectoryPath($.NSFileManager.defaultManager.currentDirectoryPath);
  const nullPipe = $.NSPipe.pipe;
  server.setStandardOutput(nullPipe);
  server.setStandardError(nullPipe);
  server.launch;
  let serverUp = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const probe = runTask('/usr/bin/curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1:${port}/index.html`]);
    if (probe.output.trim() === '200') { serverUp = true; break; }
    runTask('/bin/sleep', ['0.5']);
  }
  const captures = [];
  if (serverUp) {
    const pages = [
      { page: 'start.html', shot: 'splash' },
      { page: 'running.html', shot: 'running' },
      { page: 'gate.html', shot: 'gate' },
      { page: 'wake.html', shot: 'wake' },
      { page: 'late.html', shot: 'late' },
      { page: 'water.html', shot: 'water' },
      { page: 'speed-up.html', shot: 'speed-up' },
      { page: 'speed-coast.html', shot: 'speed-coast' },
      { page: 'gameover.html', shot: 'gameover' },
      { page: 'splash-return.html', shot: 'splash-return' }
    ];
    const viewports = [
      { width: 1280, height: 800, suffix: '1280x800' },
      { width: 680, height: 380, suffix: '680x380' }
    ];
    for (const page of pages) {
      for (const viewport of viewports) {
        const shotName = `${page.shot}-${viewport.suffix}.png`;
        const userData = `${$.NSTemporaryDirectory()}/r4-qa-chrome-${port}-${page.shot}-${viewport.suffix}`;
        removePath(userData);
        mkdirRecursive(userData);
        const shot = runTask(chrome, [
          '--headless=new', '--enable-unsafe-swiftshader', '--hide-scrollbars',
          '--virtual-time-budget=20000', '--run-all-compositor-stages-before-draw',
          `--window-size=${viewport.width},${viewport.height}`,
          `--screenshot=${capturesDir}/${shotName}`,
          `--user-data-dir=${userData}`,
          `http://127.0.0.1:${port}/test/qa-harness/r4-pages/${page.page}`
        ]);
        const shotPath = `${capturesDir}/${shotName}`;
        const fileSize = runTask('/usr/bin/stat', ['-f', '%z', shotPath]);
        const bytes = fileSize.status === 0 ? parseInt(fileSize.output.trim(), 10) : 0;
        captures.push({
          page: page.page,
          shot: shotName,
          path: shotPath,
          width: viewport.width,
          height: viewport.height,
          exit: shot.status,
          bytes,
          ok: shot.status === 0 && bytes > 1000
        });
        removePath(userData);
      }
    }
  }
  const serverPid = server.processIdentifier;
  if (serverPid) {
    runTask('/bin/kill', ['-TERM', String(serverPid)]);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = runTask('/bin/kill', ['-0', String(serverPid)]);
      if (probe.status !== 0) break;
      runTask('/bin/sleep', ['0.25']);
    }
    const linger = runTask('/bin/kill', ['-0', String(serverPid)]);
    if (linger.status === 0) runTask('/bin/kill', ['-KILL', String(serverPid)]);
  }
  const failedShots = captures.filter((shot) => !shot.ok);
  return {
    ran: true,
    port,
    serverUp,
    viewports: ['1280x800', '680x380'],
    pages: ['start', 'running', 'gate', 'wake', 'late', 'water', 'speed-up', 'speed-coast', 'gameover', 'splash-return'],
    total: captures.length,
    failed: failedShots.length,
    allOk: captures.length > 0 && failedShots.length === 0,
    captures
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const evidenceDir = 'test/evidence/r4';
  const capturesDir = `${evidenceDir}/captures`;
  ensureDir(evidenceDir);
  ensureDir(capturesDir);

  issue1GateBuoys();
  issue2GameOverSplash();
  issue3WakeWorldSpace();
  issue4SpeedAndSteering();
  issue5WaterShader();
  issue6BotContract();
  issue7DifficultyCalibration();
  issue8Fairness();

  // Frame captures are expensive (one headless Chrome launch per page and
  // viewport). $R4_SKIP_CAPTURES=1 runs the machine gates only; the default
  // (and the committed evidence run) captures every pose at both viewports.
  // NOTE: NSDictionary.objectForKey returns a truthy ObjC nil wrapper for a
  // missing key, so the JS test must read the bridged string value (`.js`),
  // not the wrapper's truthiness.
  const skipCaptures = $.NSProcessInfo.processInfo.environment.objectForKey('R4_SKIP_CAPTURES');
  const captures = skipCaptures && typeof skipCaptures.js === 'string' && skipCaptures.js !== ''
    ? { ran: false, reason: 'R4_SKIP_CAPTURES set; frame captures skipped on request' }
    : captureFrames(capturesDir);

  const issueList = [];
  for (let n = 1; n <= 8; n += 1) issueList.push(issues[n]);
  const passed = issueList.filter((entry) => entry.status === 'PASS').length;
  const failed = issueList.filter((entry) => entry.status === 'FAIL').length;

  const capturesSkipped = !captures.ran && typeof captures.reason === 'string' && captures.reason.indexOf('R4_SKIP_CAPTURES') === 0;
  const capturesOk = captures.ran ? !!captures.allOk : capturesSkipped;
  const results = {
    generatedBy: 'test/r4-evidence.run.js',
    head: null,
    branch: null,
    captures,
    issues: issueList,
    summary: {
      issues: 8,
      passed,
      failed,
      allGreen: failed === 0,
      capturesOk,
      gateOk: failed === 0 && capturesOk
    }
  };
  try {
    const head = runTask('/usr/bin/git', ['rev-parse', '--short', 'HEAD']);
    if (head.status === 0) results.head = head.output.trim();
    const branch = runTask('/usr/bin/git', ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch.status === 0) results.branch = branch.output.trim();
  } catch (_error) { /* evidence metadata only */ }

  writeTextFile(`${evidenceDir}/results.json`, JSON.stringify(results, null, 2));

  console.log('River Run R4 evidence — per-issue gate (machine checks)');
  console.log('========================================================');
  for (const entry of issueList) {
    console.log(`${entry.status}  issue ${entry.issue}: ${entry.title}`);
    for (const item of entry.checks) {
      if (item.informational) continue;
      const mark = item.ok ? '  ok  ' : ' FAIL ';
      const detail = item.detail === null || item.detail === undefined
        ? ''
        : `  (${JSON.stringify(item.detail)})`;
      console.log(`${mark} ${item.name}${detail.length > 260 ? `  (${JSON.stringify(item.detail).slice(0, 257)}...)` : detail}`);
    }
    for (const item of entry.checks) {
      if (!item.informational) continue;
      const detail = item.detail === null || item.detail === undefined
        ? ''
        : `  (${JSON.stringify(item.detail).slice(0, 257)})`;
      console.log(` info ${item.name}${detail}`);
    }
  }
  console.log('--------------------------------------------------------');
  console.log(`Captures: ${captures.ran ? (captures.serverUp ? `${captures.captures.length} frame(s) in ${capturesDir}, ${captures.failed} failed` : `server failed to start on port ${captures.port}`) : `skipped (${captures.reason})`}`);
  if (captures.ran && Array.isArray(captures.captures)) {
    for (const shot of captures.captures) {
      console.log(`  ${shot.ok ? 'ok  ' : 'FAIL'} ${capturesDir}/${shot.shot}  ${shot.bytes} bytes  exit=${shot.exit}`);
    }
  }
  console.log(`Summary: ${passed}/8 issues PASS, ${failed} FAIL; captures ${capturesOk ? 'ok' : 'FAIL'}`);
  console.log(`Evidence: ${evidenceDir}/results.json`);

  if (failed > 0) {
    throw new Error(`R4 evidence gate failed: ${failed} issue(s) FAIL (${issueList.filter((entry) => entry.status === 'FAIL').map((entry) => entry.issue).join(', ')})`);
  }
  if (!capturesOk) {
    throw new Error(`R4 evidence gate failed: frame captures did not complete (${captures.reason || `${captures.failed} shot(s) failed`})`);
  }
}

main();
