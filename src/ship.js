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
  // and wake trails streaming down-frame, exactly like the sample.
  group.rotation.y = options.rotationY ?? Math.PI;

  // --- Visual boat scale ---------------------------------------------------
  // The sample's boat reads at ~10-12% of frame height; the hull built at
  // 1:1 metres read too small. Iteration 4 grows the visual container
  // again (1.35 -> 2.2): the sample boat reads clearly prominent (~2x the
  // previous on-screen size). Hitbox and control response live in
  // app.js/world space and are untouched; the wake stays in world units.
  const VESSEL_SCALE = options.vesselScale ?? 2.2;
  const vessel = new THREE.Group();
  vessel.name = 'vessel';
  vessel.scale.setScalar(VESSEL_SCALE);
  group.add(vessel);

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
  const flagMaterial = new THREE.MeshBasicMaterial({
    color: options.flagColor ?? 0xe2483d,
    side: THREE.DoubleSide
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
  const flagGeometry = new THREE.PlaneGeometry(1.0, 0.4, 8, 1);
  // Move the geometry so the pennant's luffing edge sits at the mesh origin,
  // letting rotation.y flutter it around the mast attachment point.
  flagGeometry.translate(0.5, 0, 0);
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
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uFoamColor, alpha);
      }
    `
  });

  // Steering-aware ribbon: instead of a static quad pinned to the hull, a
  // position-history buffer (sampled every 0.095 s, newest first, the
  // reference `o.unshift(o.pop()); o[0].set(l, c, 0)` shape) records where
  // the stern has been. The trail is a segment strip rebuilt each frame
  // from that history, so it bends with steering: the stern end stays
  // anchored at the hull while each further row eases toward the older
  // samples, hanging in the water the stern previously crossed — the
  // ribbon curves through turns and straightens out when the turn is
  // released.
  const WAKE_HISTORY_SAMPLES = 8;
  const WAKE_HISTORY_INTERVAL = 0.095; // seconds between history samples
  const WAKE_SEGMENTS = 10;
  const WAKE_LENGTH_METERS = 24.0; // world-space trail length (matches quad)
  // History entries hold the stern's lateral position in the ship group's
  // local frame (group.position.x, the frame app.js steers in). The buffer
  // is seeded flat behind the stern so frame one renders a straight trail.
  const wakeHistory = [];
  for (let i = 0; i < WAKE_HISTORY_SAMPLES; i += 1) {
    wakeHistory.push({ x: 0 });
  }
  let wakeHistoryAccumulator = 0;
  // Segment strip: (WAKE_SEGMENTS + 1) rows of 2 vertices, built in the
  // mesh's local space (rotation.x = -90deg maps local +y to world -z and
  // keeps local x as world x). The foam fragment shader keys its bright
  // stern churn to v = 1.0 - uv.y ~ 0.015, i.e. uv.y ~ 1, so row 0 carries
  // uv.y = 1 and MUST sit at the stern anchor (local -y, the hull end):
  // row 0 is the newest history sample, pinned at the ship, while the
  // further rows stream aft toward the far end (local +y). This is the
  // original static quad's convention (uv.y=1 edge = stern churn).
  // (R3 bugfix: the ribbon rebuild had placed row 0 at local +y — the FAR
  // end — inverting the trail against the shader, so the bright churn sat
  // downstream, the border fade landed on the hull, and the frame showed no
  // foam at the stern.)
  const wakePositions = new Float32Array((WAKE_SEGMENTS + 1) * 2 * 3);
  const wakeUvs = new Float32Array((WAKE_SEGMENTS + 1) * 2 * 2);
  const wakeIndices = [];
  for (let row = 0; row < WAKE_SEGMENTS; row += 1) {
    const a = row * 2;
    wakeIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  for (let row = 0; row <= WAKE_SEGMENTS; row += 1) {
    const v = 1 - row / WAKE_SEGMENTS; // 1 at the stern row, 0 at the far end
    const y = (0.5 - v) * WAKE_LENGTH_METERS; // local y: -12 at stern, +12 far
    wakeUvs[row * 4] = 0;
    wakeUvs[row * 4 + 1] = v;
    wakeUvs[row * 4 + 2] = 1;
    wakeUvs[row * 4 + 3] = v;
    wakePositions[row * 6] = -5.5;
    wakePositions[row * 6 + 1] = y;
    wakePositions[row * 6 + 2] = 0;
    wakePositions[row * 6 + 3] = 5.5;
    wakePositions[row * 6 + 4] = y;
    wakePositions[row * 6 + 5] = 0;
  }
  const wakeGeometry = new THREE.BufferGeometry();
  wakeGeometry.setIndex(wakeIndices);
  wakeGeometry.setAttribute('position', new THREE.BufferAttribute(wakePositions, 3));
  wakeGeometry.setAttribute('uv', new THREE.BufferAttribute(wakeUvs, 2));
  const wake = new THREE.Mesh(wakeGeometry, foamMaterial);
  wake.rotation.x = -Math.PI / 2;
  wake.position.set(0, 0.05, -8.4);
  wake.renderOrder = 2;
  wake.frustumCulled = false; // vertices move every frame; skip bounds culling
  group.add(wake);

  // Bow foam collar: a tight, high-contrast splash patch that flares with speed.
  const bowFoamMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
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
        float alpha = ring * smoothstep(0.35, 0.6, churn);
        gl_FragColor = vec4(uFoamColor, alpha);
      }
    `
  });
  const bowFoamGeometry = new THREE.PlaneGeometry(2.4, 2.0, 1, 1);
  const bowFoam = new THREE.Mesh(bowFoamGeometry, bowFoamMaterial);
  bowFoam.rotation.x = -Math.PI / 2;
  bowFoam.position.set(0, 0.055, 2.9);
  bowFoam.renderOrder = 2;
  group.add(bowFoam);

  // Expanding stern rings for a chunky cartoon wake pulse.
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
    ring.position.set(0, 0.04, -3.1);
    ring.renderOrder = 2;
    ring.visible = false;
    group.add(ring);
    rings.push({ mesh: ring, material: ringMaterial, age: -1 });
  }

  // --- Stage 1 response state ------------------------------------------------
  let smoothSpeed = 0;
  let smoothTurn = 0;
  let wakeSpawnAccumulator = 0;
  let lastTime = 0;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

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

      // Bobbing, exaggerated slightly with speed.
      const bob = Math.sin(t * 2.2) * (0.05 + motion * 0.05);
      group.position.y = basePosition.y + bob;

      // Steering response: bank into the turn, yaw, and lift the bow.
      // The vessel rides a half-turn base (bow up-screen), so the turn
      // contributions are negated to keep the lean direction correct.
      const heel = smoothTurn * (0.16 + motion * 0.22);
      const yaw = (options.rotationY ?? Math.PI) - smoothTurn * (0.12 + motion * 0.3);
      const pitch = smoothSpeed * 0.05 + Math.sin(t * 1.7) * 0.015;
      group.rotation.z = heel;
      group.rotation.y = yaw;
      group.rotation.x = pitch;

      // Pennant flutter, stronger with speed.
      const flagWave = Math.sin(t * (6 + motion * 6)) * (0.1 + motion * 0.16);
      flag.rotation.y = flagWave;

      // Wake trail: longer and more opaque at speed.
      foamMaterial.uniforms.uTime.value = t;
      bowFoamMaterial.uniforms.uTime.value = t;
      bowFoam.scale.setScalar(0.75 + motion * 0.8);

      // Stern rings spawn periodically and drift aft while expanding.
      const delta = Math.min(0.1, Math.max(0, t - lastTime));
      lastTime = t;

      // --- Position-history ribbon (issue #5) -----------------------------
      // Sample the stern's lateral position into the history buffer every
      // 0.095 s (newest entry first, like the reference
      // `o.unshift(o.pop()); o[0].set(l, c, 0)`). The trail strip is then
      // rebuilt from the history: the stern row stays anchored at the hull
      // while each further row eases toward progressively older samples,
      // so the ribbon hangs in the water the stern previously crossed —
      // it bends through steering and straightens out when the turn is
      // released.
      wakeHistoryAccumulator += delta;
      if (wakeHistoryAccumulator >= WAKE_HISTORY_INTERVAL) {
        wakeHistoryAccumulator -= WAKE_HISTORY_INTERVAL;
        wakeHistory.unshift(wakeHistory.pop());
        wakeHistory[0].x = group.position.x;
      }
      // World-space length grows with speed like the old quad's scale.z.
      const wakeLength = WAKE_LENGTH_METERS * (0.9 + motion * 0.5);
      // Rebuild the segment strip in the mesh's local frame. The mesh is a
      // child of the ship group, so local x is the group's steering frame:
      // a row's offset is the lateral gap between the current stern and
      // the history sample it eases toward, scaled by how far down the
      // trail the row sits (the stern row stays pinned at 0).
      for (let row = 0; row <= WAKE_SEGMENTS; row += 1) {
        const frac = row / WAKE_SEGMENTS; // 0 at the stern row (hull end), 1 at the far end
        // Ease across the history buffer: older samples sit further down.
        const histPos = frac * (wakeHistory.length - 1);
        const histIdx = Math.min(wakeHistory.length - 2, Math.floor(histPos));
        const histFrac = histPos - histIdx;
        const sampleX = wakeHistory[histIdx].x
          + (wakeHistory[histIdx + 1].x - wakeHistory[histIdx].x) * histFrac;
        // Lateral offset of this row: history lag, fading in from the
        // anchored stern end, clamped so the ribbon stays over the water.
        const localX = clamp((sampleX - group.position.x) * 1.6 * frac, -4.5, 4.5);
        // Along-trail extent: the stern row (row 0) sits at local -y (the
        // hull anchor, group z -3.2) and the far end streams to local +y;
        // rotation.x = -90deg maps local +y to world -z (down-frame aft).
        const y = (frac - 0.5) * wakeLength;
        wakePositions[row * 6] = localX - 5.5;
        wakePositions[row * 6 + 1] = y;
        wakePositions[row * 6 + 3] = localX + 5.5;
        wakePositions[row * 6 + 4] = y;
      }
      wakeGeometry.attributes.position.needsUpdate = true;
      // Centre the strip so its stern row (local +wakeLength/2) sits at
      // the old quad's stern anchor (group z -3.2) and the far end streams
      // down-frame; rotation.x = -90deg maps local +y to world -z.
      wake.position.set(0, 0.05, -3.2 - wakeLength / 2);
      wakeSpawnAccumulator += delta * (0.4 + motion * 2.4);
      if (wakeSpawnAccumulator >= 1) {
        wakeSpawnAccumulator = 0;
        const free = rings.find((ring) => ring.age < 0);
        if (free) {
          free.age = 0;
          free.mesh.visible = true;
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
        const progress = ring.age / life;
        const scale = 0.6 + progress * (1.4 + motion * 1.6);
        ring.mesh.scale.set(scale, scale, 1);
        ring.mesh.position.z = -3.1 - progress * 2.2;
        ring.material.opacity = (1 - progress) * (0.4 + motion * 0.45);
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
      for (const ring of rings) {
        ring.material.dispose();
      }
    }
  };
}

export default createShip;