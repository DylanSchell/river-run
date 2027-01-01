import re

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
      // ~8 s of running at default speed with gentle steering.
      key('keydown', 'ArrowRight');
      for (var i = 0; i < 26; i++) window.riverRun.step(0.04);
      key('keyup', 'ArrowRight');
      key('keydown', 'ArrowLeft');
      for (var j = 0; j < 12; j++) window.riverRun.step(0.04);
      key('keyup', 'ArrowLeft');
      window.RiverHUD.setScore(Math.max(24, Math.floor(window.riverRun.getDistanceMeters() / 10)));
      window.RiverHUD.setHearts(3);
      // Freeze: no further simulation or rendering, so the virtual-time
      // budget cannot advance the live rAF loop past the posed frame.
      window.riverRun.dispose();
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
      // Freeze: stop the live loop so the virtual-time budget cannot
      // advance the simulation past the posed game-over frame.
      rr.dispose();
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
    # Run from the repository root: python3 test/qa-harness/build.py
    p = f'test/qa-harness/{mode}.html'
    html = open('index.html').read()
    html = html.replace('</body>', inj + '\n</body>')
    open(p, 'w').write(html)
    print(p, 'built', mode, 'harness' in inj)