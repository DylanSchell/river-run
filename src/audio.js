/**
 * Audio for River Run Stage 1.
 *
 * Two sound sources, both fully offline:
 *
 *  1. Synthesized SFX built from WebAudio oscillators, noise buffers, and
 *     gain envelopes (engine, water, collision, UI, fanfares). No files.
 *  2. The committed local voice set under assets/voice (see manifest.json),
 *     decoded through decodeAudioData and played back with WebAudio buffers.
 *     The browser speech-synthesis API is never used anywhere.
 *
 * The pure mapping/guard helpers at the top of this file have no DOM or
 * WebAudio dependencies so they can be exercised headlessly (JSC/osascript)
 * as well as in the browser.
 *
 * Public interface stays compatible with Stage 0b:
 *   createAudio(options) -> { getVolume, isMuted, setMuted, play, dispose, applyVolume }
 * Stage 1 adds: load, unlock, enableAutoUnlock, onGameEvent,
 *   startEngine/stopEngine/setEngineIntensity, startWater/stopWater,
 *   toggleMuted, getMuteStorageKey, getVoiceDiagnostics.
 */

const VOICE_BASE_DEFAULT = 'assets/voice/';
const MUTE_STORAGE_KEY_DEFAULT = 'riverrun:audio-muted';

/** Levels and kilometers with committed voice samples. */
const LEVEL_VOICE_RANGE = Object.freeze({ min: 1, max: 9 });
const KILOMETER_VOICE_RANGE = Object.freeze({ min: 1, max: 3 });

/** Events that may map to a committed voice line. */
const VOICE_EVENTS = Object.freeze([
  'start',
  'ready',
  'paused',
  'game-over',
  'new-high-score',
  'level',
  'kilometer'
]);

/** Every event onGameEvent()/play() understands. */
const KNOWN_EVENTS = Object.freeze([
  'start',
  'ready',
  'paused',
  'game-over',
  'new-high-score',
  'level',
  'kilometer',
  'collision',
  'ui',
  'engine-start',
  'engine-stop',
  'water-start',
  'water-stop'
]);

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function toFiniteNumber(value) {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Coerce any option value into a strict boolean. */
export function normalizeMuted(value) {
  return Boolean(value);
}

/**
 * Read persisted mute state from a storage-like object.
 * Returns false when storage is missing, throws, or holds garbage.
 */
export function readStoredMuted(storage, key) {
  try {
    if (!storage || typeof storage.getItem !== 'function') {
      return false;
    }
    return storage.getItem(key) === '1' || storage.getItem(key) === 'true';
  } catch (_error) {
    return false;
  }
}

/** Persist mute state; failures (private mode, disabled storage) are ignored. */
export function writeStoredMuted(storage, key, muted) {
  try {
    if (!storage || typeof storage.setItem !== 'function') {
      return false;
    }
    storage.setItem(key, muted ? '1' : '0');
    return true;
  } catch (_error) {
    return false;
  }
}

/**
 * Pure game-event -> voice-line mapping.
 *
 * Returns the manifest line id (e.g. 'level-3', 'kilometer-2') or null when
 * the event has no committed voice sample. Never reaches for the network;
 * the caller turns a returned id into `<voiceBase><id>.wav`.
 */
export function resolveVoiceEvent(event, payload = {}) {
  const data = payload && typeof payload === 'object' ? payload : {};
  switch (event) {
    case 'start':
    case 'ready':
    case 'paused':
    case 'game-over':
    case 'new-high-score':
      return event;
    case 'level': {
      const level = toFiniteNumber(data.level);
      if (level === null || level < LEVEL_VOICE_RANGE.min || level > LEVEL_VOICE_RANGE.max) {
        return null;
      }
      return `level-${Math.trunc(level)}`;
    }
    case 'kilometer': {
      const kilometer = toFiniteNumber(data.kilometer);
      if (kilometer === null || kilometer < KILOMETER_VOICE_RANGE.min || kilometer > KILOMETER_VOICE_RANGE.max) {
        return null;
      }
      return `kilometer-${Math.trunc(kilometer)}`;
    }
    default:
      return null;
  }
}

/** Voice file URL for an event, or null when no sample exists. */
export function voiceFileForEvent(event, payload = {}, voiceBase = VOICE_BASE_DEFAULT) {
  const line = resolveVoiceEvent(event, payload);
  return line === null ? null : `${voiceBase}${line}.wav`;
}

/**
 * Pure state guard: which events are allowed in which game state.
 *
 * `state` follows the GameState values from src/main.js ('boot', 'running',
 * 'gameOver'). Unknown events and unknown states are rejected.
 */
export function eventAllowedInState(event, state) {
  if (KNOWN_EVENTS.indexOf(event) === -1) {
    return false;
  }
  if (event === 'game-over') {
    // src/main.js commits the transition before emitting onGameOver.
    return state === 'gameOver';
  }
  if (event === 'start') {
    // Emitted from boot, and from restart after gameOver.
    return state === 'boot' || state === 'running' || state === 'gameOver';
  }
  // ready, paused, level, kilometer, new-high-score, collision, ui,
  // engine-*, water-* are all gameplay-time events.
  return state === 'running';
}

/**
 * Pure repeat suppression: the same event fired again within minIntervalMs
 * (default 250 ms) is suppressed. `last` is `{ event, at }` or undefined.
 */
export function shouldSuppressRepeat(event, last, now, minIntervalMs = 250) {
  if (!last || last.event !== event) {
    return false;
  }
  const elapsed = now - last.at;
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed < minIntervalMs;
}

/* ------------------------------------------------------------------ */
/* Synthesized SFX recipes (pure data; played by the runtime below).   */
/* ------------------------------------------------------------------ */

export const FANFARE_PATTERNS = Object.freeze({
  level: Object.freeze({
    // Bright rising arpeggio: C5 E5 G5 C6.
    notes: Object.freeze([523.25, 659.25, 783.99, 1046.5]),
    stepSeconds: 0.09,
    wave: 'triangle',
    gain: 0.16
  }),
  'new-high-score': Object.freeze({
    // Longer victory run: C5 E5 G5 C6 E6 G6.
    notes: Object.freeze([523.25, 659.25, 783.99, 1046.5, 1318.5, 1568.0]),
    stepSeconds: 0.11,
    wave: 'triangle',
    gain: 0.16
  }),
  'game-over': Object.freeze({
    // Descending deflating cadence: G4 E4 C4.
    notes: Object.freeze([392.0, 311.13, 261.63]),
    stepSeconds: 0.22,
    wave: 'sine',
    gain: 0.14
  })
});

function createAudioContextCtor(globalScope) {
  const scope = globalScope || globalThis;
  return scope.AudioContext || scope.webkitAudioContext || null;
}

/**
 * Create the audio controller.
 *
 * options:
 *   volume         0..1 master volume for synthesized + voice playback (0.7)
 *   muted          initial mute (default: persisted value wins if present)
 *   storage        { getItem, setItem } for mute persistence (localStorage by default)
 *   muteStorageKey localStorage key (default 'riverrun:audio-muted')
 *   voiceBase      URL prefix for voice WAVs (default 'assets/voice/')
 *   manifestUrl    manifest URL (default '<voiceBase>manifest.json')
 *   fetchImpl      fetch implementation to use (default global fetch)
 *   minRepeatMs    per-event repeat suppression window (default 250)
 */
export function createAudio(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const volume = clampNumber(
    toFiniteNumber(opts.volume) === null ? 0.7 : opts.volume,
    0,
    1
  );
  const voiceBase = typeof opts.voiceBase === 'string' && opts.voiceBase ? opts.voiceBase : VOICE_BASE_DEFAULT;
  const manifestUrl = typeof opts.manifestUrl === 'string' && opts.manifestUrl
    ? opts.manifestUrl
    : `${voiceBase}manifest.json`;
  const muteStorageKey = typeof opts.muteStorageKey === 'string' && opts.muteStorageKey
    ? opts.muteStorageKey
    : MUTE_STORAGE_KEY_DEFAULT;
  const minRepeatMs = toFiniteNumber(opts.minRepeatMs) === null ? 250 : opts.minRepeatMs;

  let storage = opts.storage;
  if (storage === undefined) {
    try {
      storage = typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (_error) {
      storage = null;
    }
  }

  let muted = normalizeMuted(opts.muted) || readStoredMuted(storage, muteStorageKey);
  let context = null;
  let masterGain = null;
  let voiceGain = null;
  let sfxGain = null;
  let noiseBuffer = null;
  let disposed = false;
  let loadPromise = null;

  const voiceBuffers = new Map(); // line id -> AudioBuffer
  const voiceDiagnostics = {
    manifestLoaded: false,
    linesInManifest: 0,
    linesDecoded: 0,
    missingLines: []
  };
  const lastEventAt = {}; // event -> timestamp, for repeat suppression
  const activeLoops = { engine: null, water: null };
  const autoUnlockHandlers = [];

  /* ---------------- context + graph ---------------- */

  function buildNoiseBuffer() {
    const length = Math.floor(context.sampleRate * 2);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function ensureContext() {
    if (disposed || context) {
      return context;
    }
    const Ctor = createAudioContextCtor(globalThis);
    if (!Ctor) {
      return null;
    }
    context = new Ctor();
    masterGain = context.createGain();
    masterGain.gain.value = muted ? 0 : volume;
    masterGain.connect(context.destination);
    voiceGain = context.createGain();
    voiceGain.gain.value = 1;
    voiceGain.connect(masterGain);
    sfxGain = context.createGain();
    sfxGain.gain.value = 1;
    sfxGain.connect(masterGain);
    noiseBuffer = buildNoiseBuffer();
    return context;
  }

  function applyMasterVolume() {
    if (masterGain && context) {
      const target = muted ? 0 : volume;
      masterGain.gain.setTargetAtTime(target, context.currentTime, 0.02);
    }
  }

  /**
   * Stage 0b seam: scale any externally built gain node by the mute factor.
   * Kept for interface compatibility.
   */
  function applyVolume(gainNode) {
    if (gainNode && typeof gainNode.gain === 'object') {
      gainNode.gain.value = muted ? 0 : volume;
    }
  }

  /* ---------------- voice manifest ---------------- */

  function decodeLine(line) {
    if (!line || typeof line.file !== 'string') {
      return Promise.resolve(false);
    }
    const lineId = line.file.replace(/^.*\//, '').replace(/\.wav$/i, '');
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl || typeof context === 'undefined' || !context) {
      return Promise.resolve(false);
    }
    return Promise.resolve()
      .then(() => fetchImpl(line.file))
      .then((response) => {
        if (!response || response.ok === false) {
          throw new Error(`Voice fetch failed: ${line.file}`);
        }
        return response.arrayBuffer();
      })
      .then((arrayBuffer) => context.decodeAudioData(arrayBuffer))
      .then((buffer) => {
        voiceBuffers.set(lineId, buffer);
        voiceDiagnostics.linesDecoded += 1;
        return true;
      })
      .catch(() => {
        voiceDiagnostics.missingLines.push(lineId);
        return false;
      });
  }

  /**
   * Load the voice manifest and decode every listed WAV through WebAudio.
   * Safe to call repeatedly; resolves with diagnostics instead of throwing.
   */
  function load() {
    if (loadPromise) {
      return loadPromise;
    }
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) {
      loadPromise = Promise.resolve(voiceDiagnostics);
      return loadPromise;
    }
    ensureContext();
    loadPromise = Promise.resolve()
      .then(() => fetchImpl(manifestUrl))
      .then((response) => {
        if (!response || response.ok === false) {
          throw new Error(`Manifest fetch failed: ${manifestUrl}`);
        }
        return response.json();
      })
      .then((manifest) => {
        const lines = Array.isArray(manifest.lines) ? manifest.lines : [];
        voiceDiagnostics.manifestLoaded = true;
        voiceDiagnostics.linesInManifest = lines.length;
        return lines.reduce(
          (chain, line) => chain.then(() => decodeLine(line)),
          Promise.resolve()
        );
      })
      .catch(() => {
        // Offline or missing manifest: synthesized SFX still work; voice is
        // simply unavailable. Never crash the game over audio.
      })
      .then(() => voiceDiagnostics);
    return loadPromise;
  }

  function playVoiceLine(lineId, gainScale = 1) {
    if (!context || muted) {
      return false;
    }
    const buffer = voiceBuffers.get(lineId);
    if (!buffer) {
      return false;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    const gain = context.createGain();
    gain.gain.value = gainScale;
    source.connect(gain);
    gain.connect(voiceGain);
    source.start();
    return true;
  }

  /* ---------------- synthesized SFX ---------------- */

  function scheduleEnvelope(gain, at, attack, decay, peak) {
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  }

  function playUiBlip() {
    if (!context || muted) {
      return false;
    }
    const at = context.currentTime;
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(880, at);
    osc.frequency.exponentialRampToValueAtTime(440, at + 0.09);
    scheduleEnvelope(gain, at, 0.005, 0.1, 0.12);
    osc.connect(gain);
    gain.connect(sfxGain);
    osc.start(at);
    osc.stop(at + 0.14);
    return true;
  }

  function playCollision() {
    if (!context || muted) {
      return false;
    }
    const at = context.currentTime;
    // Noise crunch through a closing lowpass.
    const noise = context.createBufferSource();
    noise.buffer = noiseBuffer;
    const noiseFilter = context.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(1400, at);
    noiseFilter.frequency.exponentialRampToValueAtTime(180, at + 0.22);
    const noiseGain = context.createGain();
    scheduleEnvelope(noiseGain, at, 0.004, 0.24, 0.3);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(sfxGain);
    noise.start(at);
    noise.stop(at + 0.3);
    // Low thud underneath.
    const thud = context.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(150, at);
    thud.frequency.exponentialRampToValueAtTime(55, at + 0.2);
    const thudGain = context.createGain();
    scheduleEnvelope(thudGain, at, 0.004, 0.22, 0.34);
    thud.connect(thudGain);
    thudGain.connect(sfxGain);
    thud.start(at);
    thud.stop(at + 0.28);
    return true;
  }

  function playFanfare(kind) {
    const pattern = FANFARE_PATTERNS[kind];
    if (!context || muted || !pattern) {
      return false;
    }
    const startAt = context.currentTime + 0.02;
    pattern.notes.forEach((frequency, index) => {
      const at = startAt + index * pattern.stepSeconds;
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = pattern.wave;
      osc.frequency.setValueAtTime(frequency, at);
      const decay = index === pattern.notes.length - 1 ? pattern.stepSeconds * 3 : pattern.stepSeconds * 1.6;
      scheduleEnvelope(gain, at, 0.01, decay, pattern.gain);
      osc.connect(gain);
      gain.connect(sfxGain);
      osc.start(at);
      osc.stop(at + decay + 0.05);
    });
    return true;
  }

  function startEngine() {
    if (!context || activeLoops.engine || muted) {
      return false;
    }
    const at = context.currentTime;
    const oscA = context.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 55;
    const oscB = context.createOscillator();
    oscB.type = 'square';
    oscB.frequency.value = 55.7; // slight detune for a rougher hull hum
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    // Slow LFO wobble so the engine feels alive, not sterile.
    const lfo = context.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.6;
    const lfoDepth = context.createGain();
    lfoDepth.gain.value = 90;
    lfo.connect(lfoDepth);
    lfoDepth.connect(filter.frequency);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.4);
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    oscA.start(at);
    oscB.start(at);
    lfo.start(at);
    activeLoops.engine = { oscA, oscB, lfo, gain, filter, lfoDepth };
    return true;
  }

  function stopEngine() {
    const loop = activeLoops.engine;
    if (!loop || !context) {
      return false;
    }
    const at = context.currentTime;
    loop.gain.gain.setTargetAtTime(0.0001, at, 0.15);
    const stopAt = at + 0.6;
    loop.oscA.stop(stopAt);
    loop.oscB.stop(stopAt);
    loop.lfo.stop(stopAt);
    activeLoops.engine = null;
    return true;
  }

  function setEngineIntensity(intensity) {
    const loop = activeLoops.engine;
    const value = toFiniteNumber(intensity);
    if (!loop || !context || value === null) {
      return false;
    }
    const clamped = clampNumber(value, 0, 1);
    const at = context.currentTime;
    const baseFrequency = 48 + clamped * 40; // 48..88 Hz with throttle
    loop.oscA.frequency.setTargetAtTime(baseFrequency, at, 0.1);
    loop.oscB.frequency.setTargetAtTime(baseFrequency + 0.7, at, 0.1);
    loop.gain.gain.setTargetAtTime(0.08 + clamped * 0.08, at, 0.1);
    return true;
  }

  function startWater() {
    if (!context || activeLoops.water || muted) {
      return false;
    }
    const at = context.currentTime;
    const noise = context.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;
    noise.playbackRate.value = 0.85;
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 640;
    filter.Q.value = 0.6;
    // Gentle swell LFO on the filter for a lapping-water feel.
    const lfo = context.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.23;
    const lfoDepth = context.createGain();
    lfoDepth.gain.value = 220;
    lfo.connect(lfoDepth);
    lfoDepth.connect(filter.frequency);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.05, at + 0.8);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(sfxGain);
    noise.start(at);
    lfo.start(at);
    activeLoops.water = { noise, lfo, gain, filter, lfoDepth };
    return true;
  }

  function stopWater() {
    const loop = activeLoops.water;
    if (!loop || !context) {
      return false;
    }
    const at = context.currentTime;
    loop.gain.gain.setTargetAtTime(0.0001, at, 0.2);
    const stopAt = at + 0.8;
    loop.noise.stop(stopAt);
    loop.lfo.stop(stopAt);
    activeLoops.water = null;
    return true;
  }

  /* ---------------- autoplay constraints ---------------- */

  /**
   * Browsers start AudioContexts suspended until a user gesture. Call this
   * from a pointerdown/keydown handler (or enableAutoUnlock wires that up).
   * Returns true when audio is live, false when still blocked.
   */
  function unlock() {
    ensureContext();
    if (!context) {
      return false;
    }
    if (context.state === 'suspended' && typeof context.resume === 'function') {
      try {
        context.resume();
      } catch (_error) {
        // resume() may reject outside a gesture; unlock() is idempotent.
      }
    }
    return context.state === 'running';
  }

  function onAutoUnlock() {
    unlock();
  }

  /**
   * Wire one-shot gesture listeners that unlock audio on the first
   * pointerdown/keydown. Returns a function that removes them.
   */
  function enableAutoUnlock(target) {
    const node = target || (typeof document !== 'undefined' ? document : null);
    if (!node || typeof node.addEventListener !== 'function') {
      return () => {};
    }
    const events = ['pointerdown', 'keydown', 'touchstart'];
    events.forEach((name) => node.addEventListener(name, onAutoUnlock, { once: true, passive: true }));
    const remove = () => {
      events.forEach((name) => node.removeEventListener(name, onAutoUnlock));
    };
    autoUnlockHandlers.push(remove);
    return remove;
  }

  /* ---------------- unified event entry ---------------- */

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  /**
   * Route a game event to voice + synth SFX.
   *
   * event: one of KNOWN_EVENTS; payload: { level, kilometer, state, score }.
   * `state` is checked with eventAllowedInState; when omitted the event is
   * treated as gameplay-time (state 'running').
   *
   * Returns true when a sound was scheduled, false when suppressed by the
   * state guard, repeat guard, mute, missing sample, or autoplay block.
   */
  function onGameEvent(event, payload = {}) {
    if (disposed) {
      return false;
    }
    const data = payload && typeof payload === 'object' ? payload : {};
    const state = typeof data.state === 'string' ? data.state : 'running';
    if (!eventAllowedInState(event, state)) {
      return false;
    }
    const now = nowMs();
    if (shouldSuppressRepeat(event, lastEventAt[event], now, minRepeatMs)) {
      return false;
    }
    lastEventAt[event] = { event: event, at: now };

    if (muted) {
      // Still advance loops cleanly; voice/synth are gated at the master gain.
      return false;
    }

    let played = false;
    switch (event) {
      case 'start':
        playFanfare('level');
        played = playVoiceLine('start', 1) || played;
        break;
      case 'ready':
        playUiBlip();
        played = playVoiceLine('ready', 1) || played;
        break;
      case 'paused':
        played = playVoiceLine('paused', 1);
        break;
      case 'game-over':
        stopEngine();
        stopWater();
        playFanfare('game-over');
        played = playVoiceLine('game-over', 1) || played;
        break;
      case 'new-high-score':
        playFanfare('new-high-score');
        played = playVoiceLine('new-high-score', 1) || played;
        break;
      case 'level': {
        playFanfare('level');
        const levelLine = resolveVoiceEvent('level', data);
        played = (levelLine && playVoiceLine(levelLine, 1)) || played;
        break;
      }
      case 'kilometer': {
        playUiBlip();
        const kmLine = resolveVoiceEvent('kilometer', data);
        played = (kmLine && playVoiceLine(kmLine, 1)) || played;
        break;
      }
      case 'collision':
        played = playCollision();
        break;
      case 'ui':
        played = playUiBlip();
        break;
      case 'engine-start':
        played = startEngine();
        break;
      case 'engine-stop':
        played = stopEngine();
        break;
      case 'water-start':
        played = startWater();
        break;
      case 'water-stop':
        played = stopWater();
        break;
      default:
        played = false;
        break;
    }
    return played;
  }

  /**
   * Stage 0b-compatible play(). Maps 'start'/'game-over' onto the unified
   * event path (voice + synth) and understands the loop/synth names too.
   * options: { level, kilometer, state, intensity }.
   */
  function play(name, playOptions) {
    if (disposed || typeof name !== 'string') {
      return false;
    }
    const data = playOptions && typeof playOptions === 'object' ? playOptions : {};
    if (KNOWN_EVENTS.indexOf(name) !== -1) {
      return onGameEvent(name, data);
    }
    // Alias a few convenience names without widening the event contract.
    if (name === 'ui-click') {
      return onGameEvent('ui', data);
    }
    if (name === 'fanfare') {
      return playFanfare(typeof data.kind === 'string' ? data.kind : 'level');
    }
    if (name === 'engine-intensity') {
      return setEngineIntensity(data.intensity);
    }
    return false;
  }

  /* ---------------- mute ---------------- */

  function setMuted(nextMuted, persist = true) {
    muted = normalizeMuted(nextMuted);
    applyMasterVolume();
    if (persist) {
      writeStoredMuted(storage, muteStorageKey, muted);
    }
    if (muted) {
      // Fade loops rather than leaving them running silently.
      stopEngine();
      stopWater();
    }
    return muted;
  }

  function toggleMuted() {
    return setMuted(!muted);
  }

  function getVolume() {
    return muted ? 0 : volume;
  }

  function isMuted() {
    return muted;
  }

  function getMuteStorageKey() {
    return muteStorageKey;
  }

  function getVoiceDiagnostics() {
    return {
      manifestLoaded: voiceDiagnostics.manifestLoaded,
      linesInManifest: voiceDiagnostics.linesInManifest,
      linesDecoded: voiceDiagnostics.linesDecoded,
      missingLines: voiceDiagnostics.missingLines.slice()
    };
  }

  function dispose() {
    disposed = true;
    autoUnlockHandlers.forEach((remove) => remove());
    autoUnlockHandlers.length = 0;
    stopEngine();
    stopWater();
    voiceBuffers.clear();
    if (context && typeof context.close === 'function' && context.state !== 'closed') {
      try {
        context.close();
      } catch (_error) {
        // Closing a context that never started can throw; nothing to recover.
      }
    }
    context = null;
    masterGain = null;
    voiceGain = null;
    sfxGain = null;
    noiseBuffer = null;
  }

  return {
    // Stage 0b surface (unchanged semantics).
    getVolume,
    isMuted,
    setMuted,
    play,
    dispose,
    applyVolume,
    // Stage 1 surface.
    load,
    unlock,
    enableAutoUnlock,
    onGameEvent,
    startEngine,
    stopEngine,
    setEngineIntensity,
    startWater,
    stopWater,
    toggleMuted,
    getMuteStorageKey,
    getVoiceDiagnostics,
    get context() {
      return context;
    }
  };
}

export const AUDIO_EVENTS = KNOWN_EVENTS;
export const VOICE_EVENT_NAMES = VOICE_EVENTS;
export const LEVEL_RANGE = LEVEL_VOICE_RANGE;
export const KILOMETER_RANGE = KILOMETER_VOICE_RANGE;

export default createAudio;