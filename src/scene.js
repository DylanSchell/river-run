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
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 400);

  // Sample-matched framing: the sample's channel (24 m wide) reads as
  // ~18% of a 680x380 frame, which pins the visible world width at ~133 m
  // and the view height at ~75 m at this aspect. Only the view height
  // changes — course plan geometry and collision are untouched. (The
  // camera pitch and the ship's fixed z were tuned earlier.)
  const viewHeight = options.viewHeight ?? 75;
  const followFactor = options.followFactor ?? 0.08;

  // Top-down rig with a STRONGER TILT (iteration 6): the sample camera has
  // a clearly angled view with visible depth/parallax (tree sides and cast
  // shadows read). Orthographic projection is kept (framing/collision
  // unaffected); the camera sits downstream (+z) of its look target so the
  // view leans down-frame. TILT_OFFSET 50 over 120 m height ≈ 22.6° — the
  // ribbon stays fully readable and the direction gate (terrain top, wake
  // bottom, bow up-screen) is preserved; verified by projection math and
  // captures.
  const cameraPivot = new THREE.Group();
  cameraPivot.name = 'camera-rig';
  const TILT_OFFSET = 50; // metres of downstream offset over 120 m height (~22.6 deg)
  camera.position.set(0, 120, TILT_OFFSET);
  camera.lookAt(0, 0, 0);
  cameraPivot.add(camera);
  scene.add(cameraPivot);

  // The ship rides at world z = -6 and the follow camera eases onto it, so
  // bias the default centre downstream: the sample shows open water ahead of
  // the boat and only a short trail behind it.
  const defaultCenter = new THREE.Vector3(0, 0, -16);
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
    camera.left = -(viewHeight * aspect) / 2;
    camera.right = (viewHeight * aspect) / 2;
    camera.top = viewHeight / 2;
    camera.bottom = -viewHeight / 2;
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