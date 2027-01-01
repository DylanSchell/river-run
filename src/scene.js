/**
 * Stage 0b scene adapter.
 *
 * It owns renderer/camera setup only. `water.createWater()` and
 * `ship.createShip()` are replaceable seams for Stage 1 graphics work.
 * The vendored Three.js namespace is supplied by the browser entry point so
 * this module stays simple to read and test with a stubbed THREE object.
 */
export function createScene(THREE, options = {}) {
  const canvas = options.canvas || document.querySelector('#scene');
  if (!canvas) {
    throw new Error('Scene requires a canvas element');
  }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 180);
  camera.position.set(0, 24, 0);
  camera.lookAt(0, 0, -8);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x9fd9ef, 1);

  scene.fog = new THREE.Fog(0x9fd9ef, 35, 100);

  const ambient = new THREE.HemisphereLight(0xdff7ff, 0x244d63, 2.1);
  scene.add(ambient);

  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-8, 18, 8);
  scene.add(sun);

  function resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;
    const viewHeight = 24;
    camera.left = -(viewHeight * aspect) / 2;
    camera.right = (viewHeight * aspect) / 2;
    camera.top = viewHeight / 2;
    camera.bottom = -viewHeight / 2;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
  }

  resize();

  window.addEventListener('resize', resize, { passive: true });

  return {
    scene,
    camera,
    renderer,
    resize,
    dispose() {
      window.removeEventListener('resize', resize);
      renderer.dispose();
    }
  };
}

export default createScene;
