#!/usr/bin/env osascript -l JavaScript
// Course fairness re-run for the visual overhaul QA stage.
//
// Run from the repository root:
//   osascript -l JavaScript test/course-fairness.run.js
//
// Replays 25 deterministic seeds (1..25, lengthMeters 2500) through
// generateCoursePlan + verifyCourseFairness. The contract requires 0
// violations for every seed. Module loading mirrors test/integration.run.js:
// strip module syntax, then compile with new Function. JSC has no print(),
// so all output goes through console.log.

ObjC.import('Foundation');

function sourceText(path) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null).js;
  if (text === null) throw new Error(`Could not read ${path}`);
  return text;
}

function stripModuleSyntax(source) {
  return source
    .replace(/^import\s+[^;]+;\s*$/gm, '')
    .replace(/^#!.*\n/, '')
    .replace(/^export\s+default\s+[A-Za-z_$][\w$]*;?\s*$/gm, '')
    .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
}

function loadModule(path, names) {
  const source = stripModuleSyntax(sourceText(path));
  const exports = names.map((name) => `${name}: ${name}`).join(', ');
  const loaded = new Function(`${source}\nreturn { ${exports} };`)();
  for (const name of names) {
    if (loaded[name] === undefined) throw new Error(`${path} export missing: ${name}`);
  }
  return loaded;
}

var courseModule = loadModule('src/course.js', [
  'generateCoursePlan',
  'verifyCourseFairness'
]);
var generateCoursePlan = courseModule.generateCoursePlan;
var verifyCourseFairness = courseModule.verifyCourseFairness;

const SEEDS = 25;
const LENGTH_METERS = 2500;

let totalViolations = 0;
let failures = 0;

for (let seed = 1; seed <= SEEDS; seed += 1) {
  const plan = generateCoursePlan({ seed, lengthMeters: LENGTH_METERS });
  const report = verifyCourseFairness(plan);
  const violationCount = report.violations.length;
  totalViolations += violationCount;
  if (!report.ok) failures += 1;

  const measurement = report.measurements;
  console.log(
    `seed ${String(seed).padStart(2, ' ')}: ok=${report.ok} violations=${violationCount}` +
    ` groups=${measurement.obstacleGroups} gates=${measurement.gates}` +
    ` minGap=${measurement.minGapWidth.toFixed(3)} maxGapJump=${measurement.maxGapJump.toFixed(3)}` +
    ` maxCentrelineOffset=${measurement.maxCentrelineOffset.toFixed(3)}` +
    ` density0m=${measurement.densityPer100mAt0m.toFixed(3)} density2km=${measurement.densityPer100mAt2km.toFixed(3)}`
  );

  for (const violation of report.violations.slice(0, 5)) {
    console.log(`  VIOLATION ${violation.type} at ${violation.distance}${violation.jump !== undefined ? ` jump=${violation.jump}` : ''}${violation.gapWidth !== undefined ? ` gapWidth=${violation.gapWidth}` : ''}`);
  }
}

console.log('');
console.log(`Course fairness: ${SEEDS} seeds x ${LENGTH_METERS} m, total violations = ${totalViolations}, failing seeds = ${failures}`);
if (totalViolations !== 0) {
  throw new Error(`Course fairness failed: ${totalViolations} violation(s) across ${failures} seed(s)`);
}
console.log('PASS: every seed satisfied the fairness contract with 0 violations.');