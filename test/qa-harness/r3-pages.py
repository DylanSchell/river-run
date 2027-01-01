# Build the round-3 QA pose pages for headless frame captures.
#
# Run from the repository root:  python3 test/qa-harness/r3-pages.py
#
# Generates test/qa-harness/r3-pages/*.html from index.html (rebasing module
# URLs two levels up, like build.py). Each page drives the window.riverRun
# seam to a DETERMINISTIC pose, freezes the live loop, forces one synchronous
# render, and hands the canvas to the compositor as an <img> (the same
# capture-verified pattern as build.py). Never ships.
#
# Pages:
#   start.html    — the explicit start screen (issue 6), frozen pre-start.
#   running.html  — mid-run pose past the fair start (baseline frame).
#   late.html     — deep-run pose: obstacle buoys + rocks fill the frame.
#   gate.html     — posed exactly at a gate (500 m) so the gate/bank draw
#                   order and the red+green buoy pairing are in frame.
#   wake.html     — posed mid-steering so the wake ribbon bend is visible.
#   rocks.html    — posed at the first rock-kind obstacle group.
#   contour.html  — bank contour/terrain frame (wide static pose).
#   bend.html     — posed at a strong bend (max |centreline|) to gate
#                   trees-off-water and bank/gate crossing at bends.
import os
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT_DIR = os.path.join(HERE, 'r3-pages')

spec = importlib.util.spec_from_file_location('build', os.path.join(HERE, 'build.py'))
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

INDEX = build.rebase(open(os.path.join(ROOT, 'index.html')).read())

# Shared helpers injected into every pose page.
HELPERS = """
  function r3Key(type, k) {
    document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
  }
  function r3WaitSeam(cb) {
    if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
      setTimeout(function () { r3WaitSeam(cb); }, 25);
      return;
    }
    cb(window.riverRun);
  }
  // In-run pages must actuate the explicit start gate (issue 6) BEFORE the
  // run is drivable: r3DriveTo breaks out immediately while the state is
  // 'boot', freezing a menu frame instead of the run. r3Start presses the
  // seam; start.html is the only page allowed to freeze pre-start.
  function r3Start(rr) {
    if (typeof rr.start === 'function') rr.start();
    if (rr.game.getState() !== 'running') {
      var b = document.getElementById('start-button');
      if (b && typeof b.click === 'function') b.click();
    }
  }
  // Wait for the seam AND a live run, then call cb.
  function r3WaitRunning(cb) {
    if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
      setTimeout(function () { r3WaitRunning(cb); }, 25);
      return;
    }
    var rr = window.riverRun;
    if (rr.game.getState() === 'boot') {
      r3Start(rr);
      if (rr.game.getState() !== 'running') {
        setTimeout(function () { r3WaitRunning(cb); }, 25);
        return;
      }
    }
    cb(rr);
  }
  // Drive downstream to `target` metres following the guaranteed gap, with a
  // hard step budget. Returns the reached distance.
  function r3DriveTo(rr, target) {
    var plan = rr.course.getPlan();
    var steps = 0;
    while (rr.getDistanceMeters() < target && steps < 40000) {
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
      var dx = targetX - rr.ship.group.position.x;
      r3Key(dx > 0.75 ? 'keydown' : 'keyup', 'ArrowRight');
      r3Key(dx < -0.75 ? 'keydown' : 'keyup', 'ArrowLeft');
      rr.step(0.05);
      steps++;
    }
    r3Key('keyup', 'ArrowRight');
    r3Key('keyup', 'ArrowLeft');
    return rr.getDistanceMeters();
  }
  // Freeze + single synchronous render + hand the canvas to the compositor.
  function r3Freeze(label) {
    var rr = window.riverRun;
    rr.dispose();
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
"""

# --- start.html: freeze the explicit start screen BEFORE any run begins -----
START_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitSeam(function (rr) {
      // Issue 6 gate: if the build still auto-starts, the pose stops the run
      // state back to a frozen pre-start frame by posing at distance 0. The
      // frame gate (Chief of Staff) verifies the start screen is visible.
      // Do NOT step: the start screen must be the captured frame.
      if (window.RiverHUD) {
        window.RiverHUD.setScore(0);
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('START');
    });
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      setTimeout(function () { r3WaitSeam(function () {}); }, 100);
    } else {
      document.addEventListener('DOMContentLoaded', function () {
        setTimeout(function () { r3WaitSeam(function () {}); }, 100);
      });
    }
  })();
</script>
"""

# --- running.html: mid-run pose past the fair start --------------------------
RUNNING_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      r3DriveTo(rr, 320);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('RUNNING');
    });
  })();
</script>
"""

# --- late.html: deep run, buoys + rocks fill the frame -----------------------
LATE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      r3DriveTo(rr, 1180);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('LATE');
    });
  })();
</script>
"""

# --- gate.html: pose right at the 500 m gate ---------------------------------
GATE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      // The ship's cross-section is travel + 6; to put the 500 m gate in the
      // visible window ahead of the boat, stop at ~470 m so the gate sits
      // ~30 m downstream in frame.
      r3DriveTo(rr, 470);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('GATE');
    });
  })();
</script>
"""

# --- wake.html: mid-steering pose so the wake bend reads ---------------------
WAKE_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      // Straight approach, then a hard sustained turn: the wake history
      // ribbon must bend with the steer (issue 5).
      r3DriveTo(rr, 300);
      r3Key('keydown', 'ArrowRight');
      for (var i = 0; i < 40; i++) rr.step(0.05);
      r3Key('keyup', 'ArrowRight');
      // A few more frames so the trail streams while still banked.
      for (var j = 0; j < 10; j++) rr.step(0.05);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('WAKE');
    });
  })();
</script>
"""

# --- rocks.html: pose at the first rock-kind obstacle group ------------------
ROCKS_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      // Find the first obstacle group whose items include a rock-kind item,
      // then stop ~14 m short of it so the group fills the frame ahead.
      var plan = rr.course.getPlan();
      var target = 260;
      for (var k = 0; k < plan.obstacles.length; k++) {
        var g = plan.obstacles[k];
        var hasRock = false;
        for (var m = 0; m < g.items.length; m++) {
          if (g.items[m].kind === 'rock') hasRock = true;
        }
        if (hasRock && g.distance > 260) { target = g.distance - 14; break; }
      }
      r3DriveTo(rr, target);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('ROCKS');
    });
  })();
</script>
"""

# --- contour.html: static wide pose for the bank contour/terrain frame -------
CONTOUR_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      // Early pose: banks + contour bands fill both sides of frame.
      r3DriveTo(rr, 140);
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(14, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('CONTOUR');
    });
  })();
</script>
"""

# --- bend.html: pose at a strong bend (trees-off-water / bank crossing) ------
BEND_INJECT = """<script>
""" + HELPERS + """
  (function () {
    r3WaitRunning(function (rr) {
      // Scan the plan centreline for the strongest bend past 600 m and stop
      // so the bend apex sits mid-frame.
      var plan = rr.course.getPlan();
      var bestD = 800;
      var bestAbs = -1;
      for (var d = 600; d <= 2400; d += 5) {
        var c = Math.abs(plan.centrelineAt(d));
        if (c > bestAbs) { bestAbs = c; bestD = d; }
      }
      r3DriveTo(rr, Math.max(0, bestD - 30));
      if (window.RiverHUD) {
        window.RiverHUD.setScore(Math.max(24, Math.floor(rr.getDistanceMeters() / 10)));
        window.RiverHUD.setHearts(3);
      }
      r3Freeze('BEND');
    });
  })();
</script>
"""

PAGES = [
    ('start.html', START_INJECT),
    ('running.html', RUNNING_INJECT),
    ('late.html', LATE_INJECT),
    ('gate.html', GATE_INJECT),
    ('wake.html', WAKE_INJECT),
    ('rocks.html', ROCKS_INJECT),
    ('contour.html', CONTOUR_INJECT),
    ('bend.html', BEND_INJECT),
]


def rebase_deep(html):
    """The r3-pages live THREE levels below the repo root (test/qa-harness/
    r3-pages/), one deeper than build.py's pages, so every rewritten relative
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