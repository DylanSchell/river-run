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
 *   - The gap's lateral position relative to the centreline random-walks but
 *     never moves more than `maxGapJumpMeters` between consecutive obstacle
 *     groups, so the threadable line is always reachable by a fair player or
 *     bot.
 *   - The fair-start zone [0, fairStartEndMeters) is straight, empty, and
 *     full-channel wide. A bot that simply follows the centreline survives an
 *     unbounded time there — this is the explicit bot-safe start.
 *   - Difficulty ramps with distance: obstacle spawn density rises from 0 per
 *     100 m at 0 m toward 3 per 100 m at 2 km; gaps narrow from 9 m to 4.2 m;
 *     bends sharpen from a gentle 2 m sway to a 6 m sway on shorter waves.
 */

// ---------------------------------------------------------------------------
// Documented difficulty parameters
// ---------------------------------------------------------------------------

export const DIFFICULTY_RAMP = Object.freeze({
  /** Density and gap width at the run start (0 m). */
  start: Object.freeze({
    obstaclesPer100m: 0.0,
    gapWidthMeters: 9.0
  }),
  /** Density and gap width at the reference far distance (2 km). */
  end: Object.freeze({
    obstaclesPer100m: 3.0,
    gapWidthMeters: 4.2
  }),
  /** Distance (meters) at which the ramp reaches maximum difficulty. */
  rampDistanceMeters: 2000,
  /** Minimum guaranteed passable gap at any cross-section. */
  minGapWidthMeters: 4.0,
  /** Maximum lateral jump of the gap (relative to the centreline) between
   *  consecutive obstacle groups. */
  maxGapJumpMeters: 1.5,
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
 * 0 m -> 0 groups/100 m; 1 km -> 1.5; 2 km -> 3 groups/100 m.
 */
export function obstacleDensityAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  const per100m = lerp(ramp.start.obstaclesPer100m, ramp.end.obstaclesPer100m, progress);
  return per100m / 100;
}

/**
 * Guaranteed passable gap width (meters) at a distance.
 * 9 m at the start, narrowing to 4.2 m at 2 km and beyond.
 */
export function gapWidthAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  return Math.max(ramp.minGapWidthMeters, lerp(ramp.start.gapWidthMeters, ramp.end.gapWidthMeters, progress));
}

/**
 * Bend amplitude (meters of lateral sway) at a distance. Bends sharpen with
 * difficulty but stay well inside the channel half-width.
 */
export function bendAmplitudeAtDistance(distanceMeters, ramp) {
  const progress = difficultyAtDistance(distanceMeters, ramp);
  return lerp(2.0, 6.0, progress);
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
  function centrelineAt(distance) {
    if (distance <= fairStartEnd) {
      return 0;
    }
    const d = distance - fairStartEnd;
    const fade = smoothstep(d / ramp.bendFadeMeters);
    const progress = difficultyAtDistance(d, ramp);
    const amplitude = bendAmplitudeAtDistance(d, ramp);
    const wavelength = lerp(220, 140, progress);
    const wave = Math.sin((d / wavelength) * Math.PI * 2 + bendPhase);
    const swell = Math.sin((d / (wavelength * 2.7)) * Math.PI * 2 + bendPhase * 1.7);
    const offset = fade * (wave * 0.75 + swell * 0.25) * amplitude;
    // Keep the channel inside the banks.
    return clamp(offset, -channelHalfWidth * 0.55, channelHalfWidth * 0.55);
  }

  const sectionCount = Math.floor(lengthMeters / spacing);
  for (let i = 0; i <= sectionCount; i += 1) {
    const distance = i * spacing;
    crossSections.push({ distance, centreX: centrelineAt(distance) });
  }

  // --- Obstacles: groups that fill the channel beside one guaranteed gap. ---
  // The gap position is tracked relative to the moving centreline; its random
  // walk is clamped to the documented per-group jump limit and always keeps
  // the gap fully inside the channel.
  let gapRel = 0;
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
    const maxRel = channelHalfWidth - gapWidth / 2;
    gapRel = clamp(gapRel + (random() * 2 - 1) * ramp.maxGapJumpMeters, -maxRel, maxRel);

    const centreX = section.centreX;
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

  return Object.freeze({
    seed,
    lengthMeters,
    crossSectionSpacingMeters: spacing,
    fairStartEndMeters: fairStartEnd,
    channelHalfWidthMeters: channelHalfWidth,
    ramp,
    crossSections: Object.freeze(crossSections),
    obstacles: Object.freeze(obstacles),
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

function maxObservedGapJump(groups) {
  let max = 0;
  for (let i = 1; i < groups.length; i += 1) {
    max = Math.max(max, Math.abs(groups[i].gapCentreRel - groups[i - 1].gapCentreRel));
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
 *     maxGapJumpMeters between consecutive groups;
 *   - no obstacle footprint intrudes into a gap;
 *   - the fair-start centreline is straight;
 *   - every cross-section has a passable gap (guaranteedGapAt width).
 *
 * Returns { ok, violations, measurements }.
 */
export function verifyCourseFairness(plan) {
  const violations = [];
  const ramp = plan.ramp;
  const minGap = ramp.minGapWidthMeters;
  let previousGapRel = null;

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
    // The ship follows the river's bends, so what must stay threadable is the
    // lateral shift of the gap relative to the centreline between groups.
    if (previousGapRel !== null && Math.abs(group.gapCentreRel - previousGapRel) > ramp.maxGapJumpMeters + 1e-9) {
      violations.push({ type: 'gap-jump-too-large', distance: group.distance, jump: Math.abs(group.gapCentreRel - previousGapRel) });
    }
    previousGapRel = group.gapCentreRel;

    // Obstacles must never intrude into the gap (compare in centreline-relative
    // coordinates; item.x is absolute).
    const gapLeftRel = group.gapCentreRel - group.gapWidth / 2;
    const gapRightRel = group.gapCentreRel + group.gapWidth / 2;
    for (const item of group.items) {
      const itemRel = item.x - group.centreX;
      const itemLeft = itemRel - item.width / 2;
      const itemRight = itemRel + item.width / 2;
      if (itemRight > gapLeftRel + 1e-9 && itemLeft < gapRightRel - 1e-9) {
        violations.push({ type: 'obstacle-in-gap', distance: group.distance, obstacleX: item.x });
      }
    }
  }

  // Fair-start zone: straight centreline.
  for (const section of plan.crossSections) {
    if (section.distance <= plan.fairStartEndMeters && Math.abs(section.centreX) > 1e-9) {
      violations.push({ type: 'fair-start-not-straight', distance: section.distance });
      break;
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
      maxCentrelineOffset: maxCentrelineOffset(plan)
    }
  };
}

// ---------------------------------------------------------------------------
// Three.js adapter — backward-compatible Stage 0b surface plus course data
// ---------------------------------------------------------------------------

// Visual overhaul palette: obstacles render as the sample's red/green buoys
// in the exact slots the rock/log meshes used to occupy. The keys stay
// `rock`/`log` because they are plan-item kinds (pure logic, unchanged); the
// colors are the buoy paints.
const OBSTACLE_COLORS = Object.freeze({
  rock: 0xf04a3e, // vivid signal-red buoy body (was the gray rock)
  log: 0x3ecf62, // vivid signal-green buoy body (was the brown log)
  cap: 0xfdfdff, // white buoy cap / white rock filler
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

  // Bright high-key snow, warmed one step (iteration 4): the sample snow
  // reads warm white, not icy blue-white.
  const snowMaterial = new THREE.MeshStandardMaterial({
    color: options.bankColor ?? 0xfaf5ec,
    roughness: 0.95,
    metalness: 0,
    emissive: 0x000000,
    emissiveIntensity: 0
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
  // like the sample. Crucially the INNER edge of each field follows the
  // course plan's own centreline (centrelineAt), so the visible channel
  // WINDS with the plan's lateral variation exactly like the sample — the
  // water ribbon (water.js) bends along the same centreline, so the snow
  // and water always meet at the same line. This is purely visual: the
  // field is built in the course group's local space from the plan's
  // centreline data; collision and the plan itself are untouched.
  const visualCentreAt = typeof options.visualCentrelineAt === 'function'
    ? options.visualCentrelineAt
    : (distance) => {
        const bendPhase = 0.9;
        const base = plan.centrelineAt(Math.max(0, distance)) * 1.6;
        const swell = Math.sin((distance / 175) * Math.PI * 2 + bendPhase * 1.31);
        const slowSwell = Math.sin((distance / (175 * 2.6)) * Math.PI * 2 + bendPhase * 0.7);
        const meander = Math.max(-9, Math.min(9, swell * 11 + slowSwell * 4.2));
        return base + meander;
      };
  const visualHalfWidth = Number.isFinite(options.visualChannelHalfWidthMeters)
    ? options.visualChannelHalfWidthMeters
    : plan.channelHalfWidthMeters + 14;
  // Inner edge = the painted waterline + a 1.2 m snow overlap under the
  // foam strip, so no water edge is ever exposed raw.
  const fieldInner = visualHalfWidth + 1.2;
  const fieldWidth = fieldHalfWidth - fieldInner;
  // Build each bank as a swept strip: for every z station the inner edge
  // sits at centrelineAt(distance) +/- channelHalfWidth, the outer edge at
  // the fixed fieldHalfWidth. Stations are dense enough that the bent edge
  // reads as a smooth winding shoreline.
  const bankStations = 220;
  const bankFieldGeometries = [];
  function buildBankField(side) {
    const positions = new Float32Array(bankStations * 2 * 3);
    const indices = [];
    for (let row = 0; row < bankStations; row += 1) {
      const z = bankCenterZ + bankLength / 2 - (row / (bankStations - 1)) * bankLength;
      const distance = -z; // course-group local space: distance = -localZ
      // The inner edge follows the SAME visual meander line the water
      // ribbon paints (visualCentreAt), so the snow always meets the water
      // at the painted waterline — including inside the visible S-curve.
      const centre = visualCentreAt(Math.max(0, distance));
      const innerX = centre + side * fieldInner;
      const outerX = side * fieldHalfWidth;
      const i = row * 2;
      positions[i * 3] = innerX;
      positions[i * 3 + 1] = 0;
      positions[i * 3 + 2] = z;
      positions[(i + 1) * 3] = outerX;
      positions[(i + 1) * 3 + 1] = 0;
      positions[(i + 1) * 3 + 2] = z;
    }
    for (let row = 0; row < bankStations - 1; row += 1) {
      const a = row * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      // Wind so the top face points up (+y) toward the camera. Iteration 6:
      // the RIGHT bank's winding was inverted (normals pointed -y), which
      // made its shoreline foam shade/cull asymmetrically vs the left bank —
      // both sides now wind identically upward.
      indices.push(a, b, c, b, d, c);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    bankFieldGeometries.push(geometry);
    const field = new THREE.Mesh(geometry, snowMaterial);
    // Top face at the old slab height (0.3) so nothing z-fights; the
    // waterline foam (water.js) draws over it with depthTest off.
    field.position.y = 0.3;
    field.receiveShadow = true;
    group.add(field);
  }
  buildBankField(-1);
  buildBankField(1);

  // Contour RINGS: the sample's snow is marked with short CONCENTRIC ring
  // outlines hugging the tree/house clusters in the ground plane — never
  // long vertical lines. Each seeded cluster centre gets 2-4 thin closed
  // torus rings at growing radii, sunk into the snow so only their tops
  // peek through as thin terrain contours around the props.
  const contourRingGeometries = [];
  function addContourRings() {
    const ringCount = 150;
    for (let i = 0; i < ringCount; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const ringSeed = (plan.seed ^ (0xc0ffee + i * 2654435761)) >>> 0;
      const radius = 2.2 + hash01(ringSeed) * 3.8;
      const z = bankCenterZ + bankLength / 2 - hash01(ringSeed + 1) * bankLength;
      // Sit the rings on the prop scatter columns (the scatter lives from
      // ~22 m out in 8.5 m steps) so they read as contours AROUND clusters.
      const columnStep = Math.floor(hash01(ringSeed + 5) * 8);
      const x = side * (visualHalfWidth + 11 + columnStep * 8.5 + (hash01(ringSeed + 2) - 0.5) * 5);
      const ringsPerCentre = 2 + Math.floor(hash01(ringSeed + 3) * 3);
      const ringMeshes = [];
      // Organic nesting (iteration 4): gaps between rings grow irregularly
      // (per-ring random spacing) instead of an even 0.55-step ladder.
      let nest = 1;
      for (let ring = 0; ring < ringsPerCentre; ring += 1) {
        const r = radius * nest;
        const torus = new THREE.TorusGeometry(r, 0.16, 5, 56);
        const mesh = new THREE.Mesh(torus, contourMaterial);
        mesh.rotation.x = -Math.PI / 2;
        // Sunk just under the snow surface: only the top of the tube peeks
        // through as a thin closed ring in the ground plane.
        mesh.position.set(x + (hash01(ringSeed + 10 + ring) - 0.5) * 2, 0.26, z);
        group.add(mesh);
        ringMeshes.push(mesh);
        nest += 0.45 + hash01(ringSeed + 20 + ring) * 0.5;
      }
      contourRingGeometries.push(...ringMeshes.map((mesh) => mesh.geometry));
    }
  }
  addContourRings();

  // Long sweeping contour STROKES (iteration 7): the sample's curves hug
  // the WATERLINE and are denser near the channel. Strokes now start close
  // to the painted waterline (2-14 m out) and sweep across with a gentle
  // Z drift; most strokes live in the near-channel band, fewer wander far.
  const contourStrokeGeometries = [];
  function addContourStrokes() {
    const strokeCount = 110;
    for (let i = 0; i < strokeCount; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const seed = (plan.seed ^ (0x5de5 ^ (i * 2246822519))) >>> 0;
      // Bias placement toward the channel edge: 70% of strokes start within
      // 8 m of the waterline, the rest spread further out.
      const nearBand = hash01(seed + 7) < 0.7;
      const startOut = nearBand ? 2 + hash01(seed + 6) * 6 : 8 + hash01(seed + 6) * 18;
      const innerEdge = visualHalfWidth + 1.5;
      const spanM = 22 + hash01(seed + 3) * 38;
      const startX = side * (innerEdge + startOut);
      const baseZ = bankCenterZ + bankLength / 2 - hash01(seed + 2) * bankLength;
      const driftAmp = 2.5 + hash01(seed + 4) * 6;
      const driftPhase = hash01(seed + 5) * Math.PI * 2;
      const segments = 16;
      for (let s = 0; s < segments; s += 1) {
        const t0 = s / segments;
        const t1 = (s + 1) / segments;
        const x0 = startX + side * t0 * spanM;
        const x1 = startX + side * t1 * spanM;
        const z0 = baseZ + Math.sin(t0 * Math.PI * 1.6 + driftPhase) * driftAmp;
        const z1 = baseZ + Math.sin(t1 * Math.PI * 1.6 + driftPhase) * driftAmp;
        const dx = x1 - x0;
        const dz = z1 - z0;
        const seg = new THREE.CylinderGeometry(0.14, 0.14, Math.hypot(dx, dz) * 1.06, 5);
        seg.rotateX(Math.PI / 2); // lay the cylinder along +z
        const mesh = new THREE.Mesh(seg, contourMaterial);
        mesh.position.set((x0 + x1) / 2, 0.27, (z0 + z1) / 2);
        mesh.rotation.y = Math.atan2(dx, dz);
        group.add(mesh);
        contourStrokeGeometries.push(seg);
      }
    }
  }
  addContourStrokes();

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
  const treeShadeMaterial = new THREE.MeshStandardMaterial({ color: 0xe7eef7, roughness: 0.9, metalness: 0 });
  // Iteration 6: thinner, clearly darker trunks so every tree reads as an
  // individual sphere-on-a-stem (the sample's signature), not a cloud.
  const trunkGeometry = new THREE.CylinderGeometry(0.11, 0.16, 1.0, 6);
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x6b6258, roughness: 0.9, metalness: 0 });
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
  function addContactShadow(x, z, radius) {
    const shadow = new THREE.Mesh(contactShadowGeometry, contactShadowMaterial);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, 0.32, z);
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
        // The start offset clears the centreline's maximum bend (the inner
        // bank edge sways with centrelineAt), so no prop can land in water.
        // Iteration 6: 10 m column spacing — dense like the sample, but
        // each tree keeps its own crown and trunk visible.
        const x = side * (fieldInner + 9 + column * 10 + xJitter);

        if (roll < 0.68) {
          // White sphere tree clusters (~68%): iteration 7 reads the sample
          // as TREES — canopy silhouette plus visible trunk at the angled
          // camera. Crowns ride HIGH on longer trunks (the trunk stays
          // visible beside/below the crown even at 30 deg tilt), crowns are
          // slightly squashed so their silhouette reads, and crown sizes
          // vary widely. Some clusters hug the waterline column.
          const blobs = 1 + Math.floor(hash01(cellSeed + 3) * 2);
          for (let blob = 0; blob < blobs; blob += 1) {
            // Wide size variety: small saplings up to big crowns.
            const radius = 0.8 + hash01(cellSeed + 10 + blob * 7) * 1.5;
            // Generous spread: each crown sits well clear of its neighbour
            // so the gaps between trees read against the snow.
            const blobX = x + (hash01(cellSeed + 30 + blob * 3) - 0.5) * 7.0;
            const blobZ = z + (hash01(cellSeed + 40 + blob * 5) - 0.5) * 7.0;
            addContactShadow(blobX, blobZ + 0.3, radius * 1.05);
            // LONG visible trunk: tall enough that trunk + canopy separate
            // visually at this tilt, like the sample's stem-top spheres.
            const trunkHeight = 2.2 + radius * 0.9;
            const leanA = hash01(cellSeed + 50 + blob * 11) * Math.PI * 2;
            const lean = radius * 0.3;
            const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
            trunk.position.set(blobX, 0.3 + trunkHeight * 0.5, blobZ);
            trunk.scale.set(1, trunkHeight, 1);
            group.add(trunk);
            // Shaded under-lobe: a slightly darker squashed sphere peeking
            // out from under the crown gives it a crisp shaded bottom edge.
            const under = new THREE.Mesh(treeGeometry, treeShadeMaterial);
            under.position.set(blobX + Math.cos(leanA) * lean, 0.3 + trunkHeight + radius * 0.42, blobZ + Math.sin(leanA) * lean);
            under.scale.set(radius * 0.96, radius * 0.78, radius * 0.96);
            group.add(under);
            const crown = new THREE.Mesh(treeGeometry, treeMaterial);
            crown.position.set(blobX + Math.cos(leanA) * lean, 0.3 + trunkHeight + radius * 0.55, blobZ + Math.sin(leanA) * lean);
            // Squashed crown: wider than tall so the silhouette reads as a
            // canopy instead of a ball from the angled camera.
            crown.scale.set(radius, radius * 0.72, radius);
            crown.castShadow = true;
            group.add(crown);
          }
        } else if (roll < 0.80) {
          // Houses (~15%): unmistakable white box + dark pitched roof +
          // dark door, larger than before so they read as landmarks.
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
          house.position.set(x, 0.3, z);
          house.rotation.y = hash01(cellSeed + 7) * Math.PI;
          addContactShadow(x, z, 2.4);
          body.castShadow = true;
          roof.castShadow = true;
          group.add(house);
        } else {
          // Small dark accents (~20%): faceted rocks or slim marker posts.
          if (hash01(cellSeed + 8) < 0.6) {
            const rock = new THREE.Mesh(rockGeometry, rockMaterial);
            rock.position.set(x, 0.42, z);
            rock.scale.setScalar(1.1 + hash01(cellSeed + 9) * 1.3);
            rock.rotation.y = hash01(cellSeed + 9) * Math.PI;
            addContactShadow(x, z, 0.9);
            rock.castShadow = true;
            group.add(rock);
          } else {
            const post = new THREE.Mesh(postAccentGeometry, darkAccentMaterial);
            post.position.set(x, 0.3 + 0.7, z);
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
            const pick = hash01(bandSeed + 3 + k * 5);
            if (pick < 0.55) {
              // Small white sphere on a short trunk — a young tree.
              const r2 = 0.45 + hash01(bandSeed + 4 + k * 5) * 0.5;
              const th = 1.0 + r2 * 0.8;
              const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
              trunk.position.set(bx, 0.3 + th * 0.5, bz);
              trunk.scale.set(0.8, th, 0.8);
              group.add(trunk);
              const crown = new THREE.Mesh(treeGeometry, treeMaterial);
              crown.position.set(bx, 0.3 + th + r2 * 0.45, bz);
              crown.scale.set(r2, r2 * 0.75, r2);
              crown.castShadow = true;
              group.add(crown);
              addContactShadow(bx, bz, r2 * 1.1);
            } else if (pick < 0.85) {
              // Small dark rock.
              const rock = new THREE.Mesh(rockGeometry, rockMaterial);
              rock.position.set(bx, 0.36, bz);
              rock.scale.setScalar(0.5 + hash01(bandSeed + 4 + k * 5) * 0.7);
              rock.rotation.y = hash01(bandSeed + 4 + k * 5) * Math.PI;
              addContactShadow(bx, bz, 0.5);
              rock.castShadow = true;
              group.add(rock);
            } else {
              // Tiny white sphere pebble.
              const pebble = new THREE.Mesh(treeGeometry, treeShadeMaterial);
              pebble.position.set(bx, 0.34, bz);
              pebble.scale.set(0.35, 0.28, 0.35);
              group.add(pebble);
            }
          }
        }
      }
    }
  }

  // --- Obstacles: red/green buoys ------------------------------------------
  // Pure visual swap on the EXISTING obstacle slots: one buoy per plan item,
  // at the same position and rotation, with the same width/height envelope
  // the old rock/log scale math produced. Collision comes from the plan
  // items and is completely untouched.
  const buoyBodyGeometry = new THREE.SphereGeometry(1.05, 16, 12);
  const buoyCapGeometry = new THREE.CylinderGeometry(0.42, 0.54, 0.4, 10);
  const buoyRedMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.rock, roughness: 0.5, metalness: 0, emissive: 0x5a0f0c, emissiveIntensity: 0.55 });
  const buoyGreenMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.log, roughness: 0.5, metalness: 0, emissive: 0x0c4a1e, emissiveIntensity: 0.55 });
  const whitePropMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.cap, roughness: 0.8, metalness: 0 });
  const whiteRockGeometry = new THREE.DodecahedronGeometry(0.5, 0);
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

  for (const obstacleGroup of plan.obstacles) {
    for (const item of obstacleGroup.items) {
      const isRock = item.kind === 'rock';
      const buoy = new THREE.Group();
      const body = new THREE.Mesh(buoyBodyGeometry, isRock ? buoyRedMaterial : buoyGreenMaterial);
      const cap = new THREE.Mesh(buoyCapGeometry, whitePropMaterial);
      cap.position.y = 0.78;
      buoy.add(body, cap);
      buoy.position.set(item.x, 0.5, distanceToZ(item.distance));
      buoy.rotation.y = item.rotation;
      // Round bodies with a small deterministic size variation, clearly
      // visible from the top-down camera. The sample buoys read as fat
      // red/green dots with white caps, so the bodies are generous.
      const size = 1.5 + ((item.distance * 13 + (isRock ? 3 : 7)) % 5) * 0.1;
      buoy.scale.setScalar(size);
      buoy.userData.obstacle = item;
      body.castShadow = true;
      obstacleMeshes.push(buoy);
      group.add(buoy);

      // A small white rock beside some buoys, like the sample's rock filler.
      // It always stays inside the item's own span, never near the gap.
      const fillerSeed = (plan.seed ^ Math.round(item.distance * 977) ^ (isRock ? 101 : 202)) >>> 0;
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
      mesh.userData.gate = gate;
      gateMeshes.push(mesh);
      group.add(mesh);
    }
  }

  return {
    group,
    plan,
    /** Deterministic course plan: cross-sections, obstacles, gates, ramp. */
    getPlan() {
      return plan;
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
      for (const geometry of contourRingGeometries) geometry.dispose();
      for (const geometry of contourStrokeGeometries) geometry.dispose();
      treeGeometry.dispose();
      treeMaterial.dispose();
      treeShadeMaterial.dispose();
      trunkGeometry.dispose();
      trunkMaterial.dispose();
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
      buoyRedMaterial.dispose();
      buoyGreenMaterial.dispose();
      whitePropMaterial.dispose();
      whiteRockGeometry.dispose();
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
//   const mod = new Function(`${stripped}\nreturn { DIFFICULTY_RAMP, DEFAULT_SEED, createRandom, difficultyAtDistance, obstacleDensityAtDistance, gapWidthAtDistance, bendAmplitudeAtDistance, generateCoursePlan, guaranteedGapAt, measureDensity, verifyCourseFairness, createCourse, runCourseSelfTests };`)();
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
    TorusGeometry: StubGeometry,
    CylinderGeometry: StubGeometry,
    MeshStandardMaterial: StubMaterial,
    MeshBasicMaterial: StubMaterial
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

  test('density ramp: 0 groups/100 m at start, meaningful density at 2 km', () => {
    assert(obstacleDensityAtDistance(0, DIFFICULTY_RAMP) === 0, 'density at 0 m must be 0');
    assert(Math.abs(obstacleDensityAtDistance(1000, DIFFICULTY_RAMP) * 100 - 1.5) < 1e-9, 'density at 1 km must be 1.5/100 m');
    assert(Math.abs(obstacleDensityAtDistance(2000, DIFFICULTY_RAMP) * 100 - 3) < 1e-9, 'density at 2 km must be 3/100 m');
    const start = measureDensity(defaultPlan, 0, 250);
    const far = measureDensity(defaultPlan, 2000, 2500);
    assert(start === 0, `fair start must be empty, measured ${start}/100 m`);
    assert(far >= 1.8, `2 km region must be dense, measured ${far}/100 m (expected ~3.0)`);
    assert(far >= 8 * Math.max(start, 0.0001), 'density at 2 km must be meaningfully higher than at 0 m');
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

  test('gap invariants: width floor and jump limit across all groups', () => {
    const report = verifyCourseFairness(defaultPlan);
    assert(report.measurements.minGapWidth >= defaultPlan.ramp.minGapWidthMeters - 1e-9, 'gap narrower than floor');
    assert(report.measurements.maxGapJump <= defaultPlan.ramp.maxGapJumpMeters + 1e-9, 'gap jump exceeds limit');
  });

  test('bends vary over distance', () => {
    assert(defaultPlan.crossSections.length > 100, 'expected a long course for bend checks');
    assert(reportMaxOffset(defaultPlan) > 1.0, 'centreline must bend measurably');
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
    assert(Object.isFrozen(defaultPlan.gates), 'gates must be frozen');
    assert(Object.isFrozen(defaultPlan.crossSections), 'crossSections must be frozen');
  });

  return results;

  function reportMaxOffset(plan) {
    return maxCentrelineOffset(plan);
  }
}

export default createCourse;