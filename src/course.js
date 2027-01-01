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
  rock: 0xe8413c, // red buoy body (was the gray rock)
  log: 0x35b25a, // green buoy body (was the brown log)
  cap: 0xfdfdff, // white buoy cap / white rock filler
  snow: 0xf3f7fb // snow terrain
});

const GATE_COLOR = 0xf4c542;

export function createCourse(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'procedural-course';
  group.userData.stage = '1';

  const plan = options.plan || generateCoursePlan(options);

  // --- Snow banks ---------------------------------------------------------
  // The flat dark-green bank boxes become a snow-white world: a snow slab on
  // each side (same footprint as before, so the channel edges and collisions
  // are untouched), a bluish snow shelf hugging the waterline, soft contour
  // strips across the slab, clusters of white sphere "trees", and tiny
  // house props. All decoration is deterministic (seeded PRNG) and purely
  // visual; nothing here feeds the collision or plan logic.
  const bankLength = plan.lengthMeters + 80;
  const bankOffset = plan.channelHalfWidthMeters + 10;
  const bankCenterZ = -plan.lengthMeters / 2 + 40;

  const snowMaterial = new THREE.MeshStandardMaterial({
    color: options.bankColor ?? OBSTACLE_COLORS.snow,
    roughness: 0.95,
    metalness: 0
  });
  const shelfMaterial = new THREE.MeshStandardMaterial({ color: 0xeef5fb, roughness: 0.95, metalness: 0 });
  const contourMaterial = new THREE.MeshStandardMaterial({ color: 0xe0ebf5, roughness: 0.9, metalness: 0 });

  const bankGeometry = new THREE.BoxGeometry(10, 0.5, bankLength);
  const leftBank = new THREE.Mesh(bankGeometry, snowMaterial);
  leftBank.position.set(-bankOffset, 0.05, bankCenterZ);
  const rightBank = new THREE.Mesh(bankGeometry, snowMaterial);
  rightBank.position.set(bankOffset, 0.05, bankCenterZ);
  group.add(leftBank, rightBank);

  // Waterline shelf: a slightly higher snow step between the channel edge
  // and the bank slab, so the shore reads as layered snow, not a hard edge.
  const shelfGeometry = new THREE.BoxGeometry(2.6, 0.6, bankLength);
  for (const side of [-1, 1]) {
    const shelf = new THREE.Mesh(shelfGeometry, shelfMaterial);
    shelf.position.set(side * (plan.channelHalfWidthMeters + 1.3), 0.15, bankCenterZ);
    group.add(shelf);
  }

  // Pale foam edge hugging the waterline: covers the strip between the
  // water's shallow color and the snow shelf so no saturated blue band can
  // appear where the channel meets the bank. Purely visual (transparent
  // quads above the water surface at y = 0.08); foam-strip behavior in
  // water.js is untouched.
  const foamEdgeGeometry = new THREE.PlaneGeometry(3.4, bankLength);
  const foamEdgeMaterial = new THREE.MeshBasicMaterial({
    color: 0xf2faff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false
  });
  for (const side of [-1, 1]) {
    const foamEdge = new THREE.Mesh(foamEdgeGeometry, foamEdgeMaterial);
    foamEdge.rotation.x = -Math.PI / 2;
    foamEdge.position.set(side * (plan.channelHalfWidthMeters + 1.35), 0.08, bankCenterZ);
    foamEdge.renderOrder = 2;
    group.add(foamEdge);
  }

  // Soft contour bands: long thin lighter strips laid on the bank top like
  // the contour lines in the reference art.
  const contourGeometry = new THREE.BoxGeometry(0.5, 0.04, bankLength);
  const contourOffsets = [-3.2, -0.6, 2.4];
  for (const side of [-1, 1]) {
    for (const offset of contourOffsets) {
      const contour = new THREE.Mesh(contourGeometry, contourMaterial);
      contour.position.set(side * (bankOffset + offset), 0.325, bankCenterZ);
      group.add(contour);
    }
  }

  // Deterministic decoration scatter for trees and houses.
  const decorRandom = createRandom((plan.seed ^ 0x9e3779b9) >>> 0);
  const decorZMax = bankCenterZ + bankLength / 2 - 8;
  const decorZMin = bankCenterZ - bankLength / 2 + 8;

  const treeGeometry = new THREE.SphereGeometry(1, 10, 8);
  const treeMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  const treeShadeMaterial = new THREE.MeshStandardMaterial({ color: 0xe9f1f9, roughness: 0.9, metalness: 0 });
  const houseBodyGeometry = new THREE.BoxGeometry(1.7, 1.2, 1.5);
  const houseBodyMaterial = new THREE.MeshStandardMaterial({ color: 0xf7f3ea, roughness: 0.9, metalness: 0 });
  const roofGeometry = new THREE.ConeGeometry(1.35, 0.85, 4);
  const roofMaterial = new THREE.MeshStandardMaterial({ color: 0xaebfd1, roughness: 0.8, metalness: 0 });

  for (const side of [-1, 1]) {
    for (let z = decorZMax; z > decorZMin; z -= 10) {
      const jitterZ = z - decorRandom() * 9;
      // White sphere tree clusters: 2-4 blobs huddled together, sunk slightly
      // into the snow so they read as soft mounds/bushes like the sample.
      if (decorRandom() < 0.95) {
        const clusterX = side * (plan.channelHalfWidthMeters + 5.5 + decorRandom() * 8.5);
        const blobs = 2 + Math.floor(decorRandom() * 3);
        for (let blob = 0; blob < blobs; blob += 1) {
          const radius = 0.55 + decorRandom() * 0.85;
          const tree = new THREE.Mesh(treeGeometry, decorRandom() < 0.5 ? treeMaterial : treeShadeMaterial);
          tree.position.set(
            clusterX + (decorRandom() - 0.5) * 2.8,
            0.26 + radius * 0.55,
            jitterZ + (decorRandom() - 0.5) * 2.8
          );
          tree.scale.setScalar(radius);
          group.add(tree);
        }
      }
      // Tiny house props now and then, standing on the bank slab.
      if (decorRandom() < 0.1) {
        const houseX = side * (plan.channelHalfWidthMeters + 6 + decorRandom() * 7);
        const house = new THREE.Group();
        const body = new THREE.Mesh(houseBodyGeometry, houseBodyMaterial);
        body.position.y = 0.6;
        const roof = new THREE.Mesh(roofGeometry, roofMaterial);
        roof.position.y = 1.6;
        roof.rotation.y = Math.PI / 4;
        house.add(body, roof);
        house.position.set(houseX, 0.3, jitterZ);
        group.add(house);
      }
    }
  }

  // --- Obstacles: red/green buoys ------------------------------------------
  // Pure visual swap on the EXISTING obstacle slots: one buoy per plan item,
  // at the same position and rotation, with the same width/height envelope
  // the old rock/log scale math produced. Collision comes from the plan
  // items and is completely untouched.
  const buoyBodyGeometry = new THREE.CylinderGeometry(0.62, 0.9, 1.2, 14);
  const buoyCapGeometry = new THREE.CylinderGeometry(0.3, 0.38, 0.3, 10);
  const buoyRedMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.rock, roughness: 0.55, metalness: 0 });
  const buoyGreenMaterial = new THREE.MeshStandardMaterial({ color: OBSTACLE_COLORS.log, roughness: 0.55, metalness: 0 });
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
      cap.position.y = 0.72;
      buoy.add(body, cap);
      buoy.position.set(item.x, item.height / 2, distanceToZ(item.distance));
      buoy.rotation.y = item.rotation;
      if (isRock) {
        // Same envelope the rock mesh used: clamp(item.width / 1.8, 0.5, 2.4)
        // wide, item.height tall.
        const scale = clamp(item.width / 1.8, 0.5, 2.4);
        buoy.scale.set(scale, item.height / 1.2, scale);
      } else {
        // Same envelope the log mesh used: clamp(item.width / 3.2, 0.4, 1.6)
        // wide, item.height tall.
        const squat = clamp(item.width / 3.2, 0.4, 1.6);
        buoy.scale.set(squat, item.height / 1.2, squat);
      }
      buoy.userData.obstacle = item;
      obstacleMeshes.push(buoy);
      group.add(buoy);

      // A small white rock beside some buoys, like the sample's rock filler.
      // It always stays inside the item's own span, never near the gap.
      if (decorRandom() < 0.45) {
        const filler = new THREE.Mesh(whiteRockGeometry, whitePropMaterial);
        const maxOffset = Math.max(0, item.width / 2 - 0.7);
        filler.position.set(
          item.x + (decorRandom() - 0.5) * 2 * maxOffset,
          0.32,
          distanceToZ(item.distance) + (decorRandom() - 0.5) * 2
        );
        filler.rotation.y = item.rotation;
        filler.scale.setScalar(0.6 + decorRandom() * 0.7);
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
      bankGeometry.dispose();
      shelfGeometry.dispose();
      foamEdgeGeometry.dispose();
      foamEdgeMaterial.dispose();
      contourGeometry.dispose();
      snowMaterial.dispose();
      shelfMaterial.dispose();
      contourMaterial.dispose();
      treeGeometry.dispose();
      treeMaterial.dispose();
      treeShadeMaterial.dispose();
      houseBodyGeometry.dispose();
      houseBodyMaterial.dispose();
      roofGeometry.dispose();
      roofMaterial.dispose();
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