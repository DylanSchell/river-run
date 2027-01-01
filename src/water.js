/**
 * Stage 1 cartoon river water.
 *
 * The public `createWater(THREE, options)` seam is unchanged from the Stage 0b
 * placeholder: the module still returns `{ mesh, update, dispose }` and the
 * mesh is added directly to the scene. The flat plane is replaced by a
 * self-contained animated shader surface (rolling waves, drifting sparkle,
 * stylized depth shading) plus foam-crest lines along both banks.
 *
 * Everything is procedural GLSL — no textures, no runtime network access,
 * and no dependence on anything outside the vendored Three.js namespace.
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

const WATER_VERTEX_SHADER = /* glsl */ `
uniform float uTime;

varying vec3 vWorldPos;
varying float vCrest;
varying float vSlope;

float waveHeight(vec2 p, float t) {
  float h = 0.0;
  // Long swell travelling downstream (world -z) so the flow reads directionally.
  h += sin(p.y * 0.32 + t * 1.15) * 0.22;
  h += sin(p.x * 0.55 - p.y * 0.21 + t * 0.85) * 0.14;
  h += sin(p.x * 1.35 + p.y * 0.75 + t * 1.70) * 0.07;
  h += sin((p.x - p.y) * 2.60 - t * 2.40) * 0.04;
  return h;
}

void main() {
  vec3 transformed = position;
  // The host mesh is rotated -90 degrees about X, so local (x, y) maps to
  // world (x, -z). Drive the waves with local coordinates plus the time offset.
  float h = waveHeight(position.xy, uTime);
  transformed.z += h;

  // Forward differences give the wave slope so the fragment stage can paint
  // crest highlights without deriving derivatives.
  float eps = 0.35;
  float hx = waveHeight(position.xy + vec2(eps, 0.0), uTime);
  float hy = waveHeight(position.xy + vec2(0.0, eps), uTime);
  vSlope = length(vec2(hx - h, hy - h)) / eps;

  vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
  vWorldPos = worldPos.xyz;
  vCrest = h;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uSkyColor;
uniform float uHalfWidth;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vWorldPos;
varying float vCrest;
varying float vSlope;

${NOISE_GLSL}

float flowNoise(vec2 p, float t) {
  // Advect the sample point downstream so the noise appears to flow with the
  // current instead of sliding sideways.
  vec2 drift = vec2(t * 0.06, -t * 0.55);
  float n = valueNoise(p * 0.35 + drift);
  n += valueNoise(p * 0.9 + drift * 1.7) * 0.5;
  return n / 1.5;
}

void main() {
  vec2 p = vWorldPos.xz;

  // Stylized depth: shallow, brighter water near the banks; deep, richer
  // color through the middle of the channel.
  float edge = clamp(abs(p.x) / uHalfWidth, 0.0, 1.0);
  float depth = smoothstep(1.0, 0.35, edge);
  vec3 base = mix(uShallowColor, uDeepColor, depth);

  // Flowing current streaks, stretched along the direction of travel. Kept
  // faint so the surface reads as the sample's flat light blue.
  float flow = flowNoise(vec2(p.x * 1.6, p.y * 0.45), uTime);
  base += uShallowColor * (flow - 0.45) * 0.10;

  // Cartoon wave crests: pale bands on the brightest wave tops.
  float crestBand = smoothstep(0.14, 0.34, vCrest);
  base = mix(base, uSkyColor * 0.95 + vec3(0.05), crestBand * 0.65);

  // Crest strokes: thin pale lines where the surface tilts hardest, drawn
  // from smooth value noise instead of hard pixel cells so they stay soft
  // under the orthographic top-down camera.
  float strokeNoise = valueNoise(p * 0.8 + vec2(uTime * 0.05, -uTime * 0.4));
  float stroke = smoothstep(0.35, 0.9, vSlope) * smoothstep(0.35, 0.75, strokeNoise);
  base = mix(base, uSkyColor, stroke * 0.45);

  // Sparkle: a few soft twinkling glints riding the surface.
  vec2 sparkleGrid = p * 1.4 + vec2(0.0, uTime * 0.5);
  vec2 sparkleCell = floor(sparkleGrid);
  vec2 sparkleFrac = fract(sparkleGrid) - 0.5;
  float sparkleSeed = hash21(sparkleCell);
  float twinkle = sin(uTime * 2.4 + sparkleSeed * 40.0) * 0.5 + 0.5;
  float dotShape = smoothstep(0.16, 0.0, length(sparkleFrac));
  float sparkle = step(0.9, sparkleSeed) * smoothstep(0.6, 0.95, twinkle) * dotShape;
  base += vec3(sparkle) * 0.25;

  // Manual fog matched to the scene fog so distant water melts into the sky.
  float depthToCamera = length(cameraPosition - vWorldPos);
  float fogFactor = smoothstep(uFogNear, uFogFar, depthToCamera);
  base = mix(base, uFogColor, fogFactor);

  // Extra sky tint toward the far edge of the channel so the top of the
  // frame blends smoothly instead of ending on a hard waterline.
  float horizon = smoothstep(30.0, 95.0, depthToCamera);
  base = mix(base, uFogColor, horizon * 0.85);

  gl_FragColor = vec4(base, 1.0);
}
`;

const CREST_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const CREST_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uFlow;
uniform vec3 uFoamColor;

varying vec2 vUv;

${NOISE_GLSL}

void main() {
  // uv.x runs across the strip (0 at the water line, 1 at the outer edge),
  // uv.y runs along the river. The foam band hugs the water-side edge.
  float along = vUv.y * 40.0;
  float scroll = uTime * uFlow;

  float wobble = valueNoise(vec2(along * 0.8, scroll * 0.6)) * 0.5
               + valueNoise(vec2(along * 2.3, scroll * 1.1)) * 0.28;
  float edge = 0.30 + wobble * 0.42;

  float band = smoothstep(edge, edge * 0.45, vUv.x);
  // Fade the strip out toward its outer edge so it never shows a hard rim.
  band *= smoothstep(1.0, 0.72, vUv.x);
  // Fade both river-length ends so the strip never shows hard corners.
  band *= smoothstep(0.0, 0.03, vUv.y) * smoothstep(1.0, 0.97, vUv.y);

  // Lumpy internal texture so the foam reads as bubbles, not a flat band.
  float bubbles = valueNoise(vec2(vUv.x * 9.0, along * 1.6 + scroll * 1.4));
  float alpha = band * (0.55 + bubbles * 0.45);

  // Occasional bright cap highlights along the foam line.
  float caps = smoothstep(0.8, 1.0, valueNoise(vec2(along * 3.1, scroll * 0.9)));
  vec3 color = mix(uFoamColor * 0.82, uFoamColor, caps);

  if (alpha < 0.01) discard;
  gl_FragColor = vec4(color, alpha * 0.9);
}
`;

export function createWater(THREE, options = {}) {
  const width = options.width || 80;
  const depth = options.depth || 240;
  const riverWidth = options.riverWidth ?? 36;
  const halfWidth = riverWidth / 2;
  const flowSpeed = options.flowSpeed ?? 0.55;

  const group = new THREE.Group();
  group.name = 'stage1-water';
  group.userData.stage = '1';

  // --- Animated surface --------------------------------------------------
  const geometry = new THREE.PlaneGeometry(width, depth, 96, 220);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeepColor: { value: new THREE.Color(options.deepColor ?? 0x6fb9f2) },
      uShallowColor: { value: new THREE.Color(options.shallowColor ?? 0xb9e3fa) },
      uSkyColor: { value: new THREE.Color(options.skyColor ?? 0xf4fbff) },
      uHalfWidth: { value: halfWidth },
      uFogColor: { value: new THREE.Color(options.fogColor ?? 0xe9f6fb) },
      uFogNear: { value: options.fogNear ?? 35 },
      uFogFar: { value: options.fogFar ?? 100 }
    },
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER
  });
  const surface = new THREE.Mesh(geometry, material);
  surface.rotation.x = -Math.PI / 2;
  surface.name = 'animated-water-surface';
  group.add(surface);

  // --- Bank foam crests ----------------------------------------------------
  // uv.x=0 of a PlaneGeometry sits at local -x; each strip is mirrored so its
  // uv.x=0 edge always faces the middle of the channel.
  const crestWidth = options.crestWidth ?? 2.2;
  const crestGeometry = new THREE.PlaneGeometry(crestWidth, depth, 1, 1);
  const crestMaterials = [];

  function addCrest(x, flipX) {
    const crestMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uTime: { value: 0 },
        uFlow: { value: flowSpeed },
        uFoamColor: { value: new THREE.Color(options.foamColor ?? 0xffffff) }
      },
      vertexShader: CREST_VERTEX_SHADER,
      fragmentShader: CREST_FRAGMENT_SHADER
    });
    crestMaterials.push(crestMaterial);

    const strip = new THREE.Mesh(crestGeometry, crestMaterial);
    strip.rotation.x = -Math.PI / 2;
    if (flipX) {
      strip.scale.x = -1;
    }
    strip.position.set(x, 0.06, 0);
    strip.renderOrder = 1;
    group.add(strip);
    return strip;
  }

  // The water group is placed at world (0, 0, -80) by the app, so the surface
  // spans world z from +40 to -200 like the Stage 0b plane. The foam strips
  // hug the channel edges (x = +/- riverWidth/2), inside the placeholder banks.
  const crestInset = crestWidth / 2;
  addCrest(-halfWidth - crestInset + 0.4, true);
  addCrest(halfWidth + crestInset - 0.4, false);

  // The `mesh` handle keeps the Stage 0b contract: app.js adds it straight to
  // the scene. It is a group holding the animated surface plus the foam crests.
  const mesh = group;

  let lastElapsed = 0;

  return {
    mesh,
    update(elapsedSeconds) {
      const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : lastElapsed;
      lastElapsed = t;
      material.uniforms.uTime.value = t;
      for (const crestMaterial of crestMaterials) {
        crestMaterial.uniforms.uTime.value = t;
      }
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      crestGeometry.dispose();
      for (const crestMaterial of crestMaterials) {
        crestMaterial.dispose();
      }
    }
  };
}

export default createWater;