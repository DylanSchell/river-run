/**
 * Stage 1 cartoon river water (fix iteration 3).
 *
 * The public `createWater(THREE, options)` seam is unchanged: the module
 * still returns `{ mesh, update, dispose }` and the mesh is added straight
 * to the scene.
 *
 * Round-3 world overhaul (issues #4 / #9):
 *   - ONE authoritative centreline: the ribbon is painted around
 *     `options.centrelineAt` — the course plan's own centreline function,
 *     the exact line buoys, gates, banks, and prop scatter read (course.js
 *     exports it as `plan.centrelineAt` / `getCentrelineAt()`). The old
 *     diverging visual meander (swingGain + swell) is GONE, so the painted
 *     water, the snow banks, and the gameplay line can never cross at a
 *     bend. Collision, plan data, and the ship's clamp are untouched.
 *   - The visual channel is WIDER than the collision channel: the painted
 *     ribbon is `visualChannelHalfWidth` (>= plan half-width + 4 m) around
 *     the authoritative centreline, so it fully contains the clamped
 *     collision band at every distance.
 * Round-4 water surface (playtest note 6 — "blue background with a hazy
 * white smear"):
 *   - The milky white wash is GONE: the body is a deep cobalt-teal basin
 *     shaded by a real depth field (deep mid-channel, shoaling to aqua at
 *     the banks) with a swaying caustic vein network in the shallows.
 *   - Flow-aligned streak lanes with real contrast (dark troughs subtracted,
 *     lit ridges tinted blue, never milked toward white).
 *   - Travelling warped crests and rotating spiral eddies drifting with the
 *     current, both driven by uScroll and uTime.
 *   - Sparse twinkling sparkle glints riding the crests/eddy arcs.
 *   - Irregular lacy bank foam, torn-off streamers, and broken crest-lip
 *     whitecaps; the crisp shoreline foam strips are unchanged.
 *   - Palette is worked in the renderer's linear space and encoded to sRGB
 *     at the end, matching Three's colour management.
 *
 * Everything is procedural GLSL and geometry — no textures, no runtime
 * network access.
 */

const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 frac = fract(p);
  vec2 smoothFrac = frac * frac * (3.0 - 2.0 * frac);
  float a = hash21(cell);
  float b = hash21(cell + vec2(1.0, 0.0));
  float c = hash21(cell + vec2(0.0, 1.0));
  float d = hash21(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, smoothFrac.x), mix(c, d, smoothFrac.x), smoothFrac.y);
}
`;

const RIVER_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
varying vec2 vR;

void main() {
  vR = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const RIVER_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uScroll;
uniform vec3 uWaterColor;

varying vec3 vWorldPos;
varying vec2 vR;

${NOISE_GLSL}

// Ridged helper: thin bright veins from the zero-crossings of a noise field.
float ridgeLine(float v, float sharpness) {
  return pow(1.0 - abs(v * 2.0 - 1.0), sharpness);
}

void main() {
  // Course-space coordinates: the river's own scrolling frame. courseZ
  // streams down-frame with the run; lateral is the ribbon's across-axis
  // (0..1 across the painted channel).
  float courseZ = uScroll - vWorldPos.z;
  float lateral = vR.x;
  float across = abs(lateral - 0.5) * 2.0; // 0 = mid-channel, 1 = bank

  // Advected flow coordinate. uScroll carries the course past the ship; the
  // uTime term is the river's own current, so the surface keeps moving even
  // while a run sits at the start splash (uScroll frozen).
  float zFlow = courseZ - uTime * 1.35;

  // ============================================== DEPTH FIELD ===============
  // A real depth basin: deepest along the channel line, shoaling toward both
  // banks, broken up by slow sandbar-scale noise so the bed is uneven.
  float basinNoise = valueNoise(vec2(lateral * 3.2 + 4.1, zFlow * 0.016));
  float channelProfile = 1.0 - across * across;
  float depth = clamp(channelProfile * 0.92 + (basinNoise - 0.5) * 0.34, 0.0, 1.0);

  // Palette in the renderer's linear working space. Deep water is a deep
  // saturated cobalt-teal; shallows lift toward a clearer aqua. NO near-white
  // body tint anywhere (the milky white wash is gone): white is reserved for
  // foam and sparkle only.
  vec3 deepColor = uWaterColor * vec3(0.30, 0.50, 0.74);
  vec3 shallowColor = mix(uWaterColor, vec3(0.16, 0.58, 0.72), 0.55);
  vec3 color = mix(shallowColor, deepColor, smoothstep(0.08, 0.82, depth));

  // ============================================== CAUSTICS =================
  // Two warped noise fields; their zero-crossings draw a caustic vein network
  // that sways and reshapes over time. Strongest in the sunlit shallows right
  // off the banks, fading toward the deep middle.
  vec2 causticUv = vec2(lateral * 7.5, zFlow * 0.085);
  float warpA = valueNoise(causticUv * 0.6 + vec2(uTime * 0.05, 0.0));
  float warpB = valueNoise(causticUv * 1.9 + vec2(-uTime * 0.07, 3.1) + warpA * 0.9);
  float causticVein = ridgeLine(warpB * 0.65 + warpA * 0.35, 7.0);
  float causticMask = mix(0.35, 1.0, across);
  color += vec3(0.07, 0.22, 0.21) * causticVein * causticMask;

  // ============================================== FLOW STREAKS =============
  // Long thin filaments stretched hard along the flow: high frequency across
  // the ribbon, very low frequency along it. Three octaves give wide fast
  // lanes with narrow threads between them. REAL contrast: dark troughs are
  // subtracted from the body, lit ridges add clean blue colour, never milk.
  float sWide = valueNoise(vec2(lateral * 11.0 + 1.7, zFlow * 0.026));
  float sMid  = valueNoise(vec2(lateral * 23.0 + 8.3, zFlow * 0.048 + 4.2));
  float sFine = valueNoise(vec2(lateral * 39.0 + 3.9, zFlow * 0.085 + 9.1));
  float streakField = sWide * 0.46 + sMid * 0.34 + sFine * 0.20;
  float streakRidge = smoothstep(0.54, 0.86, streakField);
  float streakTrough = smoothstep(0.48, 0.22, streakField);

  // Dark troughs: the slow deep slots between the fast lanes.
  color *= 1.0 - 0.34 * streakTrough;
  // Lit ridges: lighter, cleaner water riding the top of each lane.
  color = mix(color, shallowColor * 1.1 + vec3(0.02, 0.05, 0.06), streakRidge * 0.55);

  // ============================================== TRAVELLING CRESTS =======
  // Downstream wave fronts whose phase drifts with the current and is warped
  // across the channel so they arc and break rather than reading as straight
  // stripes. A patchy break mask lets each front lift in stretches and fade
  // out in others, so the field never reads as evenly spaced ribs. Steep
  // crest lips catch a bright cool rim; the face lightens.
  float crestWarp = valueNoise(vec2(lateral * 4.5 + 1.1, zFlow * 0.045 + 1.3)) - 0.5;
  float crestBow = sin(lateral * 5.3 + zFlow * 0.031 + 0.7) * 1.25;
  float crestPhase = zFlow * 0.38 + lateral * 2.2 + crestBow + crestWarp * 3.4;
  float crestWave = sin(crestPhase);
  float crestBreak = valueNoise(vec2(lateral * 2.4 + 3.3, zFlow * 0.034 + 5.7));
  float crestMask = smoothstep(0.34, 0.62, crestBreak);
  float crest = smoothstep(0.45, 0.95, crestWave) * crestMask;
  float crestLip = smoothstep(0.86, 1.0, crestWave) * smoothstep(0.46, 0.72, crestBreak);
  color = mix(color, shallowColor * 1.25 + vec3(0.04, 0.09, 0.10), crest * 0.45);
  color += vec3(0.10, 0.19, 0.20) * crestLip;
  // A slower, lower-amplitude swell under the crests gives the surface two
  // timescales and breaks up any residual periodicity.
  float swellWave = sin(zFlow * 0.135 + lateral * 1.4 + crestBow * 0.5 + 2.1);
  color *= 1.0 + 0.06 * swellWave;

  // ============================================== EDDIES ===================
  // Rotating swirl cells drifting downstream between the crests. A spiral
  // coordinate (angle + radius twist, angle turning with time) is sampled
  // with value noise so each eddy reads as curved turning filaments, not a
  // blob; its eye is a darker well.
  vec2 eddyCell = vec2(lateral * 2.6, zFlow * 0.050);
  vec2 eddyId = floor(eddyCell);
  vec2 eddyF = fract(eddyCell) - 0.5;
  vec2 eddyOff = (vec2(hash21(eddyId + 2.3), hash21(eddyId + 7.9)) - 0.5) * 0.44;
  vec2 eddyRel = eddyF - eddyOff;
  float eddyR = length(eddyRel) * 2.1;
  float eddyAng = atan(eddyRel.y, eddyRel.x) + eddyR * 3.6 + uTime * 1.4 + hash21(eddyId + 5.1) * 6.283;
  float eddySwirl = valueNoise(vec2(eddyR * 4.2 + hash21(eddyId) * 7.0, eddyAng * 0.9));
  float eddyMask = smoothstep(1.0, 0.25, eddyR);
  float eddyArcs = smoothstep(0.52, 0.82, eddySwirl) * eddyMask;
  float eddyCore = smoothstep(0.42, 0.0, eddyR) * eddyMask;
  color = mix(color, shallowColor * 1.2 + vec3(0.03, 0.07, 0.08), eddyArcs * 0.50);
  color *= 1.0 - 0.22 * eddyCore;

  // ============================================== SPARKLE ==================
  // Sparse glints: jittered points with their own twinkle clocks, riding the
  // crests and eddy arcs (a glint where the water turns to the light).
  vec2 sparkCell = vec2(lateral * 44.0, zFlow * 1.05);
  vec2 sparkId = floor(sparkCell);
  vec2 sparkF = fract(sparkCell) - 0.5;
  sparkF.x += (hash21(sparkId + 1.9) - 0.5) * 0.6;
  sparkF.y += (hash21(sparkId + 6.7) - 0.5) * 0.6;
  float sparkSeed = hash21(sparkId + 4.4);
  float sparkClock = 0.5 + 0.5 * sin(uTime * (2.4 + sparkSeed * 6.0) + sparkSeed * 41.0);
  float sparkShape = smoothstep(0.16, 0.01, length(sparkF * vec2(1.0, 0.7)));
  float sparkle = step(0.90, sparkSeed) * sparkShape * smoothstep(0.55, 0.98, sparkClock);
  sparkle *= 0.35 + 0.65 * max(crest, eddyArcs);
  color += vec3(1.0) * sparkle * 0.85;

  // ============================================== IRREGULAR BANK FOAM ======
  // Foam where the current drags along both banks: a broken, lacy fringe
  // whose reach in/out of the waterline wanders with low-frequency noise and
  // whose lace is chewed by fast detail. Plus chunks torn loose into
  // downstream streamers and occasional whitecaps on the steepest lips.
  float foamEdge = across + (valueNoise(vec2(lateral * 6.0, zFlow * 0.09)) - 0.5) * 0.24;
  float bankFoam = smoothstep(0.84, 1.0, foamEdge);
  float foamLace = valueNoise(vec2(lateral * 16.0 + 2.7, zFlow * 0.36));
  float foamChip = valueNoise(vec2(lateral * 30.0 + 5.1, zFlow * 0.75 + 1.9));
  float foamField = foamLace * 0.58 + foamChip * 0.42;
  float foam = bankFoam * smoothstep(0.36, 0.66, foamField);
  float lipFoam = smoothstep(0.95, 1.0, foamEdge) * smoothstep(0.34, 0.58, foamField);
  float ragged = valueNoise(vec2(lateral * 17.0 + 6.4, zFlow * 0.22));
  float streamer = step(0.80, ragged) * smoothstep(0.62, 0.86, ragged)
    * smoothstep(0.55, 0.90, across) * streakRidge;
  float whitecap = crestLip * smoothstep(0.70, 0.92, valueNoise(vec2(lateral * 8.0, zFlow * 0.31)));
  float foamAmount = clamp(foam * 0.72 + lipFoam * 0.90 + streamer * 0.55 + whitecap * 0.50, 0.0, 1.0);
  color = mix(color, vec3(0.92, 0.96, 1.0), foamAmount);
  color = clamp(color, 0.0, 1.6);

  // Cancel the renderer's colour management: this ShaderMaterial writes
  // display-referred values, so undo Three's linear->sRGB output encoding
  // to land on the exact sample palette on screen.
  vec3 srgb = mix(color * 12.92, 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), color));
  gl_FragColor = vec4(srgb, 1.0);
}
`;

const FOAM_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FOAM_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uFlow;
uniform vec3 uFoamColor;

varying vec2 vUv;

${NOISE_GLSL}

void main() {
  // The strip is built on the ribbon's own bent stations in JS, so the
  // foam line sits exactly at the waterline by construction. uv.x runs 0
  // at the snow-side (outer) edge to 1 at the waterline; uv.y is
  // station-normalised along the strip. The sample's waterline is a CRISP
  // thin white band hugging the water, slightly irregular along its length.
  float inward = vUv.x; // 0 outer (snow), 1 at the waterline

  // Slight wobble of the waterline edge along the strip.
  float wobble = (valueNoise(vec2(vUv.y * 30.0, 3.7)) - 0.5) * 0.16;
  float edge = 0.40 + wobble;

  float core = smoothstep(edge, edge + 0.26, inward);
  // A whisper of soft spill onto the snow just outside the band.
  float rim = smoothstep(0.05, edge, inward) * (1.0 - core) * 0.12;

  // Gentle thickness variation along the length. Kept mild (0.97-1.0) and
  // the alpha floor is firm, so the band reads uniform and never fades out
  // along either bank like an earlier iteration did on the right side.
  float variation = 0.985 + 0.015 * valueNoise(vec2(vUv.y * 70.0, vUv.x * 2.0 + uTime * uFlow * 0.3));

  float alpha = clamp(max(core * variation, rim), 0.94 * core, 1.0);
  if (alpha < 0.01) discard;
  vec3 srgb = mix(uFoamColor * 12.92, 1.055 * pow(uFoamColor, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), uFoamColor));
  gl_FragColor = vec4(srgb, min(alpha, 1.0));
}
`;

export function createWater(THREE, options = {}) {
  const riverWidth = options.riverWidth ?? 24;
  const halfWidth = riverWidth / 2;
  const flowSpeed = options.flowSpeed ?? 0.55;
  // The VISUAL channel is wider than the collision channel, but never so
  // wide it could fail to contain the clamped band. The plan's own
  // channelHalfWidth is passed in by the app; default assumes 12.
  const planHalfWidth = Number.isFinite(options.planHalfWidthMeters) ? options.planHalfWidthMeters : halfWidth;
  const visualHalfWidth = Math.max(
    halfWidth + 4,
    options.visualChannelHalfWidthMeters ?? planHalfWidth + 14
  );

  const group = new THREE.Group();
  group.name = 'stage1-water';
  group.userData.stage = '1';

  // --- ONE authoritative centreline ---------------------------------------
  // The ribbon is painted around the course plan's own centreline function
  // (options.centrelineAt — the same line course.js places buoys, gates,
  // banks, and props on). The old diverging visual meander is gone: water,
  // banks, and gameplay all read this one line, so nothing can cross at a
  // bend. The standalone fallback below reproduces the plan generator's
  // centreline math exactly (same constants), so a water instance built
  // without a plan still paints on the same line the plan would use.
  const bendPhase = 0.9;
  function fallbackCentreAt(distance) {
    const fairStart = 250;
    if (distance <= fairStart) return 0;
    const d = distance - fairStart;
    const fadeRaw = Math.min(1, d / 150);
    const fade = fadeRaw * fadeRaw * (3 - 2 * fadeRaw);
    const progress = Math.min(1, d / 2000);
    const amplitude = 2.0 + (6.0 - 2.0) * progress;
    const wavelength = 220 + (140 - 220) * progress;
    const wave = Math.sin((d / wavelength) * Math.PI * 2 + bendPhase);
    const swell = Math.sin((d / (wavelength * 2.7)) * Math.PI * 2 + bendPhase * 1.7);
    const offset = fade * (wave * 0.75 + swell * 0.25) * amplitude;
    return Math.max(-6.6, Math.min(6.6, offset));
  }
  const centrelineAt = typeof options.centrelineAt === 'function'
    ? options.centrelineAt
    : fallbackCentreAt;
  function centreAt(distance) {
    return centrelineAt(Math.max(0, distance));
  }

  // --- Curved river ribbon ---------------------------------------------------
  // Rebuilt every frame over the visible course window. Station 0 is well
  // AHEAD of the ship (world z = +200) and stations run downstream.
  const stationSpacing = 6;
  const stationCount = 140;
  const ribbonStartZ = 200;

  const COLUMN_COUNT = 12;
  const ribbonGeometry = new THREE.BufferGeometry();
  {
    const vertexCount = stationCount * COLUMN_COUNT;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = [];
    for (let row = 0; row < stationCount - 1; row += 1) {
      for (let col = 0; col < COLUMN_COUNT - 1; col += 1) {
        const a = row * COLUMN_COUNT + col;
        const b = a + COLUMN_COUNT;
        // Winding upward (+y) so the ribbon's front face points up toward
        // the top-down camera.
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    ribbonGeometry.setIndex(indices);
    ribbonGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    ribbonGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    ribbonGeometry.computeVertexNormals();
  }

  const ribbonMaterial = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uScroll: { value: 0 },
      // Sample-read water tone (iteration 5): pixel-sampled the reference
      // mid-water at RGB(79,149,253) — a DISTINCTLY blue medium cornflower,
      // clearly readable as water against the white banks. Iteration 4's
      // 0xa9c6f5 was over-corrected to nearly white.
      // Iteration 8: the sample's blue is slightly DEEPER and more saturated
      // than iteration 5's pixel-matched tone (captured frames read a touch
      // pale), nudged one step toward the sample's richer channel blue.
      uWaterColor: { value: new THREE.Color(options.waterColor ?? 0x4388f2) }
    },
    vertexShader: RIVER_VERTEX_SHADER,
    fragmentShader: RIVER_FRAGMENT_SHADER
  });
  const ribbon = new THREE.Mesh(ribbonGeometry, ribbonMaterial);
  ribbon.position.y = 0;
  ribbon.frustumCulled = false;
  ribbon.name = 'river-ribbon';
  group.add(ribbon);

  // --- Crisp shoreline foam strips -------------------------------------------
  const foamMaterials = [];
  // Iteration 4: wider foam band with a firm, non-varying alpha along its
  // whole length so BOTH banks carry an identical full-length waterline
  // (the sample's foam never fades out on either side).
  const foamHalfWidth = 1.9; // metres each side of the waterline

  const foamGeometry = new THREE.BufferGeometry();
  {
    const vertexCount = stationCount * 2 * 2;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = [];
    for (let edge = 0; edge < 2; edge += 1) {
      const base = edge * stationCount * 2;
      for (let row = 0; row < stationCount - 1; row += 1) {
        const a = base + row * 2;
        // Iteration 6: BOTH edges wind the same way so their computed
        // normals both point +y. The right edge previously used the
        // mirrored winding, giving it -y normals — the cause of the right
        // bank's foam reading weaker than the left under the tilted camera.
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    foamGeometry.setIndex(indices);
    foamGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    foamGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    foamGeometry.computeVertexNormals();
  }

  const foamMaterial = new THREE.ShaderMaterial({
    transparent: true,
    // Iteration 6: DoubleSide so BOTH shoreline strips shade identically
    // no matter which way their quads wind — the right bank's foam used to
    // read weaker because its strip's normals faced away from the camera.
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: flowSpeed },
      uFoamColor: { value: new THREE.Color(options.foamColor ?? 0xffffff) }
    },
    vertexShader: FOAM_VERTEX_SHADER,
    fragmentShader: FOAM_FRAGMENT_SHADER
  });
  foamMaterials.push(foamMaterial);
  const foamMesh = new THREE.Mesh(foamGeometry, foamMaterial);
  foamMesh.position.y = 0.06;
  foamMesh.renderOrder = 1;
  foamMesh.frustumCulled = false;
  group.add(foamMesh);

  const mesh = group;

  let lastElapsed = 0;
  let courseScroll = 0;

  function rebuildRibbon() {
    const positions = ribbonGeometry.attributes.position.array;
    const uvs = ribbonGeometry.attributes.uv.array;
    const foamPositions = foamGeometry.attributes.position.array;
    const foamUvs = foamGeometry.attributes.uv.array;
    for (let row = 0; row < stationCount; row += 1) {
      const z = ribbonStartZ - row * stationSpacing;
      const distance = courseScroll - z;
      const centre = centreAt(distance);
      for (let col = 0; col < COLUMN_COUNT; col += 1) {
        const i = row * COLUMN_COUNT + col;
        positions[i * 3] = centre - visualHalfWidth + (col / (COLUMN_COUNT - 1)) * visualHalfWidth * 2;
        positions[i * 3 + 1] = 0;
        positions[i * 3 + 2] = z;
        uvs[i * 2] = col / (COLUMN_COUNT - 1);
        uvs[i * 2 + 1] = row / (stationCount - 1);
      }
      const vNorm = row / (stationCount - 1);
      for (let edge = 0; edge < 2; edge += 1) {
        const sign = edge === 0 ? -1 : 1;
        const waterline = centre + sign * visualHalfWidth;
        const outer = waterline + sign * foamHalfWidth;
        const inner = waterline - sign * 0.4;
        const base = edge * stationCount * 2 + row * 2;
        foamPositions[base * 3] = outer;
        foamPositions[base * 3 + 1] = 0;
        foamPositions[base * 3 + 2] = z;
        foamPositions[(base + 1) * 3] = inner;
        foamPositions[(base + 1) * 3 + 1] = 0;
        foamPositions[(base + 1) * 3 + 2] = z;
        foamUvs[base * 2] = 0;
        foamUvs[base * 2 + 1] = vNorm;
        foamUvs[(base + 1) * 2] = 1;
        foamUvs[(base + 1) * 2 + 1] = vNorm;
      }
    }
    ribbonGeometry.attributes.position.needsUpdate = true;
    ribbonGeometry.attributes.uv.needsUpdate = true;
    ribbonGeometry.computeBoundingSphere();
    foamGeometry.attributes.position.needsUpdate = true;
    foamGeometry.attributes.uv.needsUpdate = true;
  }

  rebuildRibbon();

  return {
    mesh,
    /** The ONE authoritative centreline the ribbon is painted on — the plan's
     *  own centrelineAt (banks, buoys, gates, and decor read the same line). */
    centrelineAt,
    /** The visual channel half-width (meters). */
    visualHalfWidth,
    update(elapsedSeconds, scrollMeters) {
      const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : lastElapsed;
      lastElapsed = t;
      if (Number.isFinite(scrollMeters) && scrollMeters !== courseScroll) {
        courseScroll = scrollMeters;
        rebuildRibbon();
      }
      ribbonMaterial.uniforms.uTime.value = t;
      ribbonMaterial.uniforms.uScroll.value = courseScroll;
      for (const foamMaterial of foamMaterials) {
        foamMaterial.uniforms.uTime.value = t;
      }
    },
    dispose() {
      ribbonGeometry.dispose();
      ribbonMaterial.dispose();
      foamGeometry.dispose();
      for (const foamMaterial of foamMaterials) {
        foamMaterial.dispose();
      }
    }
  };
}

export default createWater;