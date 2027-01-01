/**
 * Stage 1 cartoon river water (fix iteration 3).
 *
 * The public `createWater(THREE, options)` seam is unchanged: the module
 * still returns `{ mesh, update, dispose }` and the mesh is added straight
 * to the scene.
 *
 * Iteration 3 changes, matched against sample-rapids.png:
 *   - The channel shows OBVIOUS S-curves in frame: a visual meander offset
 *     (the plan's bend + a slower swell, amplitude-gained) swings the water
 *     and — identically — the snow banks (course.js rebuilds its inner edges
 *     with the same `centrelineVisualAt`), so water and banks always meet at
 *     the same line. Collision, plan data, and the ship's clamp are
 *     untouched.
 *   - The visual channel is WIDER than the collision channel: the painted
 *     ribbon is `visualChannelHalfWidth` (>= plan half-width + 4 m) around
 *     the swung centreline, so it fully contains the clamped collision band
 *     at every distance while reading ~40% of frame width like the sample.
 *   - Pale cornflower tone, soft longitudinal flow streaks, sparse foam
 *     flecks, and a crisp irregular waterline foam band on both edges.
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

void main() {
  // Course-space coordinates: the river's own scrolling frame. courseZ
  // streams down-frame with the run; lateral is the ribbon's across-axis.
  float courseZ = uScroll - vWorldPos.z;
  float lateral = vR.x;

  // --- Soft longitudinal flow streaks (the sample's water texture). ---
  // Iteration 6: the sample's streaks follow the FLOW direction along the
  // channel, so the noise is stretched hard along courseZ (low frequency
  // across, high frequency along => long thin lines running downstream).
  // The previous lateral*34 frequency made them read as vertical rain.
  float streakNoise = valueNoise(vec2(lateral * 9.0, courseZ * 0.045));
  float streak = smoothstep(0.50, 0.82, streakNoise);
  // Iteration 8: stronger streak contrast — the sample's flow lines read
  // clearly against the blue (was 0.22 / 0.15).
  vec3 base = mix(uWaterColor, vec3(0.92, 0.96, 1.0), streak * 0.30);

  // A second, sparser, slightly brighter streak layer for depth.
  float streak2 = valueNoise(vec2(lateral * 6.0 + 7.3, courseZ * 0.028 + 2.1));
  base = mix(base, vec3(0.96, 0.98, 1.0), smoothstep(0.66, 0.90, streak2) * 0.20);

  // --- Sparse foam flecks drifting downstream. ---
  vec2 fleckCell = vec2(lateral * 38.0, courseZ * 0.75);
  float fleckHash = hash21(floor(fleckCell));
  float fleckMask = step(0.988, fleckHash);
  float fleckShape = smoothstep(0.28, 0.10, length(fract(fleckCell) - 0.5));
  base = mix(base, vec3(1.0), fleckMask * fleckShape * 0.35);

  // A whisper of lighter tint hugging each bank.
  float across = abs(vR.x - 0.5) * 2.0;
  float bankGlow = smoothstep(0.88, 1.0, across) * 0.05;
  base = mix(base, vec3(1.0), bankGlow);

  // Cancel the renderer's colour management: this ShaderMaterial writes
  // display-referred values, so undo Three's linear->sRGB output encoding
  // to land on the exact sample palette on screen.
  vec3 srgb = mix(base * 12.92, 1.055 * pow(base, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), base));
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

  // Centreline sampler (the course plan's own, visual only).
  const planCentrelineAt = typeof options.centrelineAt === 'function' ? options.centrelineAt : null;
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
  function centreAt(distance) {
    if (planCentrelineAt) {
      return planCentrelineAt(Math.max(0, distance));
    }
    return fallbackCentreAt(distance);
  }

  // --- Visual meander -------------------------------------------------------
  // The sample's channel swings much wider across the frame than the plan's
  // bend sway alone shows. The visual waterline is the plan centreline plus
  // a slower, amplitude-gained swell. course.js builds the snow banks' inner
  // edges with this SAME function (passed back out via options), so water
  // and banks always meet at the same line. Collision and the plan are
  // untouched; the swing only shapes the painted world.
  const swingGain = options.swingGain ?? 1.6;
  const swellAmplitude = options.swellAmplitudeMeters ?? 11;
  const swellWavelength = options.swellWavelengthMeters ?? 175;
  // The app injects its own visualCentreAt so the ribbon and the banks are
  // guaranteed to share the exact same line; the fallback below matches it.
  const visualCentreAt = typeof options.visualCentreAt === 'function'
    ? options.visualCentreAt
    : (distance) => {
        const base = centreAt(distance) * swingGain;
        const swell = Math.sin((distance / swellWavelength) * Math.PI * 2 + bendPhase * 1.31);
        const slowSwell = Math.sin((distance / (swellWavelength * 2.6)) * Math.PI * 2 + bendPhase * 0.7);
        const meander = Math.max(-9, Math.min(9, swell * swellAmplitude + slowSwell * swellAmplitude * 0.38));
        return base + meander;
      };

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
      const centre = visualCentreAt(distance);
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
    /** The visual waterline centre at a course distance (banks + wake use it). */
    visualCentreAt,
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