/**
 * Procedural river course for Stage 1.
 *
 * The module is split in two so it can be validated headlessly without a
 * browser or Three.js:
 *
 *   1. Pure logic — deterministic PRNG, documented difficulty ramp, bend /
 *      centreline generation, obstacle placement with guaranteed passable
 *      gaps, gates/checkpoints, and a bot-safety verifier. None of it touches
 *      THREE or the DOM, so it runs under plain JavaScriptCore.
 *   2. Three.js adapter — `createCourse(THREE, options)` keeps the Stage 0b
 *      return shape ({ group, update, dispose }) and extends it with
 *      course-data accessors so the app and a bot playtest can consume the
 *      generated course without edits outside this file.
 *
 * Coordinate model
 * ----------------
 * Distance (meters) runs downstream along the river axis. In the Three.js
 * adapter, downstream maps to negative Z. The channel at a distance is
 * centred on `centrelineAt(distance)` with half-width `channelHalfWidthMeters`.
 * A position is "in the river" when its lateral offset from the centreline is
 * within the channel half-width.
 *
 * Fairness rules (see DIFFICULTY_RAMP for the parameters):
 *   - Every cross-section keeps a guaranteed passable gap of at least
 *     `minGapWidthMeters`. Obstacles are placed as groups that fill the
 *     channel on either side of one gap; the gap is never intruded on.
 *   - Steerable hand-off rule: the gap's lateral position relative to the
 *     centreline random-walks, but each consecutive group's gap-centre shift
 *     is bounded to `steerableHandoffFactor` (k = 0.65) times the USABLE
 *     TRAVEL between the two groups, `crossSectionSpacingMeters - 2 x
 *     hullHalfLengthMeters` (10 - 5.8 = 4.2 m -> 2.73 m). With lateral
 *     steering at ~0.9x forward speed the hull can cover 0.9 x usable travel
 *     between groups, so every hand-off stays inside the steering budget
 *     with margin for the steering deadband, at any forward speed (the two
 *     velocities scale together). `maxGapJumpMeters` is that derived bound;
 *     generateCoursePlan recomputes it from the actual spacing.
 *   - The fair-start zone [0, fairStartEndMeters) is straight, empty, and
 *     full-channel wide. A bot that simply follows the centreline survives an
 *     unbounded time there — this is the explicit bot-safe start.
 *   - Difficulty ramps with distance: obstacle spawn density rises from 0 per
 *     100 m at 0 m toward 4 per 100 m at 2 km (round 4: was 3); gaps narrow
 *     from 9 m to 3.4 m (was 4.2) with a 3.2 m floor (was 4.0); bends sharpen
 *     from a 2.4 m sway to a 7.2 m sway on shorter waves (was 2 -> 6).
 *   - Both sides of every gate carry a buoy: the port (left) flank of the gap
 *     is red, the starboard (right) flank is green, and each flank keeps at
 *     least `minFlankWidthMeters` so the red-green pair is always legible.
 *     Gate buoys are NEVER boulders; the free-standing river rocks below stay
 *     boulders.
 *   - Free-standing river rocks (visual overhaul issue #8) ramp from 0 toward
 *     2.2 rocks/100 m. They are a SEPARATE obstacle source from the groups:
 *     each sits on a cross-section boundary-free slot, at least 3.5 m clear
 *     of the centreline lane and 1 m inside the banks, so they add visible
 *     collidable texture without touching the guaranteed-gap contract.
 */

// ---------------------------------------------------------------------------
// Documented difficulty parameters
// ---------------------------------------------------------------------------

/**
 * Steerable hand-off rule parameters.
 *
 * Consecutive obstacle groups sit one cross-section spacing apart. The hull
 * is `2 x hullHalfLengthMeters` long, so the part of that spacing it can
 * actually use to shift sideways — the usable travel — is
 *
 *   usableTravel = crossSectionSpacingMeters - 2 x hullHalfLengthMeters
 *
 * The lateral steering response is ~0.9 x forward speed, so the hull can move
 * at most 0.9 x usableTravel between two groups at ANY speed (both speeds
 * scale together). The hand-off bound keeps every consecutive gap-centre
 * shift within k = 0.65 of that reachable distance, which leaves ~28% of the
 * lateral budget for the steering deadband and discrete-frame overshoot.
 *
 * `hullHalfLengthMeters` mirrors app.js SHIP_HALF_LENGTH (the collision
 * footprint is unchanged); it is duplicated here because the pure plan logic
 * must stay free of app/browser imports.
 */
export const HANDOFF_RULE = Object.freeze({
  /** k: fraction of the usable travel a gap centre may shift between groups. */
  steerableHandoffFactor: 0.65,
  /** Hull half-length along the channel axis (mirrors app.js SHIP_HALF_LENGTH). */
  hullHalfLengthMeters: 2.9,
  /** Hull half-width (mirrors app.js SHIP_HALF_WIDTH). Used by the river-rock
   *  corridor rule below so a rock never sits in a gate's thread line. */
  hullHalfWidthMeters: 1.3,
  /** Lateral reach of the steering response per metre of forward travel. */
  lateralReachPerMeter: 0.9,
  /** Cross-section spacing the default bound is derived from. */
  crossSectionSpacingMeters: 10
});

/** Usable lateral travel (meters) between two consecutive cross-sections:
 *  the spacing less the hull length that is still inside the previous band. */
export function usableTravelMeters(spacingMeters, hullHalfLengthMeters) {
  const spacing = Number.isFinite(spacingMeters) ? spacingMeters : HANDOFF_RULE.crossSectionSpacingMeters;
  const halfLength = Number.isFinite(hullHalfLengthMeters)
    ? hullHalfLengthMeters
    : HANDOFF_RULE.hullHalfLengthMeters;
  return Math.max(0, spacing - 2 * halfLength);
}

/**
 * Steerable hand-off bound (meters): the largest gap-centre shift allowed
 * between two consecutive obstacle groups at this cross-section spacing,
 * k x usable travel.
 */
export function steerableGapJumpMeters(spacingMeters, ramp) {
  const factor = ramp && Number.isFinite(ramp.steerableHandoffFactor)
    ? ramp.steerableHandoffFactor
    : HANDOFF_RULE.steerableHandoffFactor;
  const halfLength = ramp && Number.isFinite(ramp.hullHalfLengthMeters)
    ? ramp.hullHalfLengthMeters
    : HANDOFF_RULE.hullHalfLengthMeters;
  return factor * usableTravelMeters(spacingMeters, halfLength);
}

/**
 * Bend sway shape. The sway is `share * sin(phase) + swellShare *
 * sin(phase / swellRatio)`, so its steepest lateral rate is
 * `BEND_SLOPE_FACTOR * amplitude * 2*pi / wavelength`. That rate is what the
 * steerable hand-off budget has to absorb (the hull moves ~0.9 m sideways per
 * metre of travel), so it is kept well inside it: see `bendSlopeAtDistance`
 * and the reserve the gap walk keeps from the channel flanks.
 */
export const BEND_SHAPE = Object.freeze({
  share: 0.75,
  swellShare: 0.25,
  swellRatio: 2.7
});

const BEND_SLOPE_FACTOR = BEND_SHAPE.share + BEND_SHAPE.swellShare / BEND_SHAPE.swellRatio;

/** Bend wavelength (meters) at a distance: longer sway at the start, tighter
 *  downstream, scaled so the sway's lateral RATE stays steerable. */
export function bendWavelengthAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  const startWave = Number.isFinite(ramp.bendWavelengthStartMeters) ? ramp.bendWavelengthStartMeters : 300;
  const endWave = Number.isFinite(ramp.bendWavelengthEndMeters) ? ramp.bendWavelengthEndMeters : 250;
  return lerp(startWave, endWave, progress);
}

/** Steepest lateral rate (m of sideways sway per m of forward travel) the
 *  centreline bend can demand at a distance. */
export function bendSlopeAtDistance(distanceMeters, ramp) {
  const amplitude = bendAmplitudeAtDistance(distanceMeters, ramp);
  const wavelength = bendWavelengthAtDistance(distanceMeters, ramp);
  if (!(wavelength > 0)) return 0;
  return (BEND_SLOPE_FACTOR * amplitude * Math.PI * 2) / wavelength;
}

export const DIFFICULTY_RAMP = Object.freeze({
  /** Density and gap width at the run start (0 m). */
  start: Object.freeze({
    obstaclesPer100m: 0.0,
    gapWidthMeters: 9.0
  }),
  /** Density and gap width at the reference far distance (2 km). Round 4:
   *  density 3.0 -> 4.0 groups/100 m, gap 4.2 -> 3.4 m. */
  end: Object.freeze({
    obstaclesPer100m: 4.0,
    gapWidthMeters: 3.4
  }),
  /** Distance (meters) at which the ramp reaches maximum difficulty. */
  rampDistanceMeters: 2000,
  /** Minimum guaranteed passable gap at any cross-section (round 4: 4.0 -> 3.2). */
  minGapWidthMeters: 3.2,
  /** Maximum lateral jump of the gap (relative to the centreline) between
   *  consecutive obstacle groups: the steerable hand-off bound, k x usable
   *  travel = 0.65 x (10 - 5.8) = 2.73 m. generateCoursePlan recomputes it
   *  from the actual cross-section spacing; verifyCourseFairness enforces it. */
  maxGapJumpMeters: HANDOFF_RULE.steerableHandoffFactor
    * (HANDOFF_RULE.crossSectionSpacingMeters - 2 * HANDOFF_RULE.hullHalfLengthMeters),
  /** k of the steerable hand-off rule (see HANDOFF_RULE). */
  steerableHandoffFactor: HANDOFF_RULE.steerableHandoffFactor,
  /** Hull half-length (m) the usable travel subtracts 2x of. */
  hullHalfLengthMeters: HANDOFF_RULE.hullHalfLengthMeters,
  /** Minimum width of each flank beside the gap, so BOTH sides of a gate
   *  always carry a buoy (red port / green starboard pair). */
  minFlankWidthMeters: 1.5,
  /** Bend sway amplitude (m) at the run start and at full ramp. Round 4:
   *  bends UP (2.0 -> 3.0 at the start, 6.0 -> 7.2 at 2 km). The sway wave is
   *  lengthened in step so the bend's lateral RATE stays inside the hand-off
   *  budget: the hull can only move 0.9 m sideways per metre of travel, and a
   *  bend that swings the river faster than the hand-off budget would make
   *  the gaps unreachable (see the integrated bend phase below). */
  bendAmplitudeStartMeters: 3.0,
  bendAmplitudeEndMeters: 7.2,
  /** Bend wavelength (m) at the run start and at full ramp. */
  bendWavelengthStartMeters: 300,
  bendWavelengthEndMeters: 250,
  /** Fraction of the channel half-width the bend sway may reach. */
  bendClampFraction: 0.6,
  /** Straight, obstacle-free, full-width fair-start zone for bots. */
  fairStartEndMeters: 250,
  /** Meters over which the bend sway fades in after the fair start. */
  bendFadeMeters: 150,
  /** Cross-section spacing used for generation and fairness checks. */
  crossSectionSpacingMeters: 10
});

/** Default deterministic seed. */
export const DEFAULT_SEED = 20270101;

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — pure, no dependencies
// ---------------------------------------------------------------------------

export function createRandom(seed) {
  let state = (seed >>> 0) || 1;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Pure course generation
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Difficulty progress in [0, 1] for a distance in meters.
 * 0 m -> 0, rampDistanceMeters (and beyond) -> 1.
 */
export function difficultyAtDistance(distanceMeters, ramp) {
  const span = ramp.rampDistanceMeters;
  return clamp(distanceMeters / span, 0, 1);
}

/**
 * Obstacle spawn density (obstacle groups per meter) at a distance.
 * 0 m -> 0 groups/100 m; 1 km -> 2.0; 2 km -> 4 groups/100 m (round 4).
 */
export function obstacleDensityAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  const per100m = lerp(ramp.start.obstaclesPer100m, ramp.end.obstaclesPer100m, progress);
  return per100m / 100;
}

/**
 * Guaranteed passable gap width (meters) at a distance.
 * 9 m at the start, narrowing to 3.4 m at 2 km and beyond (round 4), with a
 * 3.2 m floor.
 */
export function gapWidthAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  return Math.max(ramp.minGapWidthMeters, lerp(ramp.start.gapWidthMeters, ramp.end.gapWidthMeters, progress));
}

/**
 * Bend amplitude (meters of lateral sway) at a distance. Bends sharpen with
 * difficulty (round 4: 3.0 m -> 7.2 m) but stay well inside the channel
 * half-width, and the sway wavelength is scaled with them so the bend's
 * lateral RATE always fits the steerable hand-off budget.
 */
export function bendAmplitudeAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  const startAmplitude = Number.isFinite(ramp.bendAmplitudeStartMeters) ? ramp.bendAmplitudeStartMeters : 3.0;
  const endAmplitude = Number.isFinite(ramp.bendAmplitudeEndMeters) ? ramp.bendAmplitudeEndMeters : 7.2;
  return lerp(startAmplitude, endAmplitude, progress);
}

function makeObstacle(random, distance, absoluteX, width) {
  const kind = random() < 0.55 ? 'rock' : 'log';
  return {
    kind,
    distance,
    x: absoluteX,
    width,
    height: kind === 'rock' ? 1.2 : 0.7,
    rotation: random() * Math.PI
  };
}

/**
 * Issue #8: one free-standing river rock for the plan's `rocks` array — the
 * reference keeps these separate from the gate buoys (`e.rocks`).
 *
 * COLLISION FOOTPRINT (documented contract, unchanged semantics): the rock
 * is a circle of radius `radius` metres (1.1 m) rendered as a faceted
 * boulder; app.js resolves it against the ship hull with a rectangle of
 * width = radius * 2 (2.2 m lateral) x 1 m downstream — the same hull band
 * every group item uses. The footprint is pure plan data: nothing here
 * touches scoring, audio, or the existing item collision loops.
 *
 * Placement invariants (all re-checked per rock by verifyCourseFairness):
 *   - never inside the fair-start zone;
 *   - never on a cross-section boundary (those slots can host an obstacle
 *     group whose guaranteed gap must stay untouched); off-boundary slots
 *     sit >= 5 m from any group cross-section;
 *   - >= 3.5 m clear of the local centreline lane (edge clearance), so a
 *     centreline-following bot always passes;
 *   - >= 1 m inside the banks;
 *   - kept outside the corridor between the neighbouring gates' gap centres,
 *     so the gap-following bot's thread line stays clear.
 *   - Determinism: the rock loop runs AFTER the obstacle-group and gate
 *     loops and consumes its own draws from the plan's PRNG stream, so the
 *     plan for seeds with zero rocks is byte-identical to the pre-overhaul
 *     generation.
 */
function makeRiverRock(random, distance, centreX, channelHalfWidth, radius, minClearance, maxClearance, side) {
  // Lateral offset band: [minClearance, maxClearance] from the local
  // centreline, keeping the rock 1 m inside the banks and leaving a clear
  // lane around the centreline so a centreline-following bot always passes.
  // `side` (-1/1) is chosen by the caller: opposite the next group's gap
  // when one is near, so rocks never block the gap-following line.
  const lo = Math.min(minClearance, maxClearance);
  const rel = side * (lo + random() * Math.max(0, maxClearance - lo));
  return {
    kind: 'river-rock',
    distance,
    x: centreX + rel,
    width: radius * 2, // collision rectangle width (see app.js resolveCollisions)
    height: 1.2,
    rotation: random() * Math.PI
  };
}

/**
 * Generate a deterministic course plan: centreline samples, obstacle groups
 * (each with a guaranteed passable gap), gates/checkpoints, and the fair-start
 * zone. Pure data; safe to run headlessly.
 *
 * @param {object} options
 * @param {number} [options.seed] deterministic PRNG seed.
 * @param {number} [options.lengthMeters] downstream length of the course.
 * @param {number} [options.channelHalfWidthMeters] half-width of the channel.
 * @param {number} [options.fairStartEndMeters] end of the bot-safe zone.
 * @param {object} [options.ramp] overrides merged over DIFFICULTY_RAMP.
 */
export function generateCoursePlan(options = {}) {
  const seed = Number.isFinite(options.seed) ? options.seed >>> 0 : DEFAULT_SEED;
  const lengthMeters = Number.isFinite(options.lengthMeters) && options.lengthMeters > 0
    ? options.lengthMeters
    : 2500;
  const spacing = Number.isFinite(options.crossSectionSpacingMeters) && options.crossSectionSpacingMeters > 0
    ? options.crossSectionSpacingMeters
    : DIFFICULTY_RAMP.crossSectionSpacingMeters;
  const ramp = { ...DIFFICULTY_RAMP, ...(options.ramp || {}) };
  // Steerable hand-off bound: k x usable travel, derived from the ACTUAL
  // cross-section spacing used for this plan (an explicit override still
  // wins, e.g. for a harness that wants to test an unbounded walk).
  const explicitJump = options.ramp && Number.isFinite(options.ramp.maxGapJumpMeters)
    ? options.ramp.maxGapJumpMeters
    : null;
  ramp.maxGapJumpMeters = explicitJump !== null
    ? explicitJump
    : steerableGapJumpMeters(spacing, ramp);
  const fairStartEnd = Number.isFinite(options.fairStartEndMeters)
    ? Math.max(0, options.fairStartEndMeters)
    : ramp.fairStartEndMeters;
  const channelHalfWidth = Number.isFinite(options.channelHalfWidthMeters)
    ? options.channelHalfWidthMeters
    : 12;

  const random = createRandom(seed);
  const crossSections = [];
  const obstacles = [];
  const gates = [];

  // --- Centreline: smooth bend sway, straight inside the fair-start zone. ---
  const bendPhase = random() * Math.PI * 2;
  const bendWaveStart = Number.isFinite(ramp.bendWavelengthStartMeters) ? ramp.bendWavelengthStartMeters : 300;
  const bendWaveEnd = Number.isFinite(ramp.bendWavelengthEndMeters) ? ramp.bendWavelengthEndMeters : 250;
  /**
   * INTEGRATED bend phase. The wavelength shortens with difficulty, so the
   * phase has to be the integral of 2*pi / wavelength(d) — evaluating
   * `d / wavelength(d)` instead adds a huge frequency chirp wherever the
   * wavelength is shrinking, which multiplies the bend's lateral RATE and
   * pushes the gaps outside the hand-off budget. With the integral, the
   * local wavelength is exactly `bendWavelengthAtDistance` and the sway's
   * slope stays inside what the hull can steer (see HANDOFF_RULE).
   */
  function bendPhaseAt(distance) {
    const w0 = bendWaveStart;
    const w1 = bendWaveEnd;
    const rampEnd = ramp.rampDistanceMeters;
    if (!(w0 > 0) || !(w1 > 0) || w0 === w1 || !(rampEnd > 0)) {
      return (distance / (w0 > 0 ? w0 : 1)) * Math.PI * 2;
    }
    const span = w1 - w0;
    const dR = Math.min(distance, rampEnd);
    let phase = ((Math.PI * 2 * rampEnd) / span) * Math.log((w0 + (span * dR) / rampEnd) / w0);
    if (distance > rampEnd) {
      phase += (Math.PI * 2 * (distance - rampEnd)) / w1;
    }
    return phase;
  }
  function centrelineAt(distance) {
    if (distance <= fairStartEnd) {
      return 0;
    }
    const d = distance - fairStartEnd;
    const fade = smoothstep(d / ramp.bendFadeMeters);
    const amplitude = bendAmplitudeAtDistance(d, ramp);
    const phase = bendPhaseAt(d);
    const wave = Math.sin(phase + bendPhase);
    const swell = Math.sin(phase / BEND_SHAPE.swellRatio + bendPhase * 1.7);
    const offset = fade * (wave * BEND_SHAPE.share + swell * BEND_SHAPE.swellShare) * amplitude;
    // Keep the channel inside the banks (round 4: 0.6 of the half-width).
    const bendClamp = channelHalfWidth * (Number.isFinite(ramp.bendClampFraction) ? ramp.bendClampFraction : 0.6);
    return clamp(offset, -bendClamp, bendClamp);
  }

  const sectionCount = Math.floor(lengthMeters / spacing);
  for (let i = 0; i <= sectionCount; i += 1) {
    const distance = i * spacing;
    crossSections.push({ distance, centreX: centrelineAt(distance) });
  }

  // --- Obstacles: groups that fill the channel beside one guaranteed gap. ---
  // Steerable hand-off rule (round 4): the gap centre is tracked in ABSOLUTE
  // channel coordinates, because the hull's lateral position is absolute — a
  // bend that swings the river sideways moves the gap in world x, so the
  // hand-off budget has to cover the bend AND the walk together. Each
  // consecutive group's gap-centre shift is therefore bounded to k x usable
  // travel (k = 0.65, usable travel = spacing - 2 x hull half-length = 4.2 m
  // -> 2.73 m). The bend eats its share of that budget; whatever is left is
  // the walk. That keeps every gap reachable at that distance's speed while
  // letting the bends sharpen independently.
  let previousGapCentre = null;
  let previousDistance = null;
  for (const section of crossSections) {
    const distance = section.distance;
    if (distance < fairStartEnd) {
      continue; // fair-start zone: guaranteed empty
    }
    const expected = obstacleDensityAtDistance(distance, ramp) * spacing;
    if (random() >= expected) {
      continue; // no obstacle group in this cross-section
    }

    const gapWidth = gapWidthAtDistance(distance, ramp);
    // Both flanks of a gate keep at least `minFlankWidthMeters`, so EVERY
    // gate carries the full red-port / green-starboard buoy pair (round 4).
    const minFlankWidth = Number.isFinite(ramp.minFlankWidthMeters) ? ramp.minFlankWidthMeters : 1.5;
    // BEND RESERVE: the most the centreline itself can slide across one
    // cross-section spacing here. Keeping that much extra clearance from the
    // flanks means a bend can never shove this gap's channel band outside the
    // hand-off window of the previous gap (which would force an unreachable
    // jump). 1.15x is the margin for the fade-in and rounding.
    const bendReserve = bendSlopeAtDistance(distance, ramp) * spacing * 1.15;
    const maxRel = Math.max(0, channelHalfWidth - gapWidth / 2 - minFlankWidth - bendReserve);
    const centreX = section.centreX;
    const bandLo = centreX - maxRel;
    const bandHi = centreX + maxRel;
    // Hand-off budget for this pair: k x usable travel between the two
    // groups, where the usable travel is the spacing the hull actually gets
    // minus its own length. A pair one cross-section apart gets 2.73 m; a
    // pair further apart gets proportionally more, because the hull has that
    // much more river to shift across.
    const handoff = previousGapCentre === null
      ? null
      : steerableGapJumpMeters(distance - previousDistance, ramp);
    const walkStep = (random() * 2 - 1) * (handoff === null ? ramp.maxGapJumpMeters : handoff);
    const candidate = previousGapCentre === null ? centreX : previousGapCentre + walkStep;
    let gapCentre = clamp(candidate, bandLo, bandHi);
    if (handoff !== null) {
      // Intersect the hand-off window with this gap's channel band. The
      // hand-off bound wins wherever the two overlap; the bend reserve on the
      // band (above) keeps them overlapping in practice.
      const lo = Math.max(bandLo, previousGapCentre - handoff);
      const hi = Math.min(bandHi, previousGapCentre + handoff);
      gapCentre = lo <= hi
        ? clamp(candidate, lo, hi)
        : (bandHi < previousGapCentre ? bandHi : bandLo);
    }
    const gapRel = gapCentre - centreX;
    previousGapCentre = gapCentre;
    previousDistance = distance;

    const gapLeftRel = gapRel - gapWidth / 2;
    const gapRightRel = gapRel + gapWidth / 2;
    const leftSpan = gapLeftRel - -channelHalfWidth;
    const rightSpan = channelHalfWidth - gapRightRel;

    // Footprints exactly fill the spans they cover, so obstacles can never
    // intrude into the gap. Rocks/logs alternate for readability.
    const items = [];
    if (leftSpan > 0.4) {
      items.push(makeObstacle(random, distance, centreX - channelHalfWidth + leftSpan / 2, leftSpan));
    }
    if (rightSpan > 0.4) {
      items.push(makeObstacle(random, distance, centreX + gapRightRel + rightSpan / 2, rightSpan));
    }
    if (items.length === 0) {
      continue;
    }
    obstacles.push({
      distance,
      centreX,
      gapCentreRel: gapRel,
      gapCentre: centreX + gapRel,
      gapWidth,
      items
    });
  }

  // --- Gates/checkpoints every 500 m, spanning the full channel. ---
  const gateSpacing = 500;
  for (let distance = gateSpacing; distance <= lengthMeters; distance += gateSpacing) {
    gates.push({
      distance,
      kind: 'checkpoint',
      centreX: centrelineAt(distance),
      width: channelHalfWidth * 2 - 4,
      height: 3
    });
  }

  // --- Free-standing river rocks (issue #8): collidable obstacles in the
  // river itself, like the reference's per-chunk e.rocks array. Generated
  // AFTER the groups/gates loops so their PRNG draws cannot shift any
  // existing plan value. Placement invariants (all re-checked per rock by
  // verifyCourseFairness):
  //   - never inside the fair-start zone;
  //   - never on a cross-section boundary (multiples of the cross-section
  //     spacing): those slots can host an obstacle group, and groups own
  //     their guaranteed gap. Off-boundary slots sit >= 5 m from any group
  //     cross-section, so a group's collision band can never reach the
  //     rock's footprint;
  //   - never within 6 m of a gate band;
  //   - lateral offset from the local centreline in [4.6, channelHalfWidth
  //     - rockRadius - 1], so the rock keeps a 3.5 m clear lane around the
  //     centreline (a bot following the centreline always passes) and stays
  //     1 m inside the banks;
  //   - density ramps 0 -> 2.2 rocks/100 m with difficulty (the reference's
  //     chunks carry ~4 rocks per 64 m of river); per-slot probability is
  //     clamped to 1.
  const rocks = [];
  {
    const rockPer100mEnd = 2.2;
    const rockRadius = 1.1;
    const rockSpacing = 15; // metres between candidate rock slots
    const minRockRel = 4.6; // centre offset keeping the centreline lane clear
    // (edge clearance 4.6 - 1.1 = 3.5 m).
    const maxRockRel = channelHalfWidth - rockRadius - 1;
    for (let distance = fairStartEnd + rockSpacing; distance <= lengthMeters; distance += rockSpacing) {
      if (distance % spacing === 0) continue; // group slots own the boundary
      const progress = Math.min(1, distance / ramp.rampDistanceMeters);
      // Per-slot probability, ramped with difficulty: 0 at the fair start
      // toward ~2.2 rocks/100 m at 2 km (a slot every 15 m is taken with
      // probability 0.33 at full ramp — the reference's chunks carry ~4
      // rocks per 64 m of river).
      const expected = ((rockPer100mEnd * progress) / 100) * rockSpacing;
      if (random() >= Math.min(1, expected)) continue;
      // Keep rocks clear of gate bands too (checkpoints stay visually clean).
      if (distance % gateSpacing < 6) continue;
      // CORRIDOR RULE: a gap-following bot threads the line between the gap
      // centres of the neighbouring gates (and rides the centreline outside
      // their lookahead, where the 3.5 m clearance above already protects
      // it). A rock parked inside that corridor would force it to swerve out
      // of a gap it is threading — including a rock a few metres BEHIND a
      // gate, which used to land in that gate's exit lane. So a rock keeps
      // clear of the corridor band (gap centre +/- rockRadius, hull half
      // width and a margin); if neither side of the channel has room, the
      // slot is skipped.
      const rockCentreX = centrelineAt(distance);
      const corridor = [];
      let previousGate = null;
      let nextGate = null;
      for (const group of obstacles) {
        if (group.distance <= distance) {
          previousGate = group;
          continue;
        }
        nextGate = group;
        break;
      }
      const corridorLookahead = 80; // the bot's ~60 m lookahead plus its exit
      if (previousGate !== null && distance - previousGate.distance <= corridorLookahead) {
        corridor.push(previousGate.gapCentre);
      }
      if (nextGate !== null && nextGate.distance - distance <= corridorLookahead) {
        corridor.push(nextGate.gapCentre);
      }
      if (corridor.length === 0) {
        corridor.push(rockCentreX);
      }
      const corridorSafe = rockRadius + HANDOFF_RULE.hullHalfWidthMeters + 0.4;
      const corridorLo = Math.min.apply(null, corridor) - corridorSafe;
      const corridorHi = Math.max.apply(null, corridor) + corridorSafe;
      const preferredSide = random() < 0.5 ? 1 : -1;
      let chosen = null;
      for (const side of [preferredSide, -preferredSide]) {
        const bandLo = side > 0 ? rockCentreX + minRockRel : rockCentreX - maxRockRel;
        const bandHi = side > 0 ? rockCentreX + maxRockRel : rockCentreX - minRockRel;
        // The allowed pieces of this band are the parts outside the corridor.
        const pieces = [];
        if (bandLo < corridorLo) pieces.push([bandLo, Math.min(bandHi, corridorLo)]);
        if (bandHi > corridorHi) pieces.push([Math.max(bandLo, corridorHi), bandHi]);
        let best = null;
        for (const piece of pieces) {
          if (piece[1] - piece[0] < 0.5) continue;
          if (best === null || piece[1] - piece[0] > best[1] - best[0]) best = piece;
        }
        if (best !== null) {
          const a = Math.abs(best[0] - rockCentreX);
          const b = Math.abs(best[1] - rockCentreX);
          chosen = { side, lo: Math.min(a, b), hi: Math.max(a, b) };
          break;
        }
      }
      if (chosen === null) continue;
      rocks.push(makeRiverRock(random, distance, rockCentreX, channelHalfWidth, rockRadius, chosen.lo, chosen.hi, chosen.side));
    }
  }

  return Object.freeze({
    seed,
    lengthMeters,
    crossSectionSpacingMeters: spacing,
    fairStartEndMeters: fairStartEnd,
    channelHalfWidthMeters: channelHalfWidth,
    ramp,
    crossSections: Object.freeze(crossSections),
    obstacles: Object.freeze(obstacles),
    rocks: Object.freeze(rocks),
    gates: Object.freeze(gates),
    centrelineAt
  });
}

/**
 * The guaranteed passable gap a bot should aim for at a downstream distance.
 * Inside an obstacle group's cross-section this is that group's gap; between
 * groups the whole channel is open. Returned centre is absolute (channel
 * coordinates); `width` is always >= ramp.minGapWidthMeters.
 */
export function guaranteedGapAt(plan, distanceMeters) {
  let best = null;
  let bestDistance = Infinity;
  for (const group of plan.obstacles) {
    const delta = Math.abs(group.distance - distanceMeters);
    if (delta < bestDistance) {
      bestDistance = delta;
      best = group;
    }
  }
  const tolerance = plan.crossSectionSpacingMeters / 2 + 1e-6;
  if (best && bestDistance <= tolerance) {
    return { centreX: best.gapCentre, width: best.gapWidth, obstacleGroup: true };
  }
  return { centreX: plan.centrelineAt(distanceMeters), width: plan.channelHalfWidthMeters * 2, obstacleGroup: false };
}

// ---------------------------------------------------------------------------
// Headless fairness checks (pure; no THREE, no DOM)
// ---------------------------------------------------------------------------

/**
 * Measure obstacle spawn density (obstacle groups per 100 m) inside
 * [fromMeters, toMeters). One group is one spawn event: the rocks/logs that
 * share a cross-section around a single guaranteed gap.
 */
export function measureDensity(plan, fromMeters, toMeters) {
  let count = 0;
  for (const group of plan.obstacles) {
    if (group.distance >= fromMeters && group.distance < toMeters) {
      count += 1;
    }
  }
  const span = toMeters - fromMeters;
  return span > 0 ? (count / span) * 100 : 0;
}

function minGapWidth(groups) {
  let min = Infinity;
  for (const group of groups) {
    if (group.gapWidth < min) {
      min = group.gapWidth;
    }
  }
  return min === Infinity ? 0 : min;
}

/**
 * Largest ABSOLUTE gap-centre shift between consecutive groups. The hull's
 * lateral position is absolute, so this — not the centreline-relative jump —
 * is the distance the ship has to cover between two gates; it is what the
 * steerable hand-off bound limits.
 */
function maxObservedGapJump(groups) {
  let max = 0;
  for (let i = 1; i < groups.length; i += 1) {
    max = Math.max(max, Math.abs(groups[i].gapCentre - groups[i - 1].gapCentre));
  }
  return max;
}

/** Largest fraction of its hand-off budget any consecutive pair uses (<= 1
 *  when the steerable hand-off rule holds). */
function maxObservedHandoffRatio(groups, ramp) {
  let max = 0;
  for (let i = 1; i < groups.length; i += 1) {
    const handoff = steerableGapJumpMeters(groups[i].distance - groups[i - 1].distance, ramp);
    if (!(handoff > 0)) continue;
    max = Math.max(max, Math.abs(groups[i].gapCentre - groups[i - 1].gapCentre) / handoff);
  }
  return max;
}

function maxCentrelineOffset(plan) {
  let max = 0;
  for (const section of plan.crossSections) {
    if (section.distance > plan.fairStartEndMeters) {
      max = Math.max(max, Math.abs(section.centreX));
    }
  }
  return max;
}

/**
 * Verify the fairness contract of a generated plan:
 *   - no obstacle groups inside the fair-start zone;
 *   - every gap is at least minGapWidthMeters wide and fully inside the
 *     channel at its distance;
 *   - the gap's centreline-relative position never jumps more than
 *     maxGapJumpMeters (k x usable travel) between consecutive groups — the
 *     steerable hand-off rule;
 *   - no obstacle footprint intrudes into a gap;
 *   - every gate carries an obstacle on BOTH flanks of its gap (the red-port /
 *     green-starboard buoy pair stays legible);
 *   - the fair-start centreline is straight;
 *   - every cross-section has a passable gap (guaranteedGapAt width).
 *
 * Returns { ok, violations, measurements }.
 */
export function verifyCourseFairness(plan) {
  const violations = [];
  const ramp = plan.ramp;
  const minGap = ramp.minGapWidthMeters;
  let previousGroup = null;

  for (const group of plan.obstacles) {
    if (group.distance < plan.fairStartEndMeters) {
      violations.push({ type: 'obstacle-in-fair-start', distance: group.distance });
    }
    if (group.gapWidth < minGap - 1e-9) {
      violations.push({ type: 'gap-too-narrow', distance: group.distance, gapWidth: group.gapWidth });
    }
    if (Math.abs(group.gapCentreRel) + group.gapWidth / 2 > plan.channelHalfWidthMeters + 1e-9) {
      violations.push({ type: 'gap-outside-channel', distance: group.distance });
    }
    // Steerable hand-off rule: the gap's ABSOLUTE centre may not shift more
    // than k x usable travel between consecutive groups (bend + walk), so the
    // next gap is always inside the hull's lateral reach.
    if (previousGroup !== null) {
      const handoff = steerableGapJumpMeters(group.distance - previousGroup.distance, ramp);
      const shift = Math.abs(group.gapCentre - previousGroup.gapCentre);
      if (shift > handoff + 1e-9) {
        violations.push({ type: 'gap-jump-too-large', distance: group.distance, jump: shift, allowed: handoff });
      }
    }
    previousGroup = group;

    // Obstacles must never intrude into the gap (compare in centreline-relative
    // coordinates; item.x is absolute), and each flank must carry one so the
    // gate's red/green buoy pair always reads as a pair.
    const gapLeftRel = group.gapCentreRel - group.gapWidth / 2;
    const gapRightRel = group.gapCentreRel + group.gapWidth / 2;
    let portFlank = false;
    let starboardFlank = false;
    for (const item of group.items) {
      const itemRel = item.x - group.centreX;
      const itemLeft = itemRel - item.width / 2;
      const itemRight = itemRel + item.width / 2;
      if (itemRight > gapLeftRel + 1e-9 && itemLeft < gapRightRel - 1e-9) {
        violations.push({ type: 'obstacle-in-gap', distance: group.distance, obstacleX: item.x });
      }
      if (itemRight <= gapLeftRel + 1e-9) portFlank = true;
      if (itemLeft >= gapRightRel - 1e-9) starboardFlank = true;
    }
    if (!portFlank || !starboardFlank) {
      violations.push({ type: 'gate-missing-flank', distance: group.distance });
    }
  }

  // Fair-start zone: straight centreline.
  for (const section of plan.crossSections) {
    if (section.distance <= plan.fairStartEndMeters && Math.abs(section.centreX) > 1e-9) {
      violations.push({ type: 'fair-start-not-straight', distance: section.distance });
      break;
    }
  }

  // Free-standing river rocks (issue #8): fairness contract per rock —
  // never inside the fair start, never on a cross-section boundary (those
  // slots can host an obstacle group whose gap must stay untouched; off
  // boundary the rock sits >= 5 m clear of any group band), never outside
  // the channel with a 1 m bank margin, and never within 3.5 m of the local
  // centreline (edge clearance) so the centreline-following bot always has
  // a free lane.
  const minRockClearance = 3.5;
  const rockSectionSpacing = plan.crossSectionSpacingMeters;
  for (const rock of plan.rocks || []) {
    if (rock.distance < plan.fairStartEndMeters) {
      violations.push({ type: 'rock-in-fair-start', distance: rock.distance });
    }
    if (rockSectionSpacing > 0 && rock.distance % rockSectionSpacing === 0) {
      violations.push({ type: 'rock-in-obstacle-section', distance: rock.distance });
    }
    const rockRel = rock.x - plan.centrelineAt(rock.distance);
    if (Math.abs(rockRel) + rock.width / 2 > plan.channelHalfWidthMeters - 1 + 1e-9) {
      violations.push({ type: 'rock-outside-channel', distance: rock.distance });
    }
    if (Math.abs(rockRel) - rock.width / 2 < minRockClearance - 1e-9) {
      violations.push({ type: 'rock-blocks-centreline', distance: rock.distance });
    }
  }

  // Every cross-section must offer a passable gap.
  for (const section of plan.crossSections) {
    const gap = guaranteedGapAt(plan, section.distance);
    if (gap.width < minGap - 1e-9) {
      violations.push({ type: 'cross-section-impassable', distance: section.distance, width: gap.width });
    }
  }

  const density0m = measureDensity(plan, 0, Math.min(100, plan.lengthMeters));
  const density2km = measureDensity(plan, 2000, Math.min(2200, plan.lengthMeters));

  return {
    ok: violations.length === 0,
    violations,
    measurements: {
      obstacleGroups: plan.obstacles.length,
      obstacleCount: plan.obstacles.reduce((sum, group) => sum + group.items.length, 0),
      gates: plan.gates.length,
      densityPer100mAt0m: density0m,
      densityPer100mAt2km: density2km,
      minGapWidth: minGapWidth(plan.obstacles),
      maxGapJump: maxObservedGapJump(plan.obstacles),
      maxGapJumpAllowed: ramp.maxGapJumpMeters,
      maxHandoffRatio: maxObservedHandoffRatio(plan.obstacles, ramp),
      maxCentrelineOffset: maxCentrelineOffset(plan),
      riverRocks: (plan.rocks || []).length
    }
  };
}

// ---------------------------------------------------------------------------
// Three.js adapter — backward-compatible Stage 0b surface plus course data
// ---------------------------------------------------------------------------

// Visual overhaul palette: gate obstacles render as the sample's red/green
// buoys in the exact slots the rock/log meshes used to occupy. The keys stay
// `rock`/`log` because they are plan-item kinds (pure logic, unchanged); the
// colors are the buoy paints. Round 4: the paint is chosen by GATE SIDE
// (port/left = red, starboard/right = green), not by item kind — see the
// obstacle loop below.
const OBSTACLE_COLORS = Object.freeze({
  rock: 0xf04a3e, // vivid signal-red buoy body — PORT (left of the gap)
  log: 0x3ecf62, // vivid signal-green buoy body — STARBOARD (right of the gap)
  cap: 0xfdfdff, // white buoy cap / white rock filler
  riverRock: 0x4c5563, // dark faceted boulder (issue #8 river rocks)
  riverRockTop: 0x67707e, // lighter facet crown so the boulder reads 3D
  foamCollar: 0xeaf4ff, // whitewater collar hugging each river rock
  snow: 0xf3f7fb // snow terrain
});

const GATE_COLOR = 0xf4c542;

// Deterministic hash for the visual terrain scatter (pure; never feeds the
// plan, collision, or anything headless).
function hash01(n) {
  let t = (n + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function createCourse(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'procedural-course';
  group.userData.stage = '1';

  const plan = options.plan || generateCoursePlan(options);

  // --- THE single authoritative centreline --------------------------------
  // Course fair-play contract (issues #4 / #9): ONE centreline source drives
  // EVERY lateral placement — buoys, gates, and filler rocks come straight
  // from the plan (which is generated from this same function), and the snow
  // banks, contour bands, and prop scatter all derive from it below. The old
  // diverging "visualCentreAt" meander line is GONE: nothing visual is ever
  // placed off the authoritative line, so no bank, tree, rock, or contour
  // can land on water and gates/buoys can never cross a bank at bends.
  //
  // Unified API:
  //   plan.centrelineAt(distance) -> lateral centre (meters, absolute)
  //   createCourse(...).getCentrelineAt() -> the same function
  // water.js paints its ribbon around options.centrelineAt too, so water,
  // banks, buoys, gates, and decor all read the same line.
  const centrelineAt = plan.centrelineAt;

  // --- Snow banks ---------------------------------------------------------
  // The reference frame is a snow-white terrain FIELD filling both sides of
  // the channel: soft contour lines, dense clusters of white sphere trees,
  // tiny houses, and small dark-accented props. All of it is deterministic
  // (seeded hash of an integer cell) and purely visual; nothing here feeds
  // the collision or plan logic. The scatter spans the whole camera width so
  // the banks never show an outer edge.
  const bankLength = plan.lengthMeters + 240;
  const bankCenterZ = -plan.lengthMeters / 2 + 60;
  // The visual field only has to cover the camera frame: at the sample
  // framing the frame is ~62 m tall and ~100 m wide, so 70 m half-width is
  // comfortably past the frame edge on any reasonable aspect.
  const fieldHalfWidth = 70;

  // Bright high-key snow, iteration 8: the sample's banks read BRIGHT
  // WHITE / very light cool grey on BOTH banks — the shaded bank no longer
  // sinks into bluish-grey. A faint cool-white emissive lift raises the
  // shadow side without flattening the lit side.
  const snowMaterial = new THREE.MeshStandardMaterial({
    // Vertex colours carry the reference's land -> high lerp with height
    // (issue #3); the material colour stays white so vertex tints multiply
    // through cleanly.
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
    emissive: 0xdde6f2,
    emissiveIntensity: 0.32
  });
  const contourMaterial = new THREE.MeshStandardMaterial({
    color: 0xbcc3cd,
    roughness: 0.9,
    metalness: 0,
    emissive: 0x000000
  });

  // Snow field per side: starts hard at the channel edge (the waterline
  // foam line from water.js covers the seam) and stretches far past the
  // camera frame. The field receives the soft shadow of the tree clusters,
  // like the sample. Crucially the INNER edge of each field follows the ONE
  // authoritative centreline (centrelineAt) — the exact same line the water
  // ribbon (water.js), buoys, and gates are placed on — so the snow, water,
  // and gameplay can never cross at a bend. This is purely visual: the
  // field is built in the course group's local space from the plan's
  // centreline data; collision and the plan itself are untouched.
  const visualHalfWidth = Number.isFinite(options.visualChannelHalfWidthMeters)
    ? options.visualChannelHalfWidthMeters
    : plan.channelHalfWidthMeters + 14;

  // Inner edge = the painted waterline + a 1.2 m snow overlap under the
  // foam strip, so no water edge is ever exposed raw.
  const fieldInner = visualHalfWidth + 1.2;
  const fieldWidth = fieldHalfWidth - fieldInner;

  // --- Elevation-following terrain -----------------------------------------
  // Issue #3, mechanics extracted from the reference (rapids.html):
  //   rEdge(p) = |x - centre(z)| - halfWidth   distance out from the waterline
  //   rBump(p) = layered sine "hills" in [0, 1]
  //   rRise(p) = smoothstep(2, 15, rEdge) * rBump   terrain rise off the river
  //   contour sheets: N horizontal planes at growing heights, each fragment
  //                 discarded unless rRise * RISE >= its level, with the land
  //                 colour lerped land -> high by level.
  // The old random concentric torus "swirls" and straight strokes are
  // REPLACED by this: a bank heightfield sampled per vertex, stepped contour
  // bands extracted as the level-set of that SAME heightfield, and land
  // colour lerped with height. Everything is evaluated at absolute (x, z) so
  // the scrolling group placement never shifts the terrain under the props.

  // Height scale (meters) at which the rise reaches full effect. The bank
  // base sits at y=0.3, so rise up to ~1.3 m reads as gentle relief from the
  // top-down camera; props and contours are grounded against the same
  // function, so nothing floats or sinks.
  const TERRAIN_RISE_SCALE = 1.3;

  // rBump: the reference's layered sine hills, phase-shifted by the plan
  // seed so each course gets its own hill pattern, plus two FINER hills so
  // the terrain relief carries ~10-20 m structure. The contour bands trace
  // this field's level sets, and a level-set can only curve as much as the
  // relief it follows: with the reference's long hills alone (37-57 m
  // wavelengths) every band reads as a near-straight chord across the ~62 m
  // camera frame. The finer hills make the level sets wiggle and read as
  // curved contour lines hugging the rise/fall. Visual only: the band
  // levels, the rise envelope, and every gameplay/fairness contract are
  // unchanged (this field never feeds the plan or collision).
  const bumpPhase = (plan.seed % 1024) * 0.011;
  function terrainBump(x, z) {
    return 0.5 + 0.5 * (
      Math.sin(x * 0.17 + z * 0.06 + bumpPhase)
      + Math.sin(z * 0.11 - x * 0.08 + 2 + bumpPhase * 1.7)
      + 0.6 * Math.sin(x * 0.27 + z * 0.19 + 1 + bumpPhase * 0.6)
      + 0.55 * Math.sin(x * 0.55 + z * 0.34 + 4 + bumpPhase * 2.3)
      + 0.45 * Math.sin(x * 0.31 - z * 0.62 + 1.3 + bumpPhase * 0.9)
    ) / 3.6;
  }

  // rRise: 0 AT the waterline (so the terrain never rises over the painted
  // channel), growing to full amplitude ~15 m out, modulated by the bump
  // hills.
  function terrainRise(x, z, distance) {
    const edge = Math.abs(x - centrelineAt(Math.max(0, distance))) - visualHalfWidth;
    const t = clamp((edge - 2) / 13, 0, 1);
    return t * t * (3 - 2 * t) * terrainBump(x, z);
  }

  // Bank ground height (y) at an absolute point. Shared by the bank field,
  // the contour bands, and every scattered prop so they all sit on the same
  // surface.
  function terrainHeightAt(x, z, distance) {
    return 0.3 + terrainRise(x, z, distance) * TERRAIN_RISE_SCALE;
  }

  // Land colour lerps with height (reference: land -> high): low ground
  // keeps the sample's bright high-key snow; high ground reads as a cool
  // bright crest.
  const TERRAIN_LOW_COLOR = options.bankColor ?? 0xfbf8f2;
  const terrainHighColor = new THREE.Color(TERRAIN_LOW_COLOR)
    .lerp(new THREE.Color(0xffffff), 0.9);

  // ONE dry-land test for every scattered point: a point is only placed
  // when it is at least 2.2 m clear of the authoritative waterline (the
  // painted foam band spans ~1.9 m each side of it). Because the banks,
  // props, and contour bands all evaluate this against the SAME
  // centrelineAt, no visual can land on water at any bend.
  function isOnDryLand(px, pz) {
    const lateral = Math.abs(px - centrelineAt(Math.max(0, -pz)));
    return lateral >= visualHalfWidth + 2.2;
  }

  // Bank ground field per side: a swept strip that winds with the ONE
  // authoritative centreline (inner edge at the painted waterline) and rises
  // with terrainHeightAt across its width. Per-vertex height + colour lets
  // one mesh carry both the relief and the land->high colour lerp.
  const CONTOUR_LEVELS = 5; // stepped contour bands above the base ground
  const bankStations = 220;
  const bankColumns = 8;
  const bankFieldGeometries = [];
  function buildBankField(side) {
    const vertexCount = bankStations * bankColumns;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const indices = [];
    const lowR = ((TERRAIN_LOW_COLOR >> 16) & 255) / 255;
    const lowG = ((TERRAIN_LOW_COLOR >> 8) & 255) / 255;
    const lowB = (TERRAIN_LOW_COLOR & 255) / 255;
    for (let row = 0; row < bankStations; row += 1) {
      const z = bankCenterZ + bankLength / 2 - (row / (bankStations - 1)) * bankLength;
      const distance = -z; // course-group local space: distance = -localZ
      // The inner edge follows the ONE authoritative centreline the water
      // ribbon paints and gameplay reads, so the snow always meets the
      // water at the painted waterline — including inside the S-curve.
      const centre = centrelineAt(Math.max(0, distance));
      const innerX = centre + side * fieldInner;
      const outerX = side * fieldHalfWidth;
      for (let col = 0; col < bankColumns; col += 1) {
        const i = row * bankColumns + col;
        const u = col / (bankColumns - 1);
        const x = innerX + (outerX - innerX) * u;
        const h = terrainHeightAt(x, z, distance);
        positions[i * 3] = x;
        positions[i * 3 + 1] = h;
        positions[i * 3 + 2] = z;
        // Land colour lerps with height, like the reference's land/high mix.
        const t = clamp((h - 0.3) / 1.0, 0, 1);
        colors[i * 3] = lerp(lowR, terrainHighColor.r, t);
        colors[i * 3 + 1] = lerp(lowG, terrainHighColor.g, t);
        colors[i * 3 + 2] = lerp(lowB, terrainHighColor.b, t);
      }
    }
    for (let row = 0; row < bankStations - 1; row += 1) {
      for (let col = 0; col < bankColumns - 1; col += 1) {
        const a = row * bankColumns + col;
        const b = a + 1;
        const c = a + bankColumns;
        const d = c + 1;
        // Wind so the top face points up (+y) toward the camera; both sides
        // wind identically upward (iteration 6 fix, preserved).
        indices.push(a, b, c, b, d, c);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    bankFieldGeometries.push(geometry);
    const field = new THREE.Mesh(geometry, snowMaterial);
    field.receiveShadow = true;
    group.add(field);
  }
  buildBankField(-1);
  buildBankField(1);

  // Contour BANDS: elevation-following level-set outlines of the same
  // heightfield (the reference's contour sheets, traced in the ground
  // plane). For each contour level (ground heights stepping 0.22 m above
  // the base) the band is extracted with MARCHING SQUARES: the bank strip
  // is sampled on a grid, each cell's four corners are classified against
  // the level, and the iso-contour segment(s) through the cell are emitted.
  // Segments are then CHAINED into contiguous polylines (shared endpoints)
  // and emitted as one ribbon per chain — shared vertices, no per-segment
  // boxes — with every vertex seated on the terrain surface
  // (terrainHeightAt + a small offset).
  //
  // Marching squares is what makes the lines read CURVED: the level-set of
  // the bump hills is a smooth curve, and marching squares follows it
  // segment-by-segment instead of drawing one straight chord between the
  // first and last crossing of a z-station (which is what made the old
  // bands read as random straight sticks). Because the level-set is
  // computed FROM the heightfield, the contours trace terrain rise/fall
  // instead of being random concentric rings. Visual only: the band levels
  // and contourMaterial are unchanged and nothing here feeds the plan or
  // collision.
  const contourBandGeometries = [];
  function addContourBands() {
    const BAND_LIFT = 0.03;    // sit just above the ground, like the reference
    const BAND_HALF_WIDTH = 0.22;
    // Grid resolution: ~2 m cells along the bank, ~1.5 m across it.
    const gridRows = 260;
    const gridCols = 34;
    for (let level = 1; level <= CONTOUR_LEVELS; level += 1) {
      const target = 0.3 + level * 0.22;
      for (const side of [-1, 1]) {
        // Sample the bank strip on a grid. Each cell stores the four corner
        // heights; the iso-contour through the cell is found by linear
        // interpolation on the cell edges (marching squares).
        const heights = [];
        const xs = [];
        const zs = [];
        for (let r = 0; r <= gridRows; r += 1) {
          const t = r / gridRows;
          const z = bankCenterZ + bankLength / 2 - t * bankLength;
          const d = Math.max(0, -z);
          const innerEdge = centrelineAt(d) + side * fieldInner;
          const outerEdge = side * fieldHalfWidth;
          const rowX = [];
          const rowH = [];
          for (let c = 0; c <= gridCols; c += 1) {
            const x = innerEdge + (outerEdge - innerEdge) * (c / gridCols);
            rowX.push(x);
            rowH.push(terrainHeightAt(x, z, d));
          }
          xs.push(rowX);
          zs.push(z);
          heights.push(rowH);
        }
        // Marching squares: collect the iso-contour segments. Each segment
        // is a pair of points (on cell edges) in (x, z).
        const segments = [];
        for (let r = 0; r < gridRows; r += 1) {
          for (let c = 0; c < gridCols; c += 1) {
            // Corner heights: a=(r,c) b=(r,c+1) c2=(r+1,c+1) d=(r+1,c).
            const ha = heights[r][c];
            const hb = heights[r][c + 1];
            const hc = heights[r + 1][c + 1];
            const hd = heights[r + 1][c];
            // Corner positions.
            const xa = xs[r][c];
            const xb = xs[r][c + 1];
            const xc = xs[r + 1][c + 1];
            const xd = xs[r + 1][c];
            const za = zs[r];
            const zc = zs[r + 1];
            // Classify each corner as inside (>= target) or outside.
            const ia = ha >= target ? 1 : 0;
            const ib = hb >= target ? 1 : 0;
            const ic = hc >= target ? 1 : 0;
            const id = hd >= target ? 1 : 0;
            const code = ia | (ib << 1) | (ic << 2) | (id << 3);
            if (code === 0x0 || code === 0xf) continue; // no crossing
            // Interpolate a crossing point on an edge whose endpoints
            // straddle the target.
            const lerpX = (x0, x1, h0, h1) => x0 + (x1 - x0) * ((target - h0) / (h1 - h0));
            const lerpZ = (z0, z1, h0, h1) => z0 + (z1 - z0) * ((target - h0) / (h1 - h0));
            const pts = [];
            // Edge a-b (top): straddles if ia != ib.
            if (ia !== ib) pts.push([lerpX(xa, xb, ha, hb), za]);
            // Edge b-c (right): straddles if ib != ic.
            if (ib !== ic) pts.push([xb, lerpZ(za, zc, hb, hc)]);
            // Edge c-d (bottom): straddles if ic != id.
            if (ic !== id) pts.push([lerpX(xc, xd, hc, hd), zc]);
            // Edge d-a (left): straddles if id != ia.
            if (id !== ia) pts.push([xa, lerpZ(zc, za, hd, ha)]);
            if (pts.length >= 2) segments.push([pts[0], pts[1]]);
            if (pts.length === 4) segments.push([pts[2], pts[3]]); // saddle
          }
        }
        if (segments.length === 0) continue;
        // Chain segments into polylines by matching shared endpoints.
        const chains = chainSegments(segments, 1e-3);
        // Emit each chain as one ribbon strip with shared vertices.
        for (const chain of chains) {
          if (chain.length < 2) continue;
          const vertexCount = chain.length * 2;
          const positions = new Float32Array(vertexCount * 3);
          const indices = [];
          for (let i = 0; i < chain.length; i += 1) {
            const [x, z] = chain[i];
            const d = Math.max(0, -z);
            const ground = terrainHeightAt(x, z, d) + BAND_LIFT;
            positions[i * 6] = x - BAND_HALF_WIDTH;
            positions[i * 6 + 1] = ground;
            positions[i * 6 + 2] = z;
            positions[i * 6 + 3] = x + BAND_HALF_WIDTH;
            positions[i * 6 + 4] = ground;
            positions[i * 6 + 5] = z;
          }
          for (let i = 0; i < chain.length - 1; i += 1) {
            const a = i * 2;
            // Wind so the strip faces up (+y) toward the camera.
            indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
          const geometry = new THREE.BufferGeometry();
          geometry.setIndex(indices);
          geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          geometry.computeVertexNormals();
          contourBandGeometries.push(geometry);
          group.add(new THREE.Mesh(geometry, contourMaterial));
        }
      }
    }
  }
  // Join marching-squares segments into contiguous polylines. Each segment
  // is [p0, p1]; segments sharing an endpoint (within `eps`) are linked.
  // Returns an array of point arrays (chains).
  function chainSegments(segments, eps) {
    const key = (p) => `${Math.round(p[0] / eps)}:${Math.round(p[1] / eps)}`;
    const byKey = new Map();
    segments.forEach((seg, i) => {
      for (const p of seg) {
        const k = key(p);
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push({ seg: i, p });
      }
    });
    const used = new Array(segments.length).fill(false);
    const chains = [];
    for (let start = 0; start < segments.length; start += 1) {
      if (used[start]) continue;
      used[start] = true;
      const chain = [segments[start][0], segments[start][1]];
      // Grow the chain forward and backward by endpoint matching.
      let grew = true;
      while (grew) {
        grew = false;
        for (const end of [chain.length - 1, 0]) {
          const tip = end === chain.length - 1 ? chain[chain.length - 1] : chain[0];
          const k = key(tip);
          const candidates = byKey.get(k) || [];
          for (const cand of candidates) {
            if (used[cand.seg]) continue;
            used[cand.seg] = true;
            const [p0, p1] = segments[cand.seg];
            const other = (Math.abs(p0[0] - tip[0]) < eps && Math.abs(p0[1] - tip[1]) < eps) ? p1 : p0;
            if (end === chain.length - 1) chain.push(other);
            else chain.unshift(other);
            grew = true;
            break;
          }
        }
      }
      chains.push(chain);
    }
    return chains;
  }
  addContourBands();

  // Deterministic decoration scatter: white sphere TREES (visible trunk +
  // sphere crown, upright, grounded by a contact shadow), tiny white
  // houses with pitched roofs and dark accents, and small dark rocks/posts.
  // Iteration 4 mix (captured frames read as cloud blobs): ~60% tree
  // clusters, ~15% houses, ~25% rocks/posts, ~0% empty. Trees get darker
  // trunks and a shaded under-lobe so the crown reads crisply against the
  // snow instead of melting into it. Placed by hashing a grid cell so the
  // field is dense, varied, and stable without storing a walk.
  const treeGeometry = new THREE.SphereGeometry(1, 14, 10);
  const treeMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  const treeShadeMaterial = new THREE.MeshStandardMaterial({ color: 0xeef3f9, roughness: 0.9, metalness: 0 });
  // Iteration 8: the sample's trees are PLAIN WHITE SPHERES sitting on the
  // snow — soft 3D shading, contact shadow, NO visible trunks, no
  // lollipop sticks. Trunk geometry is gone entirely (deleted, not hidden).
  const darkAccentMaterial = new THREE.MeshStandardMaterial({ color: 0x3c4653, roughness: 0.7, metalness: 0 });
  // Iteration 6: houses are unmistakable landmarks — larger white box, DARK
  // pitched roof (near-slate so it reads from above), dark door.
  const houseBodyGeometry = new THREE.BoxGeometry(2.6, 1.7, 2.2);
  const houseBodyMaterial = new THREE.MeshStandardMaterial({ color: 0xf7f3ea, roughness: 0.9, metalness: 0 });
  const roofGeometry = new THREE.ConeGeometry(1.75, 1.15, 4);
  const roofMaterial = new THREE.MeshStandardMaterial({ color: 0x39424f, roughness: 0.85, metalness: 0 });
  const propGeometry = new THREE.BoxGeometry(0.35, 0.3, 0.35);
  const rockGeometry = new THREE.DodecahedronGeometry(0.55, 0);
  const rockMaterial = new THREE.MeshStandardMaterial({ color: 0x46515f, roughness: 0.8, metalness: 0 });
  const postAccentGeometry = new THREE.CylinderGeometry(0.09, 0.12, 1.4, 6);
  // Soft contact shadow: a flat dark-tinted disc lying on the snow under
  // every tree cluster and house, so props sit ON the terrain instead of
  // floating above it (the sample's soft grounding shadows).
  const contactShadowGeometry = new THREE.CircleGeometry(1, 18);
  const contactShadowMaterial = new THREE.MeshBasicMaterial({
    color: 0x9aa0ad,
    transparent: true,
    opacity: 0.30,
    depthWrite: false
  });
  // Shadows and props are grounded on the SAME heightfield the bank field
  // renders, so every prop sits on the terrain surface instead of floating
  // above it or sinking into relief.
  function addContactShadow(x, z, radius) {
    const shadow = new THREE.Mesh(contactShadowGeometry, contactShadowMaterial);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, terrainHeightAt(x, z, Math.max(0, -z)) + 0.02, z);
    shadow.scale.setScalar(radius);
    group.add(shadow);
  }

  const cellSize = 9;
  const cellsZ = Math.ceil(bankLength / cellSize);
  for (const side of [-1, 1]) {
    for (let row = 0; row < cellsZ; row += 1) {
      for (let column = 0; column < 6; column += 1) {
        const cellSeed = (plan.seed ^ ((row * 73856093) >>> 0) ^ ((column * 19349663) >>> 0) ^ (side > 0 ? 0 : 0x51ab)) >>> 0;
        const roll = hash01(cellSeed);
        const xJitter = (hash01(cellSeed + 1) - 0.5) * cellSize * 0.6;
        const zJitter = (hash01(cellSeed + 2) - 0.5) * cellSize * 0.6;
        const z = bankCenterZ + bankLength / 2 - (row + 0.5) * cellSize + zJitter;
        // Density falls off gently away from the channel but stays dense.
        // Positions are ABSOLUTE and validated against the ONE authoritative
        // centreline with isOnDryLand below, so no prop can ever land in
        // water — the old layout could cross the banks at bends because the
        // visual meander diverged from the plan line.
        // Iteration 6: 10 m column spacing — dense like the sample, but
        // each tree keeps its own crown and trunk visible.
        const x = side * (fieldInner + 9 + column * 10 + xJitter);

        if (roll < 0.68) {
          // White sphere tree clusters (~68%): iteration 8 — the sample's
          // trees are PLAIN WHITE SPHERES resting on the snow (soft shading
          // + contact shadow), no trunks, no lollipops. Radius varies wide
          // (0.8-2.5) and spheres sit so their bottoms just overlap the
          // snow. Some clusters hug the waterline column (column 0 band).
          const blobs = 1 + Math.floor(hash01(cellSeed + 3) * 2);
          for (let blob = 0; blob < blobs; blob += 1) {
            // Wide size variety: small spheres up to big ones.
            const radius = 0.8 + hash01(cellSeed + 10 + blob * 7) * 1.7;
            // Generous spread: each sphere sits clear of its neighbour so
            // the gaps read against the snow.
            const blobX = x + (hash01(cellSeed + 30 + blob * 3) - 0.5) * 7.0;
            const blobZ = z + (hash01(cellSeed + 40 + blob * 5) - 0.5) * 7.0;
            if (!isOnDryLand(blobX, blobZ)) continue;
            addContactShadow(blobX, blobZ + 0.2, radius * 1.05);
            const sphere = new THREE.Mesh(treeGeometry, treeMaterial);
            // Bottom touches/just overlaps the terrain surface.
            sphere.position.set(blobX, terrainHeightAt(blobX, blobZ, Math.max(0, -blobZ)) + radius * 0.88, blobZ);
            sphere.scale.setScalar(radius);
            sphere.castShadow = true;
            group.add(sphere);
          }
        } else if (roll < 0.80) {
          // Houses (~15%): unmistakable white box + dark pitched roof +
          // dark door, larger than before so they read as landmarks.
          if (!isOnDryLand(x, z)) {
            // cell centre inside the foam-clearance margin: skip the house
          } else {
          const house = new THREE.Group();
          const body = new THREE.Mesh(houseBodyGeometry, houseBodyMaterial);
          body.position.y = 0.85;
          const roof = new THREE.Mesh(roofGeometry, roofMaterial);
          roof.position.y = 2.25;
          roof.rotation.y = Math.PI / 4;
          const door = new THREE.Mesh(propGeometry, darkAccentMaterial);
          door.scale.set(1.4, 2.6, 0.5);
          door.position.set(0, 0.75, 1.12);
          house.add(body, roof, door);
          house.position.set(x, terrainHeightAt(x, z, Math.max(0, -z)), z);
          house.rotation.y = hash01(cellSeed + 7) * Math.PI;
          addContactShadow(x, z, 2.4);
          body.castShadow = true;
          roof.castShadow = true;
          group.add(house);
          }
        } else {
          // Small dark accents (~20%): faceted rocks or slim marker posts.
          if (hash01(cellSeed + 8) < 0.6) {
            if (!isOnDryLand(x, z)) {
              // accent would sit in the foam-clearance margin: skip it
            } else {
            const rock = new THREE.Mesh(rockGeometry, rockMaterial);
            rock.position.set(x, terrainHeightAt(x, z, Math.max(0, -z)) + 0.12, z);
            rock.scale.setScalar(1.1 + hash01(cellSeed + 9) * 1.3);
            rock.rotation.y = hash01(cellSeed + 9) * Math.PI;
            addContactShadow(x, z, 0.9);
            rock.castShadow = true;
            group.add(rock);
            }
          } else if (isOnDryLand(x, z)) {
            const post = new THREE.Mesh(postAccentGeometry, darkAccentMaterial);
            post.position.set(x, terrainHeightAt(x, z, Math.max(0, -z)) + 0.7, z);
            post.rotation.z = (hash01(cellSeed + 9) - 0.5) * 0.25;
            addContactShadow(x, z, 0.55);
            group.add(post);
          }
        }

        // Iteration 7: a DENSER BAND of smaller props within ~15 m of the
        // waterline on both banks — the sample's banks are richer with
        // small spheres/rocks hugging the channel. Deterministic per cell,
        // never landing in water (inner edge stays 2.5 m past the painted
        // waterline overlap).
        if (column === 0) {
          const bandSeed = (cellSeed ^ 0x9e3779b9) >>> 0;
          const bandCount = 2 + Math.floor(hash01(bandSeed) * 3);
          for (let k = 0; k < bandCount; k += 1) {
            const bx = side * (fieldInner + 2.5 + hash01(bandSeed + 1 + k * 5) * 12);
            const bz = z + (hash01(bandSeed + 2 + k * 5) - 0.5) * cellSize * 0.8;
            if (!isOnDryLand(bx, bz)) continue;
            const groundY = terrainHeightAt(bx, bz, Math.max(0, -bz));
            const pick = hash01(bandSeed + 3 + k * 5);
            if (pick < 0.55) {
              // Small plain white sphere — a young tree, bottom on the snow
              // (iteration 8: spheres/rocks only, no stick-trees in the band).
              const r2 = 0.45 + hash01(bandSeed + 4 + k * 5) * 0.5;
              const sphere = new THREE.Mesh(treeGeometry, treeMaterial);
              sphere.position.set(bx, groundY + r2 * 0.88, bz);
              sphere.scale.setScalar(r2);
              sphere.castShadow = true;
              group.add(sphere);
              addContactShadow(bx, bz, r2 * 1.1);
            } else if (pick < 0.85) {
              // Small dark rock.
              const rock = new THREE.Mesh(rockGeometry, rockMaterial);
              rock.position.set(bx, groundY + 0.06, bz);
              rock.scale.setScalar(0.5 + hash01(bandSeed + 4 + k * 5) * 0.7);
              rock.rotation.y = hash01(bandSeed + 4 + k * 5) * Math.PI;
              addContactShadow(bx, bz, 0.5);
              rock.castShadow = true;
              group.add(rock);
            } else {
              // Tiny white sphere pebble.
              const pebble = new THREE.Mesh(treeGeometry, treeShadeMaterial);
              pebble.position.set(bx, groundY + 0.04, bz);
              pebble.scale.set(0.35, 0.28, 0.35);
              group.add(pebble);
            }
          }
        }
      }
    }
  }

  // --- Obstacles: red/green gate buoys -------------------------------------
  // Round 4: every obstacle-group item renders as a buoy painted by GATE
  // SIDE — port (left of the guaranteed gap) red, starboard (right) green —
  // so each gate reads as a red/green pair, the first gate included. Flanks
  // are never boulders any more (the plan's river-rock items still are, see
  // below). Collision comes from the plan items and is completely untouched:
  // every mesh sits at the item's own (x, distance) with the same
  // width/height envelope the collision rectangle uses.
  //
  // Issue #8 (fairness): free-standing plan.rocks (the collidable river
  // rocks) render as dark faceted boulders with a whitewater foam collar.
  // Their collision footprint is documented on makeRiverRock and checked
  // per-rock by verifyCourseFairness.
  const buoyBodyGeometry = new THREE.SphereGeometry(1.05, 16, 12);
  const buoyCapGeometry = new THREE.CylinderGeometry(0.42, 0.54, 0.4, 10);
  // Iteration 8: the sample's buoys carry a lighter RING highlight on top.
  // Same silhouette for red and green; only the fill colour differs. Pure
  // visual — placement and collision come from the plan items, untouched.
  const buoyRingGeometry = new THREE.TorusGeometry(0.62, 0.13, 8, 20);
  const buoyRedMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.rock, roughness: 0.5, metalness: 0, emissive: 0x5a0f0c, emissiveIntensity: 0.55 });
  const buoyGreenMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.log, roughness: 0.5, metalness: 0, emissive: 0x0c4a1e, emissiveIntensity: 0.55 });
  const buoyRedRingMaterial = new THREE.MeshStandardMaterial({ color: 0xffb3ab, roughness: 0.6, metalness: 0, emissive: 0x7a2a24, emissiveIntensity: 0.5 });
  const buoyGreenRingMaterial = new THREE.MeshStandardMaterial({ color: 0xa9f0bc, roughness: 0.6, metalness: 0, emissive: 0x1e6a34, emissiveIntensity: 0.5 });
  const whitePropMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.cap, roughness: 0.8, metalness: 0 });
  const whiteRockGeometry = new THREE.DodecahedronGeometry(0.5, 0);
  // River-rock visuals (issue #8): a dark faceted boulder plus a flat foam
  // collar disc hugging its waterline, like the sample's whitewater rings.
  const riverRockGeometry = new THREE.DodecahedronGeometry(1, 0);
  const riverRockMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.riverRock, roughness: 0.85, metalness: 0, flatShading: true });
  const riverRockTopMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.riverRockTop, roughness: 0.8, metalness: 0, flatShading: true });
  const foamCollarGeometry = new THREE.CircleGeometry(1, 20);
  const foamCollarMaterial = new THREE.MeshBasicMaterial({ color: OBSTACLE_COLORS.foamCollar, transparent: true, opacity: 0.55, depthWrite: false });
  const gateMaterial = new THREE.MeshStandardMaterial({
    color: GATE_COLOR,
    roughness: 0.4,
    metalness: 0.1,
    emissive: 0x553d00
  });
  const postGeometry = new THREE.BoxGeometry(0.4, 3, 0.4);
  const beamGeometry = new THREE.BoxGeometry(1, 0.35, 0.35);

  const obstacleMeshes = [];
  const gateMeshes = [];

  // River runs along -Z: downstream distance maps to negative Z.
  function distanceToZ(distance) {
    return -distance;
  }

  /**
   * Issue #8 boulder treatment for one collidable rock item. The boulder is
   * scaled to the item's collision rectangle (width/2 lateral, ~0.9 m deep)
   * so the visible rock and the collision footprint match, and a foam collar
   * disc (radius = width/2 + 0.5) marks its waterline so it reads clearly
   * from the top-down camera. `item` is a plan obstacle item or a plan rock;
   * nothing here feeds the plan or collision.
   */
  function addRiverRockMesh(item) {
    const radius = item.width / 2;
    const z = distanceToZ(item.distance);
    const foam = new THREE.Mesh(foamCollarGeometry, foamCollarMaterial);
    foam.rotation.x = -Math.PI / 2;
    foam.position.set(item.x, 0.36, z);
    foam.scale.setScalar(radius + 0.5);
    group.add(foam);
    const boulder = new THREE.Mesh(riverRockGeometry, riverRockMaterial);
    boulder.position.set(item.x, 0.32, z);
    boulder.scale.set(radius, 0.85, Math.min(radius, 0.9));
    boulder.rotation.y = item.rotation;
    boulder.castShadow = true;
    boulder.userData.obstacle = item;
    group.add(boulder);
    // A lighter crown facet so the boulder reads three-dimensional from
    // above instead of one flat dark blob.
    const crown = new THREE.Mesh(riverRockGeometry, riverRockTopMaterial);
    crown.position.set(item.x, 0.32 + 0.62, z);
    crown.scale.set(radius * 0.55, 0.5, Math.min(radius * 0.55, 0.55));
    crown.rotation.y = item.rotation + 0.6;
    crown.castShadow = true;
    group.add(crown);
    obstacleMeshes.push(boulder);
  }

  for (const obstacleGroup of plan.obstacles) {
    for (const item of obstacleGroup.items) {
      // Round 4 gate paint: buoys are coloured by GATE SIDE, not by item
      // kind. PORT (left of the gap, looking downstream) is RED, STARBOARD
      // (right of the gap) is GREEN, and BOTH flanks always render as buoys
      // (never boulders) so every gate reads as a red-left / green-right
      // pair — the first gate included. Plan items, collision footprints,
      // scoring, and audio are untouched; only the mesh material changes.
      const portSide = item.x < obstacleGroup.gapCentre;
      const buoy = new THREE.Group();
      const body = new THREE.Mesh(buoyBodyGeometry, portSide ? buoyRedMaterial : buoyGreenMaterial);
      const cap = new THREE.Mesh(buoyCapGeometry, whitePropMaterial);
      cap.position.y = 0.78;
      // Lighter ring highlight around the cap, like the sample buoys.
      const ring = new THREE.Mesh(buoyRingGeometry, portSide ? buoyRedRingMaterial : buoyGreenRingMaterial);
      ring.position.y = 0.72;
      ring.rotation.x = Math.PI / 2;
      buoy.add(body, cap, ring);
      buoy.position.set(item.x, 0.5, distanceToZ(item.distance));
      buoy.rotation.y = item.rotation;
      // Round bodies with a small deterministic size variation, clearly
      // visible from the top-down camera. The sample buoys read as fat
      // red/green dots with white caps, so the bodies are generous.
      const size = 1.5 + ((item.distance * 13 + 7) % 5) * 0.1;
      buoy.scale.setScalar(size);
      buoy.userData.obstacle = item;
      body.castShadow = true;
      obstacleMeshes.push(buoy);
      group.add(buoy);

      // A small white rock beside some buoys, like the sample's rock filler.
      // It always stays inside the item's own span, never near the gap.
      const fillerSeed = (plan.seed ^ Math.round(item.distance * 977) ^ 202) >>> 0;
      if (hash01(fillerSeed) < 0.45) {
        const filler = new THREE.Mesh(whiteRockGeometry, whitePropMaterial);
        const maxOffset = Math.max(0, item.width / 2 - 0.7);
        filler.position.set(
          item.x + (hash01(fillerSeed + 1) - 0.5) * 2 * maxOffset,
          0.32,
          distanceToZ(item.distance) + (hash01(fillerSeed + 2) - 0.5) * 2
        );
        filler.rotation.y = item.rotation;
        filler.scale.setScalar(0.6 + hash01(fillerSeed + 3) * 0.7);
        group.add(filler);
      }
    }
  }

  // Issue #8: free-standing collidable river rocks from the plan's own
  // `rocks` array (the reference keeps these separate from the gate buoys).
  for (const rock of plan.rocks || []) {
    addRiverRockMesh(rock);
  }

  // --- Gates: gold checkpoint frame + red/green buoy PAIRS (issue #2) ------
  // The reference flanks every gate with a red buoy on the left post and a
  // green buoy on the right (`for(let p of [-1,1]) ... p < 0 ? ct.red :
  // ct.green`). VISUAL pairing only: the collision slots, gate plan data,
  // and scoring are unchanged. The buoys sit exactly on the gate posts, so
  // they read as the gate's paint rather than new obstacles.
  //
  // Issue #9 render order: the gate group draws ABOVE the bank field and the
  // water ribbon (renderOrder 3, after the foam's 1 and the ribbon's 0), so
  // the checkpoint frame is never occluded by a bank edge. Gate placement
  // itself uses the ONE authoritative centreline (plan.centrelineAt, the
  // same line the banks and ribbon follow), so posts can never land on land.
  const gateGroup = new THREE.Group();
  gateGroup.name = 'course-gates';
  gateGroup.renderOrder = 3;
  group.add(gateGroup);
  for (const gate of plan.gates) {
    const postOffset = gate.width / 2;
    const leftPost = new THREE.Mesh(postGeometry, gateMaterial);
    leftPost.position.set(gate.centreX - postOffset, gate.height / 2, distanceToZ(gate.distance));
    const rightPost = new THREE.Mesh(postGeometry, gateMaterial);
    rightPost.position.set(gate.centreX + postOffset, gate.height / 2, distanceToZ(gate.distance));
    const beam = new THREE.Mesh(beamGeometry, gateMaterial);
    beam.position.set(gate.centreX, gate.height, distanceToZ(gate.distance));
    beam.scale.x = gate.width + 0.4;
    for (const mesh of [leftPost, rightPost, beam]) {
      mesh.renderOrder = 3;
      mesh.userData.gate = gate;
      gateMeshes.push(mesh);
      gateGroup.add(mesh);
    }
    // Red/green buoy pair flanking the gate — visual pairing only (issue #2).
    for (const p of [-1, 1]) {
      const buoy = new THREE.Group();
      const body = new THREE.Mesh(buoyBodyGeometry, p < 0 ? buoyRedMaterial : buoyGreenMaterial);
      const cap = new THREE.Mesh(buoyCapGeometry, whitePropMaterial);
      cap.position.y = 0.78;
      const ring = new THREE.Mesh(
        buoyRingGeometry,
        p < 0 ? buoyRedRingMaterial : buoyGreenRingMaterial
      );
      ring.position.y = 0.72;
      ring.rotation.x = Math.PI / 2;
      buoy.add(body, cap, ring);
      buoy.position.set(gate.centreX + p * postOffset, 0.5, distanceToZ(gate.distance));
      buoy.scale.setScalar(1.15);
      buoy.renderOrder = 3;
      body.castShadow = true;
      body.userData.gate = gate;
      gateMeshes.push(body);
      gateGroup.add(buoy);
    }
  }

  return {
    group,
    plan,
    /** Deterministic course plan: cross-sections, obstacles, gates, ramp. */
    getPlan() {
      return plan;
    },
    /** THE authoritative centreline: lateral centre (meters) at a course
     *  distance. Identical to plan.centrelineAt — buoys, gates, banks, and
     *  the water ribbon all read this one line. */
    getCentrelineAt() {
      return centrelineAt;
    },
    /** Guaranteed passable gap (absolute centre X, width) at a distance. */
    getGapAt(distanceMeters) {
      return guaranteedGapAt(plan, distanceMeters);
    },
    /** Gates/checkpoints sorted by distance, ready for app consumption. */
    getGates() {
      return plan.gates.slice();
    },
    /** Fair-start zone: [0, end) meters is straight, empty, bot-safe. */
    getFairStartZone() {
      return { startMeters: 0, endMeters: plan.fairStartEndMeters };
    },
    /** Fairness report for the current plan (bot playtest / CI use). */
    getFairnessReport() {
      return verifyCourseFairness(plan);
    },
    update(_elapsedSeconds) {
      // Stage 1 course is static geometry; animation lives in ship/water.
    },
    dispose() {
      for (const geometry of bankFieldGeometries) geometry.dispose();
      snowMaterial.dispose();
      contourMaterial.dispose();
      for (const geometry of contourBandGeometries) geometry.dispose();
      treeGeometry.dispose();
      treeMaterial.dispose();
      treeShadeMaterial.dispose();
      darkAccentMaterial.dispose();
      houseBodyGeometry.dispose();
      houseBodyMaterial.dispose();
      roofGeometry.dispose();
      roofMaterial.dispose();
      propGeometry.dispose();
      rockGeometry.dispose();
      rockMaterial.dispose();
      postAccentGeometry.dispose();
      contactShadowGeometry.dispose();
      contactShadowMaterial.dispose();
      buoyBodyGeometry.dispose();
      buoyCapGeometry.dispose();
      buoyRingGeometry.dispose();
      buoyRedRingMaterial.dispose();
      buoyGreenRingMaterial.dispose();
      buoyRedMaterial.dispose();
      buoyGreenMaterial.dispose();
      whitePropMaterial.dispose();
      whiteRockGeometry.dispose();
      riverRockGeometry.dispose();
      riverRockMaterial.dispose();
      riverRockTopMaterial.dispose();
      foamCollarGeometry.dispose();
      foamCollarMaterial.dispose();
      gateMaterial.dispose();
      postGeometry.dispose();
      beamGeometry.dispose();
    }
  };
}

// ---------------------------------------------------------------------------
// Headless self-tests (pure; no THREE, no DOM, no Node)
//
// Run them from the repository root with JavaScriptCore:
//
//   osascript -l JavaScript <<'EOF'
//   ObjC.import('Foundation');
//   const src = $.NSString.stringWithContentsOfFileEncodingError('src/course.js', $.NSUTF8StringEncoding, null).js;
//   const stripped = src
//     .replace(/^export\s+default\s+createCourse;?\s*$/m, '')
//     .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
//   const mod = new Function(`${stripped}\nreturn { HANDOFF_RULE, BEND_SHAPE, DIFFICULTY_RAMP, DEFAULT_SEED, createRandom, difficultyAtDistance, obstacleDensityAtDistance, gapWidthAtDistance, bendAmplitudeAtDistance, bendWavelengthAtDistance, bendSlopeAtDistance, usableTravelMeters, steerableGapJumpMeters, generateCoursePlan, guaranteedGapAt, measureDensity, verifyCourseFairness, createCourse, runCourseSelfTests };`)();
//   const results = mod.runCourseSelfTests();
//   for (const r of results) {
//     console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.error}`}`);
//   }
//   const failed = results.filter((r) => !r.ok).length;
//   console.log(`${results.length - failed}/${results.length} course self-tests passed`);
//   if (failed) {
//     throw new Error(`${failed} course self-test(s) failed`);
//   }
//   EOF
//
// The same functions also run in the browser console and in any future JSC
// logic harness; they never touch THREE, the DOM, or the network.
// ---------------------------------------------------------------------------

function createStubThree() {
  const disposed = { geometries: 0, materials: 0 };
  class Vec3 {
    constructor() {
      this.x = 0;
      this.y = 0;
      this.z = 0;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    setScalar(value) {
      this.x = value;
      this.y = value;
      this.z = value;
      return this;
    }
  }
  class Euler {
    constructor() {
      this.x = 0;
      this.y = 0;
      this.z = 0;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
  }
  class Object3D {
    constructor() {
      this.position = new Vec3();
      this.rotation = new Euler();
      this.scale = new Vec3();
      this.userData = {};
      this.children = [];
    }
    add(...objects) {
      for (const object of objects) {
        this.children.push(object);
      }
      return this;
    }
  }
  class StubGeometry {
    dispose() {
      disposed.geometries += 1;
    }
  }
  class StubMaterial {
    constructor(parameters) {
      Object.assign(this, parameters || {});
    }
    clone() {
      return new StubMaterial(this);
    }
    dispose() {
      disposed.materials += 1;
    }
  }
  const THREE = {
    Group: class Group extends Object3D {},
    Mesh: class Mesh extends Object3D {
      constructor(geometry, material) {
        super();
        this.geometry = geometry;
        this.material = material;
      }
    },
    BoxGeometry: StubGeometry,
    PlaneGeometry: StubGeometry,
    SphereGeometry: StubGeometry,
    ConeGeometry: StubGeometry,
    DodecahedronGeometry: StubGeometry,
    CircleGeometry: StubGeometry,
    TorusGeometry: StubGeometry,
    CylinderGeometry: StubGeometry,
    MeshStandardMaterial: StubMaterial,
    MeshBasicMaterial: StubMaterial,
    BufferGeometry: class BufferGeometry extends StubGeometry {
      setIndex() {}
      setAttribute() {}
      computeVertexNormals() {}
      computeBoundingSphere() {}
    },
    BufferAttribute: class BufferAttribute {
      constructor(array) {
        this.array = array;
      }
    },
    Color: class Color {
      constructor(value) {
        const v = Number.isFinite(value) ? value : 0xffffff;
        this.r = ((v >> 16) & 255) / 255;
        this.g = ((v >> 8) & 255) / 255;
        this.b = (v & 255) / 255;
      }
      lerp(other, t) {
        this.r += (other.r - this.r) * t;
        this.g += (other.g - this.g) * t;
        this.b += (other.b - this.b) * t;
        return this;
      }
    }
  };
  return { THREE, disposed };
}

function planToComparable(plan) {
  return JSON.stringify({
    seed: plan.seed,
    lengthMeters: plan.lengthMeters,
    fairStartEndMeters: plan.fairStartEndMeters,
    crossSections: plan.crossSections,
    obstacles: plan.obstacles,
    rocks: plan.rocks,
    gates: plan.gates
  });
}

export function runCourseSelfTests() {
  const results = [];

  function test(name, fn) {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (error) {
      results.push({ name, ok: false, error: error.message || String(error) });
    }
  }

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || 'Assertion failed');
    }
  }

  const defaultPlan = generateCoursePlan();

  test('deterministic: same seed produces identical plans', () => {
    const a = generateCoursePlan({ seed: 42 });
    const b = generateCoursePlan({ seed: 42 });
    assert(planToComparable(a) === planToComparable(b), 'plans differ for the same seed');
  });

  test('different seeds produce different courses', () => {
    const a = generateCoursePlan({ seed: 1 });
    const b = generateCoursePlan({ seed: 2 });
    assert(planToComparable(a) !== planToComparable(b), 'different seeds produced identical plans');
  });

  test('fairness contract holds across 25 seeds', () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed });
      const report = verifyCourseFairness(plan);
      assert(report.ok, `seed ${seed}: ${JSON.stringify(report.violations.slice(0, 3))}`);
    }
  });

  test('density ramp: 0 groups/100 m at start, harder 4.0/100 m at 2 km (round 4)', () => {
    assert(obstacleDensityAtDistance(0, DIFFICULTY_RAMP) === 0, 'density at 0 m must be 0');
    assert(Math.abs(obstacleDensityAtDistance(1000, DIFFICULTY_RAMP) * 100 - 2.0) < 1e-9, 'density at 1 km must be 2.0/100 m');
    assert(Math.abs(obstacleDensityAtDistance(2000, DIFFICULTY_RAMP) * 100 - 4.0) < 1e-9, 'density at 2 km must be 4/100 m');
    const start = measureDensity(defaultPlan, 0, 250);
    const far = measureDensity(defaultPlan, 2000, 2500);
    assert(start === 0, `fair start must be empty, measured ${start}/100 m`);
    assert(far >= 2.6, `2 km region must be dense, measured ${far}/100 m (expected ~4.0)`);
    assert(far >= 8 * Math.max(start, 0.0001), 'density at 2 km must be meaningfully higher than at 0 m');
  });

  test('round 4 difficulty numbers: gap 3.4 m at 2 km, 3.2 m floor, bends up', () => {
    assert(DIFFICULTY_RAMP.end.obstaclesPer100m === 4.0, '2 km density must be 4.0/100 m');
    assert(DIFFICULTY_RAMP.end.gapWidthMeters === 3.4, '2 km gap width must be 3.4 m');
    assert(DIFFICULTY_RAMP.minGapWidthMeters === 3.2, 'min gap must be 3.2 m');
    assert(Math.abs(gapWidthAtDistance(0, DIFFICULTY_RAMP) - 9.0) < 1e-9, 'gap at 0 m must be 9 m');
    assert(Math.abs(gapWidthAtDistance(2000, DIFFICULTY_RAMP) - 3.4) < 1e-9, 'gap at 2 km must be 3.4 m');
    assert(Math.abs(gapWidthAtDistance(5000, DIFFICULTY_RAMP) - 3.4) < 1e-9, 'gap beyond 2 km must hold at 3.4 m');
    // Bends are harder than the pre-round-4 2.0 m -> 6.0 m sway.
    assert(bendAmplitudeAtDistance(0, DIFFICULTY_RAMP) > 2.0, 'start bend amplitude must be up');
    assert(bendAmplitudeAtDistance(2000, DIFFICULTY_RAMP) > 6.0, '2 km bend amplitude must be up');
    const farBends = reportMaxOffset(defaultPlan);
    assert(farBends > 3.0, `centreline must bend measurably harder, measured ${farBends}`);
  });

  test('steerable hand-off: gap centre shifts at most k x usable travel', () => {
    // usable travel = spacing - 2 x hull half-length = 10 - 5.8 = 4.2 m.
    assert(Math.abs(usableTravelMeters(10) - 4.2) < 1e-9, `usable travel must be 4.2 m, got ${usableTravelMeters(10)}`);
    const bound = steerableGapJumpMeters(10, DIFFICULTY_RAMP);
    assert(Math.abs(bound - 0.65 * 4.2) < 1e-9, `hand-off bound must be k x usable travel, got ${bound}`);
    assert(Math.abs(DIFFICULTY_RAMP.maxGapJumpMeters - bound) < 1e-9, 'ramp bound must be k x usable travel');
    assert(Math.abs(defaultPlan.ramp.maxGapJumpMeters - bound) < 1e-9, 'plan ramp bound must be k x usable travel');
    // The bound has to stay inside the steering response's reach (lateral
    // reach per metre of travel = 0.9 > k = 0.65).
    assert(HANDOFF_RULE.steerableHandoffFactor < HANDOFF_RULE.lateralReachPerMeter, 'hand-off factor must fit inside the steering reach');
    // Wider-spaced groups have proportionally more usable travel.
    assert(steerableGapJumpMeters(20, DIFFICULTY_RAMP) > bound, 'wider spacing must allow a larger hand-off');
    // Every consecutive pair on every seed obeys its own spacing-derived
    // bound, measured on the ABSOLUTE gap centre (what the hull must travel).
    let adjacentMax = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed });
      const groups = plan.obstacles;
      for (let i = 1; i < groups.length; i += 1) {
        const spacing = groups[i].distance - groups[i - 1].distance;
        const allowed = steerableGapJumpMeters(spacing, plan.ramp);
        const shift = Math.abs(groups[i].gapCentre - groups[i - 1].gapCentre);
        assert(shift <= allowed + 1e-9, `seed ${seed}: gap hand-off ${shift} m at ${groups[i].distance} m exceeds ${allowed} m`);
        if (spacing === plan.crossSectionSpacingMeters) {
          adjacentMax = Math.max(adjacentMax, shift);
        }
      }
    }
    // The walk uses the room the old 1.5 m bound refused.
    assert(adjacentMax > 1.5, `adjacent gates should now shift more than the old 1.5 m bound, observed ${adjacentMax}`);
    // A custom spacing re-derives the bound from that spacing.
    const tight = generateCoursePlan({ seed: 3, crossSectionSpacingMeters: 8 });
    assert(Math.abs(tight.ramp.maxGapJumpMeters - 0.65 * (8 - 5.8)) < 1e-9, 'bound must follow the actual spacing');
    const tightReport = verifyCourseFairness(tight);
    assert(tightReport.ok, `tight-spacing plan must stay fair: ${JSON.stringify(tightReport.violations.slice(0, 3))}`);
  });

  test('every gate carries both flanks (red port / green starboard pair)', () => {
    for (const seed of [1, 7, 13, 25]) {
      const plan = generateCoursePlan({ seed });
      for (const group of plan.obstacles) {
        const gapLeftRel = group.gapCentreRel - group.gapWidth / 2;
        const gapRightRel = group.gapCentreRel + group.gapWidth / 2;
        let port = 0;
        let starboard = 0;
        for (const item of group.items) {
          const itemRel = item.x - group.centreX;
          if (itemRel + item.width / 2 <= gapLeftRel + 1e-9) port += 1;
          if (itemRel - item.width / 2 >= gapRightRel - 1e-9) starboard += 1;
        }
        assert(port === 1 && starboard === 1, `seed ${seed}: gate at ${group.distance} m has ${port} port / ${starboard} starboard flanks`);
      }
    }
  });

  test('gate buoys are painted by side: port red, starboard green, never boulders', () => {
    const { THREE } = createStubThree();
    const course = createCourse(THREE, { seed: DEFAULT_SEED });
    const plan = course.getPlan();
    const buoyRed = OBSTACLE_COLORS.rock;
    const buoyGreen = OBSTACLE_COLORS.log;
    const boulder = OBSTACLE_COLORS.riverRock;
    // Every mesh/buoy group the adapter tags with `userData.obstacle`: a gate
    // buoy group (children, no material) or a river-rock boulder (mesh).
    const tagged = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (child.userData && child.userData.obstacle) tagged.push(child);
        if (child.children && child.children.length) walk(child);
      }
    };
    walk(course.group);
    const groupItems = new Set();
    for (const group of plan.obstacles) for (const item of group.items) groupItems.add(item);
    const buoysByDistance = new Map();
    let rockBoulders = 0;
    for (const node of tagged) {
      const obstacle = node.userData.obstacle;
      if (obstacle.kind === 'river-rock') {
        assert(node.material && node.material.color === boulder, `river rock at ${obstacle.distance} m must stay a boulder`);
        rockBoulders += 1;
        continue;
      }
      if (!groupItems.has(obstacle)) continue;
      // A gate flank is ALWAYS a buoy group (body + cap + ring), never a boulder.
      assert(node.children.length >= 3, `gate at ${obstacle.distance} m rendered a boulder instead of a buoy`);
      const body = node.children[0];
      const color = body.material ? body.material.color : undefined;
      assert(color === buoyRed || color === buoyGreen, `gate buoy at ${obstacle.distance} m has an unexpected paint ${color}`);
      if (!buoysByDistance.has(obstacle.distance)) buoysByDistance.set(obstacle.distance, []);
      buoysByDistance.get(obstacle.distance).push({ color, item: obstacle });
    }
    assert(buoysByDistance.size === plan.obstacles.length, 'every gate must carry buoys');
    for (const group of plan.obstacles) {
      const buoys = buoysByDistance.get(group.distance);
      assert(buoys && buoys.length === 2, `gate at ${group.distance} m must carry exactly two buoys, got ${buoys ? buoys.length : 0}`);
      const port = buoys.find((entry) => entry.item.x < group.gapCentre);
      const starboard = buoys.find((entry) => entry.item.x > group.gapCentre);
      assert(port && port.color === buoyRed, `gate at ${group.distance} m: port (left) buoy must be red`);
      assert(starboard && starboard.color === buoyGreen, `gate at ${group.distance} m: starboard (right) buoy must be green`);
    }
    // The first gate reads red-left / green-right.
    const first = plan.obstacles[0];
    const firstBuoys = buoysByDistance.get(first.distance);
    const left = firstBuoys.find((entry) => entry.item.x < first.gapCentre);
    const right = firstBuoys.find((entry) => entry.item.x > first.gapCentre);
    assert(left.color === buoyRed && right.color === buoyGreen, 'first gate must read red-left / green-right');
    // Free-standing river rocks are still boulders, one boulder each.
    assert((plan.rocks || []).length > 0, 'expected river rocks to remain');
    assert(rockBoulders === plan.rocks.length, `expected ${plan.rocks.length} boulders, got ${rockBoulders}`);
    course.dispose();
  });

  test('fair-start zone is bot-safe: empty, straight, full-width passage', () => {
    for (const group of defaultPlan.obstacles) {
      assert(group.distance >= defaultPlan.fairStartEndMeters, 'obstacle inside fair start');
    }
    for (const section of defaultPlan.crossSections) {
      if (section.distance <= defaultPlan.fairStartEndMeters) {
        assert(Math.abs(section.centreX) < 1e-9, 'fair start must be straight');
      }
    }
    for (const distance of [0, 125, 249]) {
      const gap = guaranteedGapAt(defaultPlan, distance);
      assert(gap.width === defaultPlan.channelHalfWidthMeters * 2, `passage at ${distance} m must be full channel width`);
    }
  });

  test('every cross-section has a guaranteed passable gap', () => {
    const minGap = defaultPlan.ramp.minGapWidthMeters;
    for (const section of defaultPlan.crossSections) {
      const gap = guaranteedGapAt(defaultPlan, section.distance);
      assert(gap.width >= minGap - 1e-9, `cross-section at ${section.distance} m has gap ${gap.width} m`);
    }
  });

  test('gap invariants: width floor and steerable hand-off across all groups', () => {
    const report = verifyCourseFairness(defaultPlan);
    assert(report.measurements.minGapWidth >= defaultPlan.ramp.minGapWidthMeters - 1e-9, 'gap narrower than floor');
    assert(report.measurements.maxHandoffRatio <= 1 + 1e-9, `hand-off ratio ${report.measurements.maxHandoffRatio} exceeds 1`);
  });

  test('bends vary over distance and stay inside the steering budget', () => {
    assert(defaultPlan.crossSections.length > 100, 'expected a long course for bend checks');
    assert(reportMaxOffset(defaultPlan) > 1.0, 'centreline must bend measurably');
    // The bend's lateral RATE has to fit the hull's steering reach (0.9 m of
    // sideways travel per metre downstream), otherwise no gap on the bend is
    // reachable however small the walk is.
    for (const [label, ramp] of [
      ['start', { ...DIFFICULTY_RAMP, rampDistanceMeters: 2000 }],
      ['ramp end', DIFFICULTY_RAMP]
    ]) {
      const slope = bendSlopeAtDistance(label === 'start' ? 0 : 2000, ramp);
      assert(slope < HANDOFF_RULE.lateralReachPerMeter, `bend slope ${slope} at ${label} exceeds the steering reach`);
    }
    // The measured centreline rate across one cross-section, every seed.
    let worstRate = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const plan = generateCoursePlan({ seed });
      const sections = plan.crossSections;
      for (let i = 1; i < sections.length; i += 1) {
        const rate = Math.abs(sections[i].centreX - sections[i - 1].centreX) / plan.ramp.crossSectionSpacingMeters;
        worstRate = Math.max(worstRate, rate);
        assert(rate < HANDOFF_RULE.lateralReachPerMeter, `seed ${seed}: bend rate ${rate} m/m at ${sections[i].distance} m exceeds the steering reach`);
      }
    }
    assert(worstRate > 0.05, `bends should still be visible, measured rate ${worstRate}`);
  });

  test('gates/checkpoints are consumable plan data', () => {
    assert(defaultPlan.gates.length >= 4, 'expected at least four checkpoints');
    let previous = -1;
    for (const gate of defaultPlan.gates) {
      assert(gate.distance > previous, 'gates must be sorted by distance');
      previous = gate.distance;
      assert(gate.kind === 'checkpoint', 'gate kind must be checkpoint');
      assert(Number.isFinite(gate.centreX) && gate.width > 0 && gate.height > 0, 'gate dimensions must be valid');
    }
  });

  test('river rocks (issue #8): collidable, in-channel, centreline-clear', () => {
    assert(Array.isArray(defaultPlan.rocks), 'plan must expose a rocks array');
    assert(defaultPlan.rocks.length > 0, 'expected free-standing river rocks in the channel');
    for (const rock of defaultPlan.rocks) {
      assert(rock.kind === 'river-rock', 'rock kind must be river-rock');
      assert(rock.distance >= defaultPlan.fairStartEndMeters, 'rock inside the fair start');
      assert(rock.distance % defaultPlan.crossSectionSpacingMeters !== 0, 'rock on a group cross-section boundary');
      const rel = rock.x - defaultPlan.centrelineAt(rock.distance);
      assert(Math.abs(rel) + rock.width / 2 <= defaultPlan.channelHalfWidthMeters - 1 + 1e-9, 'rock outside the channel margin');
      assert(Math.abs(rel) - rock.width / 2 >= 3.5 - 1e-9, 'rock blocks the centreline lane');
      assert(rock.width > 0 && rock.height > 0, 'rock footprint must be valid');
    }
    // Density must ramp: none in the first 500 m, some by 2 km.
    const early = defaultPlan.rocks.filter((rock) => rock.distance < 500).length;
    const late = defaultPlan.rocks.filter((rock) => rock.distance >= 1500).length;
    assert(late > early, 'rock density must ramp with distance');
  });

  test('adapter keeps the Stage 0b surface and disposes resources', () => {
    const { THREE, disposed } = createStubThree();
    const course = createCourse(THREE, { seed: 7 });
    assert(course.group && course.group.name === 'procedural-course', 'group must be named');
    assert(typeof course.update === 'function', 'update must be a function');
    assert(typeof course.dispose === 'function', 'dispose must be a function');
    assert(course.getFairnessReport().ok, 'stub-course plan must be fair');
    assert(course.getFairStartZone().endMeters === defaultPlan.fairStartEndMeters, 'fair start zone exposed');
    assert(course.getGates().length === course.getPlan().gates.length, 'gates accessor matches plan');
    course.update(0);
    course.dispose();
    // Every distinct geometry/material the adapter creates is disposed
    // exactly once through dispose().
    assert(disposed.geometries > 0 && disposed.materials > 0, 'dispose must release geometries and materials');
  });

  test('backward compatibility: createCourse(THREE) with no options works', () => {
    const { THREE } = createStubThree();
    const course = createCourse(THREE);
    assert(course.group.children.length > 0, 'default course must contain geometry');
    assert(course.getPlan().seed === DEFAULT_SEED, 'default plan uses DEFAULT_SEED');
    course.dispose();
  });

  test('plan and its arrays are frozen', () => {
    assert(Object.isFrozen(defaultPlan), 'plan must be frozen');
    assert(Object.isFrozen(defaultPlan.obstacles), 'obstacles must be frozen');
    assert(Object.isFrozen(defaultPlan.rocks), 'rocks must be frozen');
    assert(Object.isFrozen(defaultPlan.gates), 'gates must be frozen');
    assert(Object.isFrozen(defaultPlan.crossSections), 'crossSections must be frozen');
  });

  return results;

  function reportMaxOffset(plan) {
    return maxCentrelineOffset(plan);
  }
}

export default createCourse;