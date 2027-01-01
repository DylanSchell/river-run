/**
 * Flat-water placeholder for Stage 0b.
 *
 * Stage 1 may replace the material or geometry here without changing the
 * public `createWater(THREE, options)` seam used by the scene.
 */
export function createWater(THREE, options = {}) {
  const width = options.width || 80;
  const depth = options.depth || 240;
  const geometry = new THREE.PlaneGeometry(width, depth, 1, 1);
  const material = new THREE.MeshStandardMaterial({
    color: options.color ?? 0x1689c7,
    roughness: options.roughness ?? 0.28,
    metalness: options.metalness ?? 0.08
  });
  const mesh = new THREE.Mesh(geometry, material);

  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, 0, -80);
  mesh.name = 'flat-water-placeholder';
  mesh.userData.stage = '0b';

  return {
    mesh,
    update(_elapsedSeconds) {
      // Flat water intentionally has no Stage 0b animation.
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    }
  };
}

export default createWater;
