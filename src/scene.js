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
  renderer.setClearColor(0x9fd9ef, 1);

  scene.fog = new THREE.Fog(0x9fd9ef, 40, 110);

  // Soft sky/ground bounce plus a warm key light: enough shading contrast for
  // the cartoon hull facets while keeping the water colors bright.
  const ambient = new THREE.HemisphereLight(0xeaf9ff, 0x2e5d52, 1.9);
  scene.add(ambient);

  const sun = new THREE.DirectionalLight(0xfff2d9, 2.4);
  sun.position.set(-9, 20, 7);
  scene.add(sun);

  // A cool rim light from behind adds separation between ship and water.
  const rim = new THREE.DirectionalLight(0x9fd4ff, 0.55);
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