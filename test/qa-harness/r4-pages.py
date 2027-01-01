# Build the round-4 QA pose pages for headless frame captures.
#
# Run from the repository root:  python3 test/qa-harness/r4-pages.py
#
# Generates test/qa-harness/r4-pages/*.html from index.html (rebasing module
# URLs two levels up, like build.py). Each page drives the window.riverRun
# seam to a DETERMINISTIC pose, freezes the live loop, forces one synchronous
# render, and hands the canvas to the compositor as an <img> (the same
# capture-verified pattern as build.py and r3-pages.py). Never ships.
#
# Round-4 pages (plan step E evidence):
#   start.html         — the start splash at boot (round-4 splash frame).
#   running.html       — mid-run pose past the fair start.
#   gate.html          — posed just short of an obstacle group so its
#                        red-left / green-right buoy pair fills the frame.
#   wake.html          — posed mid-turn: the wake ribbon bends in WORLD space.
#   late.html          — deep-run pose (~1.9 km) with the harder groupings.
#   water.html         — water surface structure (streaks, crests, sparkles,
#                        bank foam) filling the frame.
#   gameover.html      — the game-over initials panel.
#   splash-return.html — the start splash RETURNED after initials are saved
#                        (round-4 game-over -> splash flow).
import os
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT_DIR = os.path.join(HERE, 'r4-pages')

spec = importlib.util.spec_from_file_location('build', os.path.join(HERE, 'build.py'))
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

INDEX = build.rebase(open(os.path.join(ROOT, 'index.html')).read())

# Shared helpers injected into every pose page.
HELPERS = """
  function r4Key(type, k) {
    document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
  }
  function r4ReleaseAll() {
    r4Key('keyup', 'ArrowLeft');
    r4Key('keyup', 'ArrowRight');
    r4Key('keyup', 'ArrowUp');
  }
  function r4WaitSeam(cb) {
    if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
      setTimeout(function () { r4WaitSeam(cb); }, 25);
      return;
    }
    cb(window.riverRun);
  }
  // In-run pages must actuate the explicit start gate BEFORE the run is
  // drivable. r4Start presses the seam (and the real #start-button as a
  // fallback), which is also the round-4 path that starts the next run from
  // the returned splash. start.html is the only page frozen pre-start.
  function r4Start(rr) {
    if (rr.game.getState() === 'running') return;
    if (typeof rr.start === 'function') rr.start();
    if (rr.game.getState() !== 'running') {
      var b = document.getElementById('start-button');
      if (b && typeof b.click === 'function') b.click();
    }
  }
  function r4WaitRunning(cb) {
    if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
      setTimeout(function () { r4WaitRunning(cb); }, 25);
      return;
    }
    var rr = window.riverRun;
    if (rr.game.getState() !== 'running') {
      r4Start(rr);
      if (rr.game.getState() !== 'running') {
        setTimeout(function () { r4WaitRunning(cb); }, 25);
        return;
      }
    }
    cb(rr);
  }
  // Round-4 60 fps gap-follower (1/60 s step, deadband = one lateral step).
  // The deadband is derived from the ship itself: one steered frame moves
  // lateralSpeed * dt = 0.9 x the forward step, so the bot compares the gap
  // error against 0.9 x the last forward step and settles instead of
  // chattering. Up is NOT held (coasting throttle), matching the bot
  // contract in test/r4-evidence.run.js.
  function r4DriveTo(rr, target, holdUp) {
    var plan = rr.course.getPlan();
    var dt = 1 / 60;
    var steps = 0;
    var direction = 0;
    if (holdUp) r4Key('keydown', 'ArrowUp');
    function setDirection(next) {
      if (next === direction) return;
      if (direction !== 0) r4Key('keyup', direction < 0 ? 'ArrowLeft' : 'ArrowRight');
      direction = next;
      if (direction !== 0) r4Key('keydown', direction < 0 ? 'ArrowLeft' : 'ArrowRight');
    }
    var previous = rr.getDistanceMeters();
    var forwardStep = 0.05;
    while (rr.getDistanceMeters() < target && steps < 400000) {
      if (rr.game.getState() !== 'running') break;
      var d = rr.getDistanceMeters();
      var shipD = d + 6;
      var targetX = plan.centrelineAt(shipD);
      var best = Infinity;
      for (var k = 0; k < plan.obstacles.length; k++) {
        var g = plan.obstacles[k];
        var delta = g.distance - shipD;
        if (delta >= -3.5 && delta < 60 && delta < best) { best = delta; targetX = g.gapCentre; }
      }
      var error = targetX - rr.ship.group.position.x;
      var deadband = Math.max(0.9 * forwardStep, 1e-6);
      if (error > deadband) setDirection(1);
      else if (error < -deadband) setDirection(-1);
      else setDirection(0);
      rr.step(dt);
      steps++;
      var now = rr.getDistanceMeters();
      if (now - previous > 1e-9) forwardStep = now - previous;
      previous = now;
    }
    setDirection(0);
    if (!holdUp) r4ReleaseAll();
    return rr.getDistanceMeters();
  }
  // Freeze + single synchronous render + hand the canvas to the compositor.
  function r4Freeze(label) {
    var rr = window.riverRun;
    try { rr.dispose(); } catch (e) {}
    try {
      var v = rr.view;
      v.renderer.render(v.scene, v.camera);
    } catch (e) {
      document.title = 'QA:RENDERERR:' + (e && e.message ? e.message : e);
      return;
    }
    var canvas = v.renderer.domElement;
    canvas.style.display = 'none';
    var img = document.createElement('img');
    img.src = canvas.toDataURL('image/png');
    img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover;z-index:0;';
    document.body.insertBefore(img, document.body.firstChild);
    document.title = 'QA:' + label + ':dist=' + Math.floor(rr.getDistanceMeters());
  }
  function r4Hud(rr) {
    if (!window.RiverHUD) return;
    window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
    window.RiverHUD.setHearts(3);
  }
"""

# --- start.html: freeze the start splash BEFORE any run begins --------------
START_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitSeam(function (rr) {
      // Boot: the splash is up and nothing is running. Do NOT step.
      if (window.RiverHUD) {
        window.RiverHUD.setScore(0);
        window.RiverHUD.setHearts(3);
      }
      r4Freeze('START');
    });
  })();
</script>
"""

# --- running.html: mid-run pose past the fair start -------------------------
RUNNING_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      r4DriveTo(rr, 320);
      r4Hud(rr);
      r4Freeze('RUNNING');
    });
  })();
</script>
"""

# --- gate.html: pose just short of an obstacle group ------------------------
GATE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      // Stop ~26 m short of the second obstacle group (the first sits inside
      // the fair-start apron on some seeds) so its red-left / green-right
      // buoy pair sits mid-frame ahead of the hull.
      var plan = rr.course.getPlan();
      var target = 420;
      var seen = 0;
      for (var k = 0; k < plan.obstacles.length; k++) {
        var g = plan.obstacles[k];
        if (g.distance > 300) {
          seen++;
          if (seen >= 1) { target = Math.max(280, g.distance - 26); break; }
        }
      }
      r4DriveTo(rr, target);
      r4Hud(rr);
      r4Freeze('GATE');
    });
  })();
</script>
"""

# --- wake.html: mid-steering pose so the world-space wake bend reads --------
WAKE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      // Straight approach, then a hard sustained turn: the ribbon must bend
      // behind the hull (world-space history) and must NOT rotate with it.
      r4DriveTo(rr, 300);
      r4Key('keydown', 'ArrowUp');
      r4Key('keydown', 'ArrowRight');
      for (var i = 0; i < 36; i++) rr.step(1 / 60);
      r4Key('keyup', 'ArrowRight');
      for (var j = 0; j < 8; j++) rr.step(1 / 60);
      r4ReleaseAll();
      r4Hud(rr);
      r4Freeze('WAKE');
    });
  })();
</script>
"""

# --- late.html: deep run (~1.9 km) with the harder groupings ----------------
LATE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      r4DriveTo(rr, 1880);
      r4Hud(rr);
      r4Freeze('LATE');
    });
  })();
</script>
"""

# --- water.html: water surface structure filling the frame ------------------
WATER_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      // A few hundred metres in, at the base current: streaks, crests,
      // sparkles and bank foam must read on an open stretch.
      r4DriveTo(rr, 240);
      r4Hud(rr);
      r4Freeze('WATER');
    });
  })();
</script>
"""

# --- speed-up.html: high speed, Up held (wake long, HUD boost on) -----------
SPEED_UP_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      // Up held for the whole approach: the throttle + live ramp raise the
      // forward speed, so the wake lengthens, the bow flares and the HUD
      // boost reads. Freeze on an open stretch at the ramped speed.
      r4DriveTo(rr, 900, true);
      r4Hud(rr);
      if (window.RiverHUD && typeof window.RiverHUD.setSpeed === 'function') {
        window.RiverHUD.setSpeed(18);
      }
      r4Freeze('SPEED-UP');
    });
  })();
</script>
"""

# --- speed-coast.html: the same distance with Up released -------------------
SPEED_COAST_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      // Same course distance as speed-up, coasting throttle: the wake is
      // shorter and the hull sits flat — the Up-vs-no-Up speed cue pair.
      r4DriveTo(rr, 900, false);
      r4ReleaseAll();
      for (var i = 0; i < 30; i++) rr.step(1 / 60);
      r4Hud(rr);
      r4Freeze('SPEED-COAST');
    });
  })();
</script>
"""

# --- gameover.html: the game-over initials panel ----------------------------
GAMEOVER_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      r4DriveTo(rr, 260);
      // End the run the way the collision path does: the app's game-over
      // hook opens the initials panel.
      try { rr.game.addScore(320); } catch (e) {}
      rr.game.gameOver();
      r4Freeze('GAMEOVER');
    });
  })();
</script>
"""

# --- splash-return.html: the splash RETURNED after initials are saved -------
SPLASH_RETURN_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r4WaitRunning(function (rr) {
      r4DriveTo(rr, 260);
      try { rr.game.addScore(320); } catch (e) {}
      rr.game.gameOver();
      var input = document.getElementById('initials-input');
      var form = document.getElementById('initials-form');
      if (input) input.value = 'DYL';
      if (form) {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
      // The run must stay stopped: no stepping after the splash returns.
      r4Freeze('SPLASH-RETURN');
    });
  })();
</script>
"""

PAGES = [
    ('start.html', START_INJECT),
    ('running.html', RUNNING_INJECT),
    ('gate.html', GATE_INJECT),
    ('wake.html', WAKE_INJECT),
    ('late.html', LATE_INJECT),
    ('water.html', WATER_INJECT),
    ('speed-up.html', SPEED_UP_INJECT),
    ('speed-coast.html', SPEED_COAST_INJECT),
    ('gameover.html', GAMEOVER_INJECT),
    ('splash-return.html', SPLASH_RETURN_INJECT),
]


def rebase_deep(html):
    """The r4-pages live THREE levels below the repo root (test/qa-harness/
    r4-pages/), one deeper than build.py's pages, so every rewritten relative
    URL needs one more ../ prefix."""
    return (
        html
        .replace('src="../../src/', 'src="../../../src/')
        .replace('url(../../', 'url(../../../')
        .replace("from '../../", "from '../../../")
        .replace("import('../", "import('../../")
    )


def main():
    if not os.path.isdir(OUT_DIR):
        os.makedirs(OUT_DIR)
    for name, inject in PAGES:
        html = INDEX.replace('</body>', inject + '\n</body>')
        if html == INDEX:
            html = INDEX + inject
        html = rebase_deep(html)
        out = os.path.join(OUT_DIR, name)
        with open(out, 'w') as handle:
            handle.write(html)
        print('wrote', os.path.relpath(out, ROOT))


if __name__ == '__main__':
    main()
