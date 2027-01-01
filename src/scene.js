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
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 180);

  const viewHeight = options.viewHeight ?? 26;
  const followFactor = options.followFactor ?? 0.08;

  // Top-down rig: a pivot carries the camera so the look direction stays
  // fixed while the centre eases toward the follow target.
  const cameraPivot = new THREE.Group();
  cameraPivot.name = 'camera-rig';
  camera.position.set(0, 26, 2);
  camera.lookAt(0, 0, 0);
  cameraPivot.add(camera);
  scene.add(cameraPivot);

  // Default centre matches the Stage 0b framing (looking down at the ship).
  const defaultCenter = new THREE.Vector3(0, 0, -2);
  cameraPivot.position.set(defaultCenter.x, 0, defaultCenter.z);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0xe9f6fb, 1);

  // Bright high-key sky fog: pale, almost-white blue with no dark navy, so
  // distant water and banks melt into a bright snowy horizon.
  scene.fog = new THREE.Fog(0xe9f6fb, 40, 110);

  // Bright, soft fill from a near-white sky over a warm pale ground, plus a
  // stronger warm key light: high-key cartoon lighting with gentle shading.
  const ambient = new THREE.HemisphereLight(0xfdfefe, 0xd8e6ea, 2.6);
  scene.add(ambient);

  const sun = new THREE.DirectionalLight(0xfff6e8, 2.8);
  sun.position.set(-9, 20, 7);
  scene.add(sun);

  // A very soft cool rim keeps ship/bank separation without darkening mood.
  const rim = new THREE.DirectionalLight(0xdcefff, 0.4);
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
    },
    dispose() {
      window.removeEventListener('resize', updateProjection);
      renderer.dispose();
    }
  };
}

export default createScene;