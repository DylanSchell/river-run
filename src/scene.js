/**
 * Stage 1 scene adapter.
 *
 * It owns renderer/camera setup only. `water.createWater()` and
 * `ship.createShip()` are replaceable seams for Stage 1 graphics work.
 * The vendored Three.js namespace is supplied by the browser entry point so
 * this module stays simple to read and test with a stubbed THREE object.
 *
 * Stage 1 keeps the Stage 0b public surface (`scene`, `camera`, `renderer`,
 * `resize`, `dispose`) and adds one optional convenience that existing
 * callers can ignore: `setFollowTarget(object3D)` — the camera keeps its
 * fixed top-down orientation but eases its centre toward a moving target
 * (the ship) when `update()` is called each frame.
 */
export function createScene(THREE, options = {}) {
  const canvas = options.canvas || document.querySelector('#scene');
  if (!canvas) {
    throw new Error('Scene requires a canvas element');
  }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  // Iteration 9: LONG-LENS PERSPECTIVE camera with a steep ~55 degree tilt.
  // The sample's river tapers SHARPLY toward a vanishing point (one-point
  // perspective: the channel is markedly narrower at the top of frame than
  // at the bottom, bank edges converge, objects high in frame are smaller).
  // A top-down view cannot produce that taper — the convergence strength is
  // set by how oblique the view plane is to the ground, so the tilt is
  // pushed to 55 deg off vertical while the FOV stays long (22 deg) to keep
  // the ribbon readable and the far bank from looming. The direction gate
  // (terrain top, wake bottom, bow up-screen) is re-verified by projection
  // math and captures at both aspects.
  const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 600);

  // Framing: at 22 deg vertical FOV a ~250 m distance gives ~97 m of view
  // height at 1280x800; the steeper tilt compresses the far channel more
  // than it costs in width, so the visible width stays close to iteration
  // 8's sample-matched ~133 m. Iteration 9: distance grew 235 -> 250 so the
  // longer 55 deg tilt still frames the same world width.
  const followFactor = options.followFactor ?? 0.08;
  const cameraDistance = options.cameraDistance ?? 250;

  // Top-down rig with a STRONG PERSPECTIVE TILT (iteration 9): 55 degrees
  // off vertical — steep enough that the channel visibly tapers toward the
  // top of frame like the sample. The camera sits downstream (+z) of its
  // look target so the view leans down-frame; the direction gate is
  // preserved and re-verified.
  const cameraPivot = new THREE.Group();
  cameraPivot.name = 'camera-rig';
  const tiltRad = (55 * Math.PI) / 180;
  camera.position.set(0, cameraDistance * Math.cos(tiltRad), cameraDistance * Math.sin(tiltRad));
  camera.lookAt(0, 0, 0);
  cameraPivot.add(camera);
  scene.add(cameraPivot);

  // The ship rides at world z = -6 and the follow camera eases onto it, so
  // bias the default centre downstream: the sample shows open water ahead of
  // the boat and only a short trail behind it. Iteration 9: the bias grew
  // to -24 so the boat sits LOWER in frame and the channel recedes over a
  // longer stretch toward the top — that long recession is what produces
  // the sample's sharp taper (a boat centred in frame has little channel
  // ahead of it to converge).
  const defaultCenter = new THREE.Vector3(0, 0, -24);
  cameraPivot.position.set(defaultCenter.x, 0, defaultCenter.z);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0xeef3f8, 1);

  // Manual fog is handled per-material: the orthographic top-down camera
  // sits far above the scene, so scene.fog (camera-distance based) would
  // wash everything out. The water shader fades gently with depth instead.

  // Bright, soft fill from a warm white sky over a warm pale ground, plus a
  // stronger warm key light: iteration 4 warms both so the snow reads warm
  // white with soft warm shadows like the sample (previous cool fill made
  // the banks read flat and icy).
  const ambient = new THREE.HemisphereLight(0xfffaf0, 0xe8ddca, 2.2);
  scene.add(ambient);

  const sun = new THREE.DirectionalLight(0xffedda, 2.9);
  sun.position.set(-30, 42, 18);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  // The shadow camera is anchored on the camera rig each frame so the
  // ortho shadow frustum always covers the visible window as the course
  // scrolls (the rig is the only thing that moves with the run).
  sun.shadow.camera.left = -75;
  sun.shadow.camera.right = 75;
  sun.shadow.camera.top = 75;
  sun.shadow.camera.bottom = -75;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 220;
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  // A very soft warm rim keeps ship/bank separation without darkening mood.
  const rim = new THREE.DirectionalLight(0xeaf3ff, 0.3);
  rim.position.set(10, 8, -14);
  scene.add(rim);

  let followTarget = null;
  const followCenter = defaultCenter.clone();

  function updateProjection() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
  }

  updateProjection();

  window.addEventListener('resize', updateProjection, { passive: true });

  return {
    scene,
    camera,
    renderer,
    resize: updateProjection,
    /**
     * Point the top-down camera rig at an Object3D. The camera keeps its
     * orientation; only its centre eases toward the target each frame via
     * `update()`. Passing `null` returns to the default framing.
     */
    setFollowTarget(object3D) {
      followTarget = object3D || null;
    },
    /**
     * Ease the camera centre toward the follow target. Call once per frame
     * from the render loop.
     */
    update() {
      const target = followTarget
        ? followTarget.position
        : defaultCenter;
      followCenter.x += (target.x - followCenter.x) * followFactor;
      followCenter.z += (target.z - followCenter.z) * followFactor;
      cameraPivot.position.set(followCenter.x, 0, followCenter.z);
      // Keep the sun and its shadow frustum locked to the visible window.
      sun.position.set(followCenter.x - 30, 42, followCenter.z + 18);
      sun.target.position.set(followCenter.x, 0, followCenter.z);
      sun.target.updateMatrixWorld();
    },
    dispose() {
      window.removeEventListener('resize', updateProjection);
      renderer.dispose();
    }
  };
}

export default createScene;