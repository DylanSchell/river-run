import * as THREE from '../vendor/three/three.module.min.js';
import { createGame } from './main.js';
import { createScene } from './scene.js';
import { createWater } from './water.js';
import { createShip } from './ship.js';
import { createCourse } from './course.js';
import { createAudio } from './audio.js';
import { createScoreStore } from './scores.js';

/**
 * Browser composition root. It connects the Stage 0b modules but deliberately
 * contains no gameplay, shader, asset-loading, or persistence logic.
 */
function start() {
  const status = document.querySelector('#status');
  const scoreStore = createScoreStore();
  const view = createScene(THREE, { canvas: document.querySelector('#scene') });
  const water = createWater(THREE);
  const ship = createShip(THREE);
  const course = createCourse(THREE);
  const audio = createAudio({ volume: 0.6 });

  view.scene.add(water.mesh, course.group, ship.group);

  const game = createGame({
    onStart({ level }) {
      status.textContent = `Level ${level} — placeholder scene running`;
      audio.play('start');
    },
    onGameOver({ score }) {
      scoreStore.add('RUNNER 1', score);
      status.textContent = `Game over — score ${score}`;
      audio.play('game-over');
    },
    onLevel({ level }) {
      status.textContent = `Level ${level} — placeholder scene running`;
    },
    onScoreTable() {
      // The Stage 0b HUD shows score through lifecycle status updates only.
    }
  });

  const clock = new THREE.Clock();
  function animate() {
    const elapsedSeconds = clock.getElapsedTime();
    const deltaSeconds = clock.getDelta();
    water.update(elapsedSeconds);
    ship.update(elapsedSeconds);
    course.update(elapsedSeconds);
    game.update(deltaSeconds);
    view.renderer.render(view.scene, view.camera);
    requestAnimationFrame(animate);
  }

  game.start({ level: 1, scoreTable: scoreStore.list() });
  status.textContent = `Level ${game.getLevel()} — placeholder scene running`;
  animate();

  // Expose a tiny debug surface for manual inspection without adding a global
  // game framework or persistence behavior.
  window.riverRun = Object.freeze({ game, view, water, ship, course, audio, scoreStore });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
