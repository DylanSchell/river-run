/**
 * Course adapter boundary for Stage 0b.
 *
 * Procedural river generation belongs to a later stage. This stable interface
 * lets the renderer compose a course without knowing its future generator.
 */
export function createCourse(THREE, options = {}) {
  const group = new THREE.Group();
  group.name = 'placeholder-course';
  group.userData.stage = '0b';

  // Two low banks make the flat water readable in the top-down scene while
  // leaving the water surface itself untouched for Stage 1.
  const bankMaterial = new THREE.MeshStandardMaterial({
    color: options.bankColor ?? 0x6f8f4a,
    roughness: 0.95,
    metalness: 0
  });
  const bankGeometry = new THREE.BoxGeometry(10, 0.5, 240);

  const leftBank = new THREE.Mesh(bankGeometry, bankMaterial);
  leftBank.position.set(-22, 0.05, -80);
  const rightBank = new THREE.Mesh(bankGeometry, bankMaterial.clone());
  rightBank.position.set(22, 0.05, -80);
  group.add(leftBank, rightBank);

  return {
    group,
    update(_elapsedSeconds) {
      // Stage 0b has a straight placeholder course.
    },
    dispose() {
      bankGeometry.dispose();
      bankMaterial.dispose();
      rightBank.material.dispose();
    }
  };
}

export default createCourse;
