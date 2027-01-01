/**
 * Stage 1 cartoon river launch.
 *
 * The public `createShip(THREE, options)` seam is unchanged from the Stage 0b
 * placeholder: the module still returns `{ group, update, dispose }`, and
 * `update(elapsedSeconds)` keeps working with a single argument (gentle idle
 * bobbing only). Stage 1 adds optional steering response through a second
 * `controls` argument — `{ speed, turn }` in roughly -1..1 units — which the
 * game loop can pass without any breaking change:
 *
 *   ship.update(elapsedSeconds, { speed: 0.8, turn: -0.4 });
 *
 * The vessel, its wake trail, and its bow foam are all procedural Three.js
 * primitives and shaders; nothing is loaded at runtime.
 *
 * Round 4: `group` is a world anchor (position only, never rotated). The hull
 * and everything that banks/yaws/pitches live under a `steering` group, so
 * the wake ribbon — a world-space ring buffer of stern positions advected
 * downstream with the current — stays painted on the water through turns.
 * Speed (the `speed` control, i.e. holding Up) drives trail length, width and
 * opacity, bow foam, a bow-spray V and the pennant's vertex wave.
 */

const OUTLINE_COLOR = 0x17303f;

function createToonOutlineMaterial(THREE) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uThickness: { value: 0.045 },
      uColor: { value: new THREE.Color(OUTLINE_COLOR) }
    },
    vertexShader: /* glsl */ `
      uniform float uThickness;
      void main() {
        vec3 displaced = position + normal * uThickness;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
      }
    `
  });
}

function addOutline(THREE, mesh, outlineMaterial) {
  const outline = new THREE.Mesh(mesh.geometry, outlineMaterial);
  outline.scale.copy(mesh.scale).multiplyScalar(1.0);
  outline.position.copy(mesh.position);
  outline.rotation.copy(mesh.rotation);
  outline.renderOrder = -1;
  mesh.userData.outline = outline;
  return outline;
}

export function createShip(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'stage1-launch';
  group.userData.stage = '1';

  const basePosition = new THREE.Vector3(
    options.x ?? 0,
    options.y ?? 0.0,
    options.z ?? 4
  );
  group.position.copy(basePosition);
  // Bow up-screen: the hull silhouette is built with the bow toward +z and
  // the top-down camera puts -z at the TOP of the frame, so the vessel
  // rides a half-turn — bow (and face) toward the oncoming course, stern
  // and wake trails streaming down-frame, exactly like the sample. The
  // half-turn lives on the `steering` group below; `group` stays unrotated.

  // --- Visual boat scale ---------------------------------------------------
  // The sample's boat reads at ~10-12% of frame height; the hull built at
  // 1:1 metres read too small. Iteration 4 grows the visual container
  // again (1.35 -> 2.2): the sample boat reads clearly prominent (~2x the
  // previous on-screen size). Hitbox and control response live in
  // app.js/world space and are untouched; the wake stays in world units.
  const VESSEL_SCALE = options.vesselScale ?? 2.2;
  // Steering group: everything that banks/yaws/pitches with the boat lives
  // under `steering`. `group` itself stays an unrotated world anchor (only
  // its x/z position is steered by app.js), so water-surface effects (wake
  // ribbon, bow foam, bow spray, stern rings) parented to `group` never
  // inherit the hull's steering rotation — the wake stays on the water when
  // the boat turns instead of sliding left/right with the bow.
  const steering = new THREE.Group();
  steering.name = 'steering';
  steering.rotation.y = options.rotationY ?? Math.PI;
  group.add(steering);
  const vessel = new THREE.Group();
  vessel.name = 'vessel';
  vessel.scale.setScalar(VESSEL_SCALE);
  steering.add(vessel);

  // --- Materials ----------------------------------------------------------
  const hullMaterial = new THREE.MeshStandardMaterial({
    color: options.hullColor ?? 0xc8542f,
    roughness: 0.55,
    metalness: 0.04,
    flatShading: true
  });
  const deckMaterial = new THREE.MeshStandardMaterial({
    color: options.deckColor ?? 0xe8b25f,
    roughness: 0.7,
    metalness: 0.02,
    flatShading: true
  });
  const cabinMaterial = new THREE.MeshStandardMaterial({
    color: options.cabinColor ?? 0xf3ead6,
    roughness: 0.6,
    metalness: 0.02,
    flatShading: true
  });
  const trimMaterial = new THREE.MeshStandardMaterial({
    color: options.trimColor ?? 0x2c4a5e,
    roughness: 0.5,
    metalness: 0.1,
    flatShading: true
  });
  const accentMaterial = new THREE.MeshStandardMaterial({
    color: options.accentColor ?? 0xf2c230,
    roughness: 0.5,
    metalness: 0.08,
    flatShading: true
  });
  // Pennant: vertex-animated streamer. `uWind` is the smoothed throttle
  // (0..1) — wind grows the waves, the flutter speed and the fly length, so
  // holding Up visibly whips the pennant out behind the mast.
  const flagMaterial = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uWind: { value: 0 },
      uColor: { value: new THREE.Color(options.flagColor ?? 0xe2483d) },
      uStripe: { value: new THREE.Color(0xfdf6e3) }
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWind;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        // x runs 0 (mast luff) .. 1 (fly); waves grow along the fly.
        float k = position.x;
        vec3 p = position;
        p.z += sin(k * 5.5 - uTime * (6.0 + uWind * 10.0)) * (0.1 + uWind * 0.42) * k;
        p.y += sin(k * 3.5 - uTime * (5.0 + uWind * 8.0)) * (0.04 + uWind * 0.14) * k;
        p.x *= 0.8 + uWind * 0.55;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uStripe;
      varying vec2 vUv;
      void main() {
        float band = step(0.5, fract(vUv.x * 2.0));
        gl_FragColor = vec4(mix(uColor, uStripe, band * 0.85), 1.0);
      }
    `
  });

  const outlineMaterial = createToonOutlineMaterial(THREE);
  const outlinedMeshes = [];

  function outlined(geometry, material, position, rotation) {
    const mesh = new THREE.Mesh(geometry, material);
    if (position) mesh.position.set(position[0], position[1], position[2]);
    if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
    const outline = addOutline(THREE, mesh, outlineMaterial);
    vessel.add(mesh, outline);
    outlinedMeshes.push(mesh);
    return mesh;
  }

  // --- Hull ---------------------------------------------------------------
  // Extruded plan-view silhouette: rounded stern, flaring bow. The bevel
  // gives the cartoon hull a soft rounded waterline edge.
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 2.9);                       // bow tip (+z is forward)
  hullShape.bezierCurveTo(0.85, 2.5, 1.25, 1.4, 1.3, 0.2);
  hullShape.lineTo(1.3, -1.4);
  hullShape.bezierCurveTo(1.3, -2.3, 0.9, -2.75, 0, -2.8);
  hullShape.bezierCurveTo(-0.9, -2.75, -1.3, -2.3, -1.3, -1.4);
  hullShape.lineTo(-1.3, 0.2);
  hullShape.bezierCurveTo(-1.25, 1.4, -0.85, 2.5, 0, 2.9);

  const hullGeometry = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.85,
    bevelEnabled: true,
    bevelThickness: 0.32,
    bevelSize: 0.26,
    bevelSegments: 3,
    curveSegments: 10
  });
  // ExtrudeGeometry builds in XY; lay it flat so the silhouette reads in XZ
  // with the bow pointing toward -z (Three.js forward convention).
  hullGeometry.rotateX(-Math.PI / 2);
  hullGeometry.rotateY(Math.PI);
  hullGeometry.translate(0, 0.1, 0);
  outlined(hullGeometry, hullMaterial);

  // Deck cap riding on top of the hull.
  const deckGeometry = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 2,
    curveSegments: 10
  });
  deckGeometry.rotateX(-Math.PI / 2);
  deckGeometry.rotateY(Math.PI);
  deckGeometry.scale(0.86, 1, 0.9);
  deckGeometry.translate(0, 0.98, 0);
  outlined(deckGeometry, deckMaterial);

  // Gunwale rail: a slightly larger flat ring silhouette around the deck.
  const railGeometry = new THREE.TorusGeometry(1, 0.09, 8, 28);
  const rail = new THREE.Mesh(railGeometry, trimMaterial);
  rail.rotation.x = Math.PI / 2;
  rail.scale.set(1.28, 2.62, 1);
  rail.position.set(0, 1.06, 0.15);
  vessel.add(rail);

  // --- Cabin, smokestack, mast ---------------------------------------------
  const cabinGeometry = new THREE.BoxGeometry(1.7, 1.05, 1.9);
  outlined(cabinGeometry, cabinMaterial, [0, 1.55, -0.5]);

  // --- Character face -------------------------------------------------------
  // A friendly face across the deck: a pale oval face patch, two dark eyes,
  // a smiling mouth, and blush cheeks. Purely additive decoration — it adds
  // no hitboxes and changes no physics, control response, or the hull
  // silhouette. The camera looks straight down, so the face is built flat
  // on top (y-up) to read from above.
  const facePatchGeometry = new THREE.CylinderGeometry(0.52, 0.52, 0.06, 20);
  facePatchGeometry.scale(0.85, 1, 0.9);
  const facePatchMaterial = new THREE.MeshStandardMaterial({
    color: 0xfff3e2,
    roughness: 0.65,
    metalness: 0,
    flatShading: true
  });
  outlined(facePatchGeometry, facePatchMaterial, [0, 1.27, 1.3]);

  const eyeGeometry = new THREE.SphereGeometry(0.075, 10, 8);
  eyeGeometry.scale(1, 0.5, 1);
  const eyeMaterial = new THREE.MeshStandardMaterial({
    color: 0x2b2430,
    roughness: 0.35,
    metalness: 0
  });
  outlined(eyeGeometry, eyeMaterial, [-0.17, 1.35, 1.38]);
  outlined(eyeGeometry, eyeMaterial, [0.17, 1.35, 1.38]);

  // Smiling mouth: the lower half of a flat dark torus arc, lying on the deck.
  const mouthGeometry = new THREE.TorusGeometry(0.17, 0.045, 8, 16, Math.PI);
  mouthGeometry.rotateX(Math.PI / 2);
  mouthGeometry.rotateZ(Math.PI);
  const mouth = new THREE.Mesh(mouthGeometry, eyeMaterial);
  mouth.position.set(0, 1.33, 1.14);
  vessel.add(mouth);

  // Rosy cheeks for extra friendliness.
  const cheekGeometry = new THREE.CylinderGeometry(0.08, 0.08, 0.03, 10);
  const cheekMaterial = new THREE.MeshStandardMaterial({
    color: 0xf2917e,
    roughness: 0.7,
    metalness: 0
  });
  const cheekLeft = new THREE.Mesh(cheekGeometry, cheekMaterial);
  cheekLeft.position.set(-0.32, 1.32, 1.24);
  vessel.add(cheekLeft);
  const cheekRight = new THREE.Mesh(cheekGeometry, cheekMaterial);
  cheekRight.position.set(0.32, 1.32, 1.24);
  vessel.add(cheekRight);

  // Cabin roof.
  const roofGeometry = new THREE.BoxGeometry(1.95, 0.16, 2.15);
  outlined(roofGeometry, accentMaterial, [0, 2.15, -0.5]);

  // Smokestack with a dark cap.
  const stackGeometry = new THREE.CylinderGeometry(0.18, 0.23, 1.1, 10);
  outlined(stackGeometry, trimMaterial, [0, 2.7, -1.25]);
  const stackCapGeometry = new THREE.CylinderGeometry(0.25, 0.25, 0.14, 10);
  outlined(stackCapGeometry, accentMaterial, [0, 3.28, -1.25]);

  // Mast at the bow with a waving pennant.
  const mastGeometry = new THREE.CylinderGeometry(0.05, 0.07, 1.7, 8);
  outlined(mastGeometry, trimMaterial, [0, 1.85, 2.0]);
  const flagGeometry = new THREE.PlaneGeometry(1.25, 0.5, 8, 1);
  // Move the geometry so the pennant's luffing edge sits at the mesh origin
  // (the mast attachment point); the vertex shader streams it from there.
  flagGeometry.translate(0.625, 0, 0);
  const flag = new THREE.Mesh(flagGeometry, flagMaterial);
  flag.position.set(0.03, 2.55, 2.0);
  vessel.add(flag);

  // Bow rail posts for silhouette interest.
  const postGeometry = new THREE.CylinderGeometry(0.05, 0.05, 0.5, 6);
  outlined(postGeometry, accentMaterial, [-0.85, 1.25, 1.7]);
  outlined(postGeometry, accentMaterial, [0.85, 1.25, 1.7]);

  // --- Wake and foam ---------------------------------------------------------
  const foamMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uFoamColor: { value: new THREE.Color(0xf4fbff) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uFoamColor;
      varying vec2 vUv;

      // Sample-matched wake (iteration 4): TWO THICK white ribbon trails
      // streaming from the STERN down-frame, diverging clearly, with
      // foam-flecked edges and a soft downstream fade. Fully analytic
      // (cheap deterministic hash noise) so it renders identically on
      // every GPU.
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        // Map uv to plane-local coordinates: u in [-5.5, 5.5] across the
        // quad, v along the trail with 0 at the far downstream end (faded)
        // and 1 at the STERN (bright end, anchored at the hull). With the
        // plane's rotation.x = -90deg, uv.y=1 maps to -z (down-screen), so
        // the stern end of the trail sits at the hull and streams aft.
        float u = (vUv.x - 0.5) * 11.0;
        float v = 1.0 - vUv.y;

        // Two trails starting AT the stern and diverging outward as they
        // stream aft. Tuned by angle (~40 deg total): v=0 is the stern
        // apex hugging the hull, and the trails open to ~+-5 m off-axis by
        // the far end of the 24 m quad (v=1).
        float spread = 0.15 + (1.0 - v) * 4.85;

        // Thick ribbons: each trail is a quad strip ~0.9 m wide at the
        // stern widening to ~1.8 m downstream, with a soft foam-flecked
        // edge band instead of a clean line.
        float halfWidth = 0.45 + (1.0 - v) * 0.45;
        float dist = min(abs(u + spread), abs(u - spread));
        float core = smoothstep(halfWidth, halfWidth * 0.55, dist);

        // Flecked edge band: noise breaks the ribbon border into foam
        // flecks, like the sample's trail edges.
        float edgeBand = smoothstep(halfWidth * 1.45, halfWidth * 0.9, dist)
                       * (1.0 - core);
        float fleck = hash21(floor(vec2(u * 3.0, v * 60.0)));
        float flecks = edgeBand * step(0.45, fleck);

        // Churn where the trails meet the stern: a white wedge tying both
        // ribbons to the hull, like the sample.
        float churn = smoothstep(0.60, 0.14, length(vec2(u * 1.1, (v - 0.015) * 2.6)));

        // Fade steadily from the stern aft so the trails dissolve into the
        // water downstream instead of running off the frame edge. The
        // stern stays firm (fade floor 0.55) so the ribbons read bold at
        // the hull and only soften downstream, like the sample.
        float fade = 0.55 + 0.45 * smoothstep(1.0, 0.1, v);
        float border = smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.96, vUv.x)
                     * smoothstep(0.0, 0.02, vUv.y) * smoothstep(1.0, 0.98, vUv.y);

        float alpha = clamp(max(max(core, flecks * 0.8) * fade, churn * 0.95), 0.0, 1.0) * 0.97 * border;
        alpha *= uOpacity;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uFoamColor, alpha);
      }
    `
  });

  // --- World-space wake ribbon -------------------------------------------
  // The trail is a ring buffer of stern positions in WORLD space, advected
  // downstream with the current like the reference
  //   trail.unshift({ x: sternX, z: sternZ }); trail.pop();
  // `group` (the wake's parent) is never rotated by steering — the hull and
  // its banking live under `steering` — so these vertices are built directly
  // in world-aligned XZ. A turn leaves the ribbon hanging on the water behind
  // the stern (each row is where the stern actually was) instead of dragging
  // the whole trail around with the bow ("wake slides left/right").
  const WAKE_POINT_COUNT = 40;      // ring-buffer samples kept
  const WAKE_POINT_SPACING = 0.9;   // metres of flow between samples
  const WAKE_SEGMENTS = 16;         // rows rebuilt along the ribbon each frame
  const WAKE_HALF_WIDTH = 5.5;      // half of the shader quad's 11 m width
  const WAKE_LENGTH_CRUISE = 14.0;  // visible trail length at low throttle
  const WAKE_LENGTH_FULL = 34.0;    // visible trail length at full throttle
  const WAKE_FLOW_SPEED = 10.0;     // downstream drift (matches the run speed)
  const STERN_LOCAL_Z = -2.8 * VESSEL_SCALE; // stern hull point, vessel-local
  const BOW_LOCAL_Z = 2.9 * VESSEL_SCALE;    // bow tip, vessel-local
  const trail = [];                 // world-space { x, z }, newest first
  let trailResidual = 0;
  let lastSternX = basePosition.x;
  let lastSternZ = basePosition.z - STERN_LOCAL_Z;
  const wakePositions = new Float32Array((WAKE_SEGMENTS + 1) * 2 * 3);
  const wakeUvs = new Float32Array((WAKE_SEGMENTS + 1) * 2 * 2);
  const wakeIndices = [];
  for (let row = 0; row < WAKE_SEGMENTS; row += 1) {
    const a = row * 2;
    wakeIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  for (let row = 0; row <= WAKE_SEGMENTS; row += 1) {
    // Row 0 is the stern anchor (uv.y = 1 -> the shader's bright churn end);
    // each further row lies one step further downstream along the ribbon.
    const v = 1 - row / WAKE_SEGMENTS;
    wakeUvs[row * 4] = 0;
    wakeUvs[row * 4 + 1] = v;
    wakeUvs[row * 4 + 2] = 1;
    wakeUvs[row * 4 + 3] = v;
  }
  const wakeGeometry = new THREE.BufferGeometry();
  wakeGeometry.setIndex(wakeIndices);
  wakeGeometry.setAttribute('position', new THREE.BufferAttribute(wakePositions, 3));
  wakeGeometry.setAttribute('uv', new THREE.BufferAttribute(wakeUvs, 2));
  // Geometry metadata matching the old 11 x 24 m ribbon quad (size probes).
  wakeGeometry.width = 11;
  wakeGeometry.height = 24;
  const wake = new THREE.Mesh(wakeGeometry, foamMaterial);
  wake.position.set(0, 0, 0);
  wake.renderOrder = 2;
  wake.frustumCulled = false; // vertices move every frame; skip bounds culling
  group.add(wake);

  // Rebuild the ribbon vertices from the world-space trail. `sternX/sternZ`
  // is the current stern position in world space, `flowSpeed` the downstream
  // drift of the water, `visibleLength` how far aft the trail is drawn.
  function rebuildWake(sternX, sternZ, visibleLength, halfWidth) {
    const count = trail.length;
    // Cumulative polyline: P0 = current stern, P1.. = trail samples.
    const polyX = [sternX];
    const polyZ = [sternZ];
    const cum = [0];
    let prevX = sternX;
    let prevZ = sternZ;
    for (let i = 0; i < count; i += 1) {
      const point = trail[i];
      const step = Math.hypot(point.x - prevX, point.z - prevZ);
      cum.push(cum[i] + step);
      polyX.push(point.x);
      polyZ.push(point.z);
      prevX = point.x;
      prevZ = point.z;
    }
    const total = cum[cum.length - 1];
    // Direction to extrapolate beyond the oldest sample (or straight
    // downstream when the trail is empty), so the ribbon always reads full
    // length and streams aft.
    let dirX = 0;
    let dirZ = 1;
    if (count >= 2) {
      const dx = polyX[count] - polyX[count - 1];
      const dz = polyZ[count] - polyZ[count - 1];
      const len = Math.hypot(dx, dz);
      if (len > 1e-5) { dirX = dx / len; dirZ = dz / len; }
    } else if (count === 1) {
      const dx = polyX[1] - polyX[0];
      const dz = polyZ[1] - polyZ[0];
      const len = Math.hypot(dx, dz);
      if (len > 1e-5) { dirX = dx / len; dirZ = dz / len; }
    }
    const gx = group.position.x;
    const gz = group.position.z;
    let seg = 0;
    for (let row = 0; row <= WAKE_SEGMENTS; row += 1) {
      const target = (row / WAKE_SEGMENTS) * visibleLength;
      let px;
      let pz;
      if (count === 0 || target >= total) {
        const baseIdx = count === 0 ? 0 : count;
        const over = target - (count === 0 ? 0 : total);
        px = polyX[baseIdx] + dirX * over;
        pz = polyZ[baseIdx] + dirZ * over;
      } else {
        while (seg < count && cum[seg + 1] < target) seg += 1;
        const span = cum[seg + 1] - cum[seg];
        const frac = span > 1e-6 ? (target - cum[seg]) / span : 0;
        px = polyX[seg] + (polyX[seg + 1] - polyX[seg]) * frac;
        pz = polyZ[seg] + (polyZ[seg + 1] - polyZ[seg]) * frac;
      }
      // Group-local = world minus the (unrotated) group anchor.
      const lx = px - gx;
      const lz = pz - gz;
      wakePositions[row * 6] = lx - halfWidth;
      wakePositions[row * 6 + 1] = 0.05;
      wakePositions[row * 6 + 2] = lz;
      wakePositions[row * 6 + 3] = lx + halfWidth;
      wakePositions[row * 6 + 4] = 0.05;
      wakePositions[row * 6 + 5] = lz;
    }
    wakeGeometry.attributes.position.needsUpdate = true;
  }

  // Bow foam collar: a tight, high-contrast splash patch that flares with speed.
  const bowFoamMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uStrength: { value: 0.4 },
      uFoamColor: { value: new THREE.Color(0xf4fbff) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      uniform vec3 uFoamColor;
      varying vec2 vUv;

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

      void main() {
        vec2 centered = vUv - 0.5;
        float radius = length(centered * vec2(1.15, 1.0)) * 2.0;

        // Lumpy edge so the collar is not a perfect ring.
        float wobble = valueNoise(vUv * 9.0 + vec2(uTime * 1.4, -uTime * 2.2));
        float edge = 0.62 + wobble * 0.22;
        float ring = smoothstep(edge, edge - 0.3, radius)
                   * smoothstep(0.05, 0.3, radius);

        float churn = valueNoise(vUv * 14.0 + vec2(-uTime * 2.0, uTime * 1.1));
        float alpha = ring * smoothstep(0.35, 0.6, churn) * uStrength;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uFoamColor, clamp(alpha, 0.0, 1.0));
      }
    `
  });
  const bowFoamGeometry = new THREE.PlaneGeometry(2.4, 2.0, 1, 1);
  const bowFoam = new THREE.Mesh(bowFoamGeometry, bowFoamMaterial);
  bowFoam.rotation.x = -Math.PI / 2;
  bowFoam.renderOrder = 2;
  group.add(bowFoam);

  // Bow spray: a wider V-shaped bow wave that only shows up at speed, so
  // pressing Up carves two white arms off the bow that idle throttle lacks.
  // Built in world-aligned XZ under the unrotated group; `uStrength` scales
  // the whole effect with throttle.
  const bowSprayMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uStrength: { value: 0 },
      uFoamColor: { value: new THREE.Color(0xf4fbff) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      uniform vec3 uFoamColor;
      varying vec2 vUv;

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

      void main() {
        // Plane is 12 x 12 centred on the bow; rotation.x = -90deg maps
        // uv.y = 0.5 to the bow apex and t > 0 aft along the hull.
        float u = (vUv.x - 0.5) * 12.0;
        float t = (0.5 - vUv.y) * 12.0;
        if (t < 0.0) discard;
        float w = clamp(t / 6.0, 0.0, 1.0);
        // Two arms opening outward from the bow apex into a V.
        float spread = 0.5 + w * 4.40;
        float halfW = 0.42 + w * 0.30;
        float dist = min(abs(u - spread), abs(u + spread));
        float arm = smoothstep(halfW, halfW * 0.40, dist);
        float fleck = valueNoise(vec2(u * 1.7 + uTime * 1.6, t * 2.4 - uTime * 6.0));
        float churn = smoothstep(0.30, 0.62, fleck);
        float fade = (1.0 - w) * smoothstep(0.0, 0.5, t);
        float alpha = arm * (0.5 + 0.5 * churn) * fade * uStrength;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uFoamColor, clamp(alpha, 0.0, 1.0));
      }
    `
  });
  const bowSprayGeometry = new THREE.PlaneGeometry(12, 12, 1, 1);
  const bowSpray = new THREE.Mesh(bowSprayGeometry, bowSprayMaterial);
  bowSpray.rotation.x = -Math.PI / 2;
  bowSpray.renderOrder = 2;
  bowSpray.visible = false;
  group.add(bowSpray);

  // Expanding stern rings for a chunky cartoon wake pulse. World-space on
  // the water: each ring remembers where it was spawned and drifts downstream
  // with the current instead of riding the steering rotation.
  const ringGeometry = new THREE.RingGeometry(0.55, 0.85, 24);
  const rings = [];
  const ringCount = 5;
  for (let i = 0; i < ringCount; i += 1) {
    const ringMaterial = new THREE.MeshBasicMaterial({
      color: 0xf4fbff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(ringGeometry, ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 2;
    ring.visible = false;
    group.add(ring);
    rings.push({ mesh: ring, material: ringMaterial, age: -1, worldX: 0, worldZ: 0 });
  }

  // --- Stage 1 response state ------------------------------------------------
  let smoothSpeed = 0;
  let smoothTurn = 0;
  let wakeSpawnAccumulator = 0;
  let lastTime = 0;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  // Prime the ribbon once so frame one already carries a straight trail.
  rebuildWake(lastSternX, lastSternZ, WAKE_LENGTH_CRUISE, WAKE_HALF_WIDTH * 0.82);

  return {
    group,
    /**
     * Animate the vessel.
     *
     * @param {number} elapsedSeconds monotonic scene time
     * @param {object} [controls] optional `{ speed, turn }`, each roughly
     *   -1..1. Omit it (Stage 0b behaviour) for idle bobbing only.
     */
    update(elapsedSeconds, controls) {
      const t = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
      const speed = controls && Number.isFinite(controls.speed)
        ? clamp(controls.speed, -1, 1)
        : 0;
      const turn = controls && Number.isFinite(controls.turn)
        ? clamp(controls.turn, -1, 1)
        : 0;

      // Ease toward the commanded response so steering feels weighty.
      smoothSpeed += (speed - smoothSpeed) * 0.06;
      smoothTurn += (turn - smoothTurn) * 0.1;

      const motion = Math.abs(smoothSpeed);
      const delta = Math.min(0.1, Math.max(0, t - lastTime));
      lastTime = t;

      // Bobbing, exaggerated slightly with speed. The bob lives on the
      // steering group so the water-surface effects under `group` stay at
      // waterline height.
      const bob = Math.sin(t * 2.2) * (0.05 + motion * 0.05);
      steering.position.y = bob;

      // Steering response: bank into the turn, yaw, and lift the bow.
      // The vessel rides a half-turn base (bow up-screen), so the turn
      // contributions are negated to keep the lean direction correct.
      // Applied to `steering`, NOT `group`: the wake/foam/rings parented to
      // the unrotated group stay world-aligned on the water.
      const heel = smoothTurn * (0.16 + motion * 0.22);
      const yaw = (options.rotationY ?? Math.PI) - smoothTurn * (0.12 + motion * 0.3);
      const pitch = smoothSpeed * 0.05 + Math.sin(t * 1.7) * 0.015;
      steering.rotation.z = heel;
      steering.rotation.y = yaw;
      steering.rotation.x = pitch;

      // Pennant streams with throttle: uWind = smoothed speed (0..1).
      flagMaterial.uniforms.uTime.value = t;
      flagMaterial.uniforms.uWind.value = motion;

      // --- World-space stern wake ------------------------------------------
      // The stern hull point rotated by the steering yaw gives the stern's
      // world anchor; the trail is a ring buffer of these anchors, with old
      // samples advected downstream at the flow speed (the course scrolls
      // past a stationary ship, so the water is what moves).
      const sternX = group.position.x + Math.sin(yaw) * STERN_LOCAL_Z;
      const sternZ = group.position.z + Math.cos(yaw) * STERN_LOCAL_Z;
      // Teleport guard (run restart snaps group.position.x back to 0):
      // drop the stale trail instead of stretching it across the channel.
      if (Math.hypot(sternX - lastSternX, sternZ - lastSternZ) > 8) {
        trail.length = 0;
        trailResidual = 0;
      }
      lastSternX = sternX;
      lastSternZ = sternZ;

      const flowSpeed = WAKE_FLOW_SPEED * (0.5 + 0.5 * motion);
      for (let i = 0; i < trail.length; i += 1) {
        trail[i].z += flowSpeed * delta;
      }
      trailResidual += flowSpeed * delta;
      while (trailResidual >= WAKE_POINT_SPACING) {
        trailResidual -= WAKE_POINT_SPACING;
        trail.unshift({ x: sternX, z: sternZ });
        if (trail.length > WAKE_POINT_COUNT) trail.pop();
      }

      // Speed-sensation scaling (playtest note 5): holding Up lengthens the
      // trail by ~2.4x, widens it ~1.5x and raises its opacity from 0.5 to 1.
      const visibleLength = WAKE_LENGTH_CRUISE
        + motion * (WAKE_LENGTH_FULL - WAKE_LENGTH_CRUISE);
      const halfWidth = WAKE_HALF_WIDTH * (0.82 + motion * 0.4);
      foamMaterial.uniforms.uTime.value = t;
      foamMaterial.uniforms.uOpacity.value = clamp(0.5 + motion * 0.5, 0, 1);
      rebuildWake(sternX, sternZ, visibleLength, halfWidth);

      // Bow foam collar and bow spray follow the yawed bow point on the
      // water plane (world-aligned, so they never tilt with the hull).
      const bowX = group.position.x + Math.sin(yaw) * BOW_LOCAL_Z;
      const bowZ = group.position.z + Math.cos(yaw) * BOW_LOCAL_Z;
      bowFoamMaterial.uniforms.uTime.value = t;
      bowFoamMaterial.uniforms.uStrength.value = 0.4 + motion * 0.6;
      bowFoam.position.set(bowX - group.position.x, 0.055, bowZ - group.position.z);
      bowFoam.scale.setScalar(0.7 + motion * 1.25);

      const sprayStrength = clamp((motion - 0.45) / 0.55, 0, 1);
      bowSpray.visible = sprayStrength > 0.02;
      bowSprayMaterial.uniforms.uTime.value = t;
      bowSprayMaterial.uniforms.uStrength.value = sprayStrength * 0.9;
      bowSpray.position.set(bowX - group.position.x, 0.06, bowZ - group.position.z);
      bowSpray.scale.setScalar(0.55 + motion * 0.95);

      // Stern rings spawn at the stern in WORLD space and drift downstream
      // with the current while expanding.
      wakeSpawnAccumulator += delta * (0.4 + motion * 2.4);
      if (wakeSpawnAccumulator >= 1) {
        wakeSpawnAccumulator = 0;
        const free = rings.find((ring) => ring.age < 0);
        if (free) {
          free.age = 0;
          free.mesh.visible = true;
          free.worldX = sternX;
          free.worldZ = sternZ;
        }
      }
      for (const ring of rings) {
        if (ring.age < 0) continue;
        ring.age += delta;
        const life = 1.4;
        if (ring.age >= life) {
          ring.age = -1;
          ring.mesh.visible = false;
          ring.material.opacity = 0;
          continue;
        }
        ring.worldZ += flowSpeed * delta;
        const progress = ring.age / life;
        const scale = 0.6 + progress * (1.2 + motion * 2.6);
        ring.mesh.scale.set(scale, scale, 1);
        ring.mesh.position.set(
          ring.worldX - group.position.x,
          0.04,
          ring.worldZ - group.position.z
        );
        ring.material.opacity = (1 - progress) * (0.35 + motion * 0.55);
      }
    },
    dispose() {
      hullGeometry.dispose();
      deckGeometry.dispose();
      railGeometry.dispose();
      cabinGeometry.dispose();
      roofGeometry.dispose();
      stackGeometry.dispose();
      stackCapGeometry.dispose();
      mastGeometry.dispose();
      facePatchGeometry.dispose();
      eyeGeometry.dispose();
      mouthGeometry.dispose();
      cheekGeometry.dispose();
      flagGeometry.dispose();
      postGeometry.dispose();
      wakeGeometry.dispose();
      bowFoamGeometry.dispose();
      bowSprayGeometry.dispose();
      ringGeometry.dispose();
      hullMaterial.dispose();
      deckMaterial.dispose();
      cabinMaterial.dispose();
      trimMaterial.dispose();
      accentMaterial.dispose();
      flagMaterial.dispose();
      facePatchMaterial.dispose();
      eyeMaterial.dispose();
      cheekMaterial.dispose();
      outlineMaterial.dispose();
      foamMaterial.dispose();
      bowFoamMaterial.dispose();
      bowSprayMaterial.dispose();
      for (const ring of rings) {
        ring.material.dispose();
      }
    }
  };
}

export default createShip;