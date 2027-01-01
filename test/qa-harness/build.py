# Rebuild the QA harness pose pages from index.html.
#
# Run from the repository root:  python3 test/qa-harness/build.py
#
# The pages live under test/qa-harness/, so relative module URLs in the
# injected probe and in index.html's own <script src> must be rebased to
# the repository root (../../src/...).
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


def rebase(html):
    """Rewrite relative ./src and ./vendor URLs for a page two directory levels down."""
    return (
        html
        .replace('src="./src/', 'src="../../src/')
        .replace('url(./', 'url(../../')
        .replace("from './", "from '../../")
        .replace('import(\'./', "import('../")
    )


RUN_INJECT = """<script>
  // QA harness (visual-qa stage): deterministic pose via the window.riverRun
  // seam, then a frozen scene. Never ships.
  (function () {
    function key(type, k) {
      document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
    }
    function waitForSeam() {
      if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
        setTimeout(waitForSeam, 25);
        return;
      }
      // Explicit start (R3 #6): the run no longer auto-starts.
      window.riverRun.start();
      // ~8 s of running at default speed with gentle steering.
      key('keydown', 'ArrowRight');
      for (var i = 0; i < 26; i++) window.riverRun.step(0.04);
      key('keyup', 'ArrowRight');
      key('keydown', 'ArrowLeft');
      for (var j = 0; j < 12; j++) window.riverRun.step(0.04);
      key('keyup', 'ArrowLeft');
      window.RiverHUD.setScore(Math.max(24, Math.floor(window.riverRun.getDistanceMeters() / 10)));
      window.RiverHUD.setHearts(3);
      // Freeze: stop the live rAF loop, then force ONE synchronous render
      // of the posed scene. Without this the compositor may present a frame
      // captured before the posed geometry existed (blank capture under
      // --run-all-compositor-stages-before-draw).
      window.riverRun.dispose();
      try {
        var v = window.riverRun.view;
        v.renderer.render(v.scene, v.camera);
      } catch (e) {
        document.title = 'QA:RENDERERR:' + (e && e.message ? e.message : e);
        return;
      }
      // Hand the canvas over to the compositor as an <img> so the posed
      // pixels survive even if the live WebGL surface is not re-presented
      // under --run-all-compositor-stages-before-draw.
      var canvas = v.renderer.domElement;
      canvas.style.display = 'none';
      var img = document.createElement('img');
      img.src = canvas.toDataURL('image/png');
      img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover;z-index:0;';
      // Insert BEFORE the other fixed elements so they paint on top.
      document.body.insertBefore(img, document.body.firstChild);
      document.title = 'QA:RUNNING:dist=' + Math.floor(window.riverRun.getDistanceMeters());
    }
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      setTimeout(waitForSeam, 100);
    } else {
      document.addEventListener('DOMContentLoaded', function () { setTimeout(waitForSeam, 100); });
    }
  })();
</script>
"""

GAMEOVER_INJECT = """<script>
  // QA harness (visual-qa stage): game-over pose via the window.riverRun
  // seam, then a frozen scene. Never ships.
  (function () {
    function key(type, k) {
      document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
    }
    function waitForSeam() {
      var rr = window.riverRun;
      if (!(rr && rr.step && rr.game.getState())) {
        setTimeout(waitForSeam, 25);
        return;
      }
      // Explicit start (R3 #6): the run no longer auto-starts.
      rr.start();
      // Drive downstream to just before the first obstacle group while
      // steering to stay in the channel (soft walls keep the hull inside).
      var plan = rr.course.getPlan();
      var first = null;
      for (var k = 0; k < plan.obstacles.length; k++) {
        if (plan.obstacles[k].distance > 120) { first = plan.obstacles[k]; break; }
      }
      var target = first ? first.distance - 10 : 200;
      for (var a = 0; rr.getDistanceMeters() < target && a < 20000; a++) {
        var d = rr.getDistanceMeters();
        var centre = plan.centrelineAt(d + 6);
        var dx = centre - rr.ship.group.position.x;
        key(dx > 0.25 ? 'keydown' : 'keyup', 'ArrowRight');
        key(dx < -0.25 ? 'keydown' : 'keyup', 'ArrowLeft');
        rr.step(0.05);
      }
      key('keyup', 'ArrowRight');
      key('keyup', 'ArrowLeft');
      // End the run exactly like the collision path does.
      var score = Math.floor(rr.getDistanceMeters() / 10);
      rr.game.gameOver();
      rr.dispose(); // stop the live loop before posing the panel
      var panel = document.getElementById('game-over-panel');
      if (panel) panel.hidden = false;
      var finalScore = document.getElementById('final-score');
      if (finalScore) finalScore.textContent = 'Score: ' + score;
      var list = document.getElementById('score-list');
      if (list) {
        list.innerHTML = '';
        [
          { name: 'ACE', score: 1820 }, { name: 'MIA', score: 940 },
          { name: 'REX', score: 510 }, { name: 'LIO', score: 260 }
        ].forEach(function (entry, index) {
          var li = document.createElement('li');
          var rank = document.createElement('span');
          rank.className = 'score-rank';
          rank.textContent = (index + 1) + '.';
          var name = document.createElement('span');
          name.className = 'score-name';
          name.textContent = entry.name;
          var value = document.createElement('span');
          value.className = 'score-value';
          value.textContent = String(entry.score);
          li.append(rank, name, value);
          list.appendChild(li);
        });
      }
      window.RiverHUD.setScore(score);
      window.RiverHUD.setHearts(0);
      // Force ONE synchronous render of the posed scene AFTER the panel and
      // table are in the DOM (the compositor may otherwise present a stale,
      // blank frame under --run-all-compositor-stages-before-draw).
      var v = rr.view;
      try {
        v.renderer.render(v.scene, v.camera);
      } catch (e) {
        document.title = 'QA:RENDERERR:' + (e && e.message ? e.message : e);
        return;
      }
      // Hand the posed canvas to the compositor as an <img>: the live WebGL
      // surface is not re-presented in this headless configuration. The
      // panel/HUD are position:fixed and stack above the z-index:0 image.
      var canvas = v.renderer.domElement;
      canvas.style.display = 'none';
      var img = document.createElement('img');
      img.src = canvas.toDataURL('image/png');
      img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover;z-index:0;';
      // Insert BEFORE the other fixed elements so they paint on top.
      document.body.insertBefore(img, document.body.firstChild);
      document.title = 'QA:GAMEOVER:score=' + score;
    }
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      setTimeout(waitForSeam, 100);
    } else {
      document.addEventListener('DOMContentLoaded', function () { setTimeout(waitForSeam, 100); });
    }
  })();
</script>
"""

for mode, inj in [('running', RUN_INJECT), ('gameover', GAMEOVER_INJECT)]:
    with open(os.path.join(ROOT, 'index.html')) as f:
        html = f.read()
    html = rebase(html)
    html = html.replace('</body>', inj + '\n</body>')
    out = os.path.join(HERE, f'{mode}.html')
    with open(out, 'w') as f:
        f.write(html)
    print(out, 'built', mode)