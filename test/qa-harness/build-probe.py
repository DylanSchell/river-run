# Debug probe: count buoy meshes near the camera in the late-run pose.
import os
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
spec = importlib.util.spec_from_file_location("build", os.path.join(HERE, "build.py"))
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

html = build.rebase(open(os.path.join(ROOT, "index.html")).read())

INJECT = """<script>
  (function () {
    function waitForSeam() {
      if (!(window.riverRun && window.riverRun.step && window.riverRun.game.getState())) {
        setTimeout(waitForSeam, 25);
        return;
      }
      window.riverRun.start(); // Explicit start (R3 #6)
      var target = 340;
      var steps = 0;
      while (window.riverRun.getDistanceMeters() < target && steps < 4000) {
        var d = window.riverRun.getDistanceMeters();
        var centre = window.riverRun.course.getPlan().centrelineAt(d + 6);
        var dx = centre - window.riverRun.ship.group.position.x;
        document.dispatchEvent(new KeyboardEvent(dx > 0.25 ? 'keydown' : 'keyup', { key: 'ArrowRight', bubbles: true }));
        document.dispatchEvent(new KeyboardEvent(dx < -0.25 ? 'keydown' : 'keyup', { key: 'ArrowLeft', bubbles: true }));
        window.riverRun.step(0.05);
        steps++;
      }
      var out = [];
      out.push('dist=' + window.riverRun.getDistanceMeters());
      out.push('courseZ=' + window.riverRun.course.group.position.z.toFixed(1));
      var plan = window.riverRun.course.getPlan();
      out.push('groups=' + plan.obstacles.length + ' items=' + plan.obstacles.reduce(function (s, g) { return s + g.items.length; }, 0));
      var first = plan.obstacles[0] ? plan.obstacles[0].distance : -1;
      out.push('firstGroupDist=' + first);
      // Count buoy groups in the scene and how many are in the visible z band.
      var buoys = 0;
      var inBand = 0;
      var bandMin = window.riverRun.view.camera ? null : null;
      window.riverRun.course.group.traverse(function (obj) {
        if (obj.userData && obj.userData.obstacle) {
          buoys++;
          var wz = window.riverRun.course.group.position.z + obj.position.z;
          if (wz > -50 && wz < 20) { inBand++; out.push('near buoy worldZ=' + wz.toFixed(1) + ' x=' + obj.position.x.toFixed(1) + ' y=' + obj.position.y + ' visible=' + obj.visible + ' scale=' + obj.scale.x.toFixed(2)); }
        }
      });
      out.push('buoyMeshes=' + buoys + ' inVisibleBand=' + inBand);
      // Camera bounds.
      var cam = window.riverRun.view.camera;
      out.push('cam pos=' + cam.position.x + ',' + cam.position.y + ',' + cam.position.z + ' l=' + cam.left + ' r=' + cam.right + ' t=' + cam.top + ' b=' + cam.bottom + ' near=' + cam.near + ' far=' + cam.far);
      out.push('courseVisible=' + window.riverRun.course.group.visible + ' sceneChildren=' + window.riverRun.view.scene.children.length);
      document.title = 'PROBE: ' + out.join(' | ');
    }
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      setTimeout(waitForSeam, 100);
    } else {
      document.addEventListener('DOMContentLoaded', function () { setTimeout(waitForSeam, 100); });
    }
  })();
</script>
"""

out = html.replace("</body>", INJECT + "\n</body>")
open(os.path.join(HERE, "probe.html"), "w").write(out)
print("wrote probe.html")