// JSC syntax checker for authored ES modules.
//
// osascript's program-file loader is a classic-script loader, so it rejects
// valid `export` syntax before JSC's module parser can run. This harness reads
// each module, removes only module declaration syntax, and asks JSC's
// `new Function` compiler to parse the resulting code. It validates syntax,
// not ES module linkage; the browser load and logic harness cover that seam.
ObjC.import('Foundation');

function read(path) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(
    path,
    $.NSUTF8StringEncoding,
    null
  ).js;
  if (text === null) {
    throw new Error(`Could not read ${path}`);
  }
  return text;
}

function stripModuleSyntax(source) {
  return source
    .replace(/^import\s+[^;]+;\s*$/gm, '')
    .replace(/^#!.*\n/, '')
    .replace(/^export\s+default\s+[A-Za-z_$][\w$]*;?\s*$/gm, '')
    .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
}

const files = [
  'src/main.js',
  'src/scene.js',
  'src/water.js',
  'src/ship.js',
  'src/course.js',
  'src/audio.js',
  'src/scores.js',
  'src/app.js',
  'test/run.js',
  'test/scores.run.js',
  'test/integration.run.js',
  'test/course-fairness.run.js',
  'test/r4-evidence.run.js',
  'test/check-syntax.js'
];

let failures = 0;
for (const file of files) {
  try {
    new Function(stripModuleSyntax(read(file)));
    console.log(`PASS ${file}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${file}: ${error.message || error}`);
  }
}
console.log(`${files.length - failures}/${files.length} authored JavaScript files parsed by JSC`);
if (failures) {
  throw new Error(`${failures} syntax check(s) failed`);
}
