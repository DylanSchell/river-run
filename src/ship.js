/**
 * Visually usable placeholder ship for Stage 0b.
 *
 * The group is intentionally built from primitive geometry so the scene is
 * legible before Stage 1 introduces a produced vessel asset.
 */
export function createShip(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'placeholder-ship';
  group.userData.stage = '0b';

  const hullMaterial = new THREE.MeshStandardMaterial({
    color: options.hullColor ?? 0xf4f1e8,
    roughness: 0.45,
    metalness: 0.05
  });
  const deckMaterial = new THREE.MeshStandardMaterial({
    color: options.deckColor ?? 0xd84b35,
    roughness: 0.55,
    metalness: 0.02
  });
  const cabinMaterial = new THREE.MeshStandardMaterial({
    color: options.cabinColor ?? 0x20384a,
    roughness: 0.25,
    metalness: 0.2
  });

  const hullGeometry = new THREE.ConeGeometry(1.25, 5.4, 4);
  const hull = new THREE.Mesh(hullGeometry, hullMaterial);
  hull.rotation.x = Math.PI / 2;
  hull.rotation.z = Math.PI / 4;
  hull.scale.set(1, 1, 0.42);
  hull.position.y = 0.45;
  group.add(hull);

  const deckGeometry = new THREE.BoxGeometry(1.35, 0.35, 2.4);
  const deck = new THREE.Mesh(deckGeometry, deckMaterial);
  deck.position.set(0, 0.85, 0.45);
  group.add(deck);

  const cabinGeometry = new THREE.BoxGeometry(0.85, 0.55, 0.9);
  const cabin = new THREE.Mesh(cabinGeometry, cabinMaterial);
  cabin.position.set(0, 1.18, -0.25);
  group.add(cabin);

  group.position.set(options.x ?? 0, options.y ?? 0.15, options.z ?? 4);
  group.rotation.y = options.rotationY ?? 0;

  return {
    group,
    update(elapsedSeconds) {
      // A small bob makes the placeholder easy to see without implementing
      // Stage 1 vessel physics.
      group.position.y = (options.y ?? 0.15) + Math.sin(elapsedSeconds * 2.2) * 0.06;
    },
    dispose() {
      hullGeometry.dispose();
      deckGeometry.dispose();
      cabinGeometry.dispose();
      hullMaterial.dispose();
      deckMaterial.dispose();
      cabinMaterial.dispose();
    }
  };
}

export default createShip;
