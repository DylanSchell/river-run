/**
 * Stage 1 cartoon river water.
 *
 * The public `createWater(THREE, options)` seam is unchanged from the Stage 0b
 * placeholder: the module still returns `{ mesh, update, dispose }` and the
 * mesh is added directly to the scene.
 *
 * The surface is matched to the reference frame: a flat, uniform, slightly
 * saturated pale-blue ribbon that winds with the course centreline, with
 * almost no internal detail — only a faint downstream drift of long faint
 * streaks — plus crisp thin white foam lines hugging each waterline.
 *
 * The river plane is a curved ribbon mesh (a strip swept along the plan's
 * centreline) rebuilt every frame from the camera's visible window, so the
 * water — and its foam edges — always line up with the scrolling course and
 * the winding channel, with zero dependence on app wiring.
 *
 * Everything is procedural GLSL and geometry — no textures, no runtime
 * network access, and no dependence on anything outside the vendored
 * Three.js namespace.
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
uniform vec3 uWaterColor;

varying vec3 vWorldPos;
varying vec2 vR;

${NOISE_GLSL}

void main() {
  // The sample water is a flat, uniform, slightly saturated pale blue with
  // almost no internal detail. Keep a single very faint drift of long,
  // downstream-stretched streaks so the surface still reads as flowing.
  // (Sampled in ribbon-local coordinates so the pattern scrolls with the
  // course instead of smearing while the camera moves.)
  float streak = valueNoise(vec2(vR.x * 9.0, vR.y * 140.0 - uTime * 0.6));
  vec3 base = uWaterColor * (0.99 + streak * 0.02);

  // A whisper of lighter tint hugging each bank (vR.x runs 0..1 across the
  // ribbon), like the sample's soft edge shading.
  float across = abs(vR.x - 0.5) * 2.0;
  float bankGlow = smoothstep(0.86, 1.0, across) * 0.10;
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
  // station-normalised along the strip. The shader paints a crisp thin
  // bright core hugging the waterline with a soft rim spilling onto the
  // snow, broken up so it reads as foam, not paint.
  float inward = vUv.x; // 0 outer (snow), 1 at the waterline

  float core = smoothstep(0.72, 0.94, inward);
  float rim = smoothstep(0.10, 0.60, inward) * 0.10;

  // Break the line up along its length (uv.y is station-normalised) so the
  // foam thins and thickens like real waterline foam.
  float breakup = 0.72 + 0.28 * valueNoise(vec2(vUv.y * 90.0, vUv.x * 3.0 + uTime * uFlow));

  float alpha = (core * breakup + rim) * 0.96;
  if (alpha < 0.01) discard;
  vec3 srgb = mix(uFoamColor * 12.92, 1.055 * pow(uFoamColor, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), uFoamColor));
  gl_FragColor = vec4(srgb, min(alpha, 1.0));
}
`;

export function createWater(THREE, options = {}) {
  const riverWidth = options.riverWidth ?? 24;
  const halfWidth = riverWidth / 2;
  const flowSpeed = options.flowSpeed ?? 0.55;

  const group = new THREE.Group();
  group.name = 'stage1-water';
  group.userData.stage = '1';

  // Centreline sampler: the plan's centrelineAt when provided (visual only);
  // otherwise the SAME deterministic bend function the plan generator uses
  // for its centreline shape, so the ribbon lines up with the drawn channel
  // even when the seam runs standalone (the app does not pass the plan).
  const planCentrelineAt = typeof options.centrelineAt === 'function' ? options.centrelineAt : null;
  const bendPhase = 0.9;
  function centreAt(distance) {
    if (planCentrelineAt) {
      return planCentrelineAt(Math.max(0, distance));
    }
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

  // --- Curved river ribbon ---------------------------------------------------
  // The ribbon is rebuilt every frame over the visible course window. Its
  // rows are stations along the river; columns sweep across the water plus
  // an overspill onto the snow (so no sky can peek between water and bank).
  // Station 0 is well AHEAD of the ship (world z = +200) and stations run
  // downstream (negative z) so the ribbon covers the whole visible window
  // and far beyond; the ribbon is static, so it never needs rebuilding.
  const stationSpacing = 8;
  const stationCount = 110;
  const ribbonWidth = riverWidth + 10;
  const columnCount = 10;
  const ribbonStartZ = 200;

  const ribbonGeometry = new THREE.BufferGeometry();
  {
    const vertexCount = stationCount * (columnCount + 1);
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = [];
    for (let row = 0; row < stationCount - 1; row += 1) {
      for (let col = 0; col < columnCount; col += 1) {
        const a = row * (columnCount + 1) + col;
        const b = a + columnCount + 1;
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
      uWaterColor: { value: new THREE.Color(options.waterColor ?? 0x5295ff) }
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
  // One thin quad per station, built directly on the ribbon's own bent
  // stations (JS positions the vertices at the waterline each rebuild), so
  // the foam can never drift off the water. The shader paints the crisp
  // core/rim across the quad's narrow width.
  const foamMaterials = [];
  const foamStrips = [];
  const foamHalfWidth = 0.85; // metres each side of the waterline

  const foamGeometry = new THREE.BufferGeometry();
  {
    // Two independent strips (left waterline, right waterline), each a
    // stationCount x 2 vertex ribbon.
    const vertexCount = stationCount * 2 * 2;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = [];
    for (let edge = 0; edge < 2; edge += 1) {
      const base = edge * stationCount * 2;
      for (let row = 0; row < stationCount - 1; row += 1) {
        const a = base + row * 2;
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
  foamStrips.push(foamMesh);

  // The `mesh` handle keeps the Stage 0b contract: app.js adds it straight to
  // the scene.
  const mesh = group;

  let lastElapsed = 0;

  function rebuildRibbon() {
    const positions = ribbonGeometry.attributes.position.array;
    const uvs = ribbonGeometry.attributes.uv.array;
    const foamPositions = foamGeometry.attributes.position.array;
    const foamUvs = foamGeometry.attributes.uv.array;
    for (let row = 0; row < stationCount; row += 1) {
      const z = ribbonStartZ - row * stationSpacing;
      // World z maps to course distance by the app's own convention:
      // d = -(worldZ) offset by the ship's world-z anchor (-6), so the
      // ribbon's bend lines up with the scrolling channel exactly.
      const distance = -z - 6;
      const centre = centreAt(distance);
      for (let col = 0; col <= columnCount; col += 1) {
        const i = row * (columnCount + 1) + col;
        positions[i * 3] = centre - ribbonWidth / 2 + (col / columnCount) * ribbonWidth;
        positions[i * 3 + 1] = 0;
        positions[i * 3 + 2] = z;
        uvs[i * 2] = col / columnCount;
        uvs[i * 2 + 1] = row / (stationCount - 1);
      }
      // Foam strips ride the ribbon's own bent stations: each waterline
      // edge gets a narrow quad (outer edge on the snow, inner edge in the
      // water) whose uv.x runs across that narrow width.
      const vNorm = row / (stationCount - 1);
      for (let edge = 0; edge < 2; edge += 1) {
        const sign = edge === 0 ? -1 : 1;
        const waterline = centre + sign * halfWidth;
        const outer = waterline + sign * foamHalfWidth;
        const base = edge * stationCount * 2 + row * 2;
        foamPositions[base * 3] = outer;
        foamPositions[base * 3 + 1] = 0;
        foamPositions[base * 3 + 2] = z;
        foamPositions[(base + 1) * 3] = waterline - sign * foamHalfWidth;
        foamPositions[(base + 1) * 3 + 1] = 0;
        foamPositions[(base + 1) * 3 + 2] = z;
        foamUvs[base * 2] = 1;
        foamUvs[base * 2 + 1] = vNorm;
        foamUvs[(base + 1) * 2] = 0;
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
    update(elapsedSeconds) {
      const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : lastElapsed;
      lastElapsed = t;
      ribbonMaterial.uniforms.uTime.value = t;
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