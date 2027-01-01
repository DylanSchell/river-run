#!/usr/bin/env osascript -l JavaScript
// Headless Stage 0b logic tests. Run from the repository root:
//   osascript -l JavaScript test/run.js
//
// This file is intentionally synchronous. It loads the public state machine
// into the JSC script scope by replacing ES module syntax, so failures produce
// a normal non-zero JSC exit status instead of an ignored Promise. The browser
// still uses the untouched ES module through src/main.js.

ObjC.import('Foundation');

function sourceText(path) {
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

function loadMainModule() {
  const source = sourceText('src/main.js')
    .replace(/^export const GameState =/m, 'const GameState =')
    .replace(/^export function createGame/m, 'function createGame')
    .replace(/^export default createGame;?\s*$/m, '');
  const loaded = new Function(`${source}\nreturn { GameState, createGame };`)();
  GameState = loaded.GameState;
  createGame = loaded.createGame;
}

let GameState;
let createGame;
loadMainModule();

const testResults = [];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function equal(actual, expected, message) {
  assert(
    actual === expected,
    `${message || 'Values differ'}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`
  );
}

function test(name, fn) {
  try {
    fn();
    testResults.push({ name, ok: true });
  } catch (error) {
    testResults.push({ name, ok: false, error: error.message || String(error) });
  }
}

function recordingHooks() {
  const calls = [];
  return {
    calls,
    onStart(payload) { calls.push(['onStart', payload]); },
    onGameOver(payload) { calls.push(['onGameOver', payload]); },
    onLevel(payload) { calls.push(['onLevel', payload]); },
    onScoreTable(entries, payload) { calls.push(['onScoreTable', entries, payload]); }
  };
}

test('boot exposes boot and running states', () => {
  const game = createGame();
  equal(game.getState(), 'boot');
  game.start({ level: 1 });
  equal(game.getState(), 'running');
});

test('lifecycle hooks fire in start, level, score-table order', () => {
  const hooks = recordingHooks();
  const game = createGame(hooks);
  const entries = [{ rank: 1, name: 'AAA', score: 300 }];
  game.start({ level: 4, scoreTable: entries });

  equal(JSON.stringify(hooks.calls.map((call) => call[0])), JSON.stringify([
    'onStart', 'onLevel', 'onScoreTable'
  ]));
  equal(hooks.calls[0][1].level, 4);
  equal(hooks.calls[1][1].level, 4);
  equal(hooks.calls[2][2].score, 0);
  equal(game.getState(), 'running');
});

test('score updates notify the score-table hook', () => {
  const hooks = recordingHooks();
  const game = createGame(hooks);
  game.start({ level: 1 });
  game.addScore(125);
  game.addScore(75);

  equal(game.getScore(), 200);
  // `addScore` updates the aggregate score; an empty table remains valid.
  equal(hooks.calls[hooks.calls.length - 1][2].score, 200);
  equal(hooks.calls[hooks.calls.length - 1][2].score, 200);
});

test('game over emits the final lifecycle payload', () => {
  const hooks = recordingHooks();
  const game = createGame(hooks);
  game.start({ level: 2 });
  game.addScore(410);
  game.gameOver();

  equal(game.getState(), 'gameOver');
  const last = hooks.calls[hooks.calls.length - 1];
  equal(last[0], 'onGameOver');
  equal(last[1].score, 410);
  equal(last[1].level, 2);
});

test('restart resets the run and emits lifecycle hooks', () => {
  const hooks = recordingHooks();
  const game = createGame(hooks);
  game.start({ level: 1 });
  game.addScore(90);
  game.gameOver();
  game.restart({ level: 3 });

  equal(game.getState(), 'running');
  equal(game.getLevel(), 3);
  equal(game.getScore(), 0);
  equal(JSON.stringify(hooks.calls.map((call) => call[0])), JSON.stringify([
    'onStart', 'onLevel', 'onScoreTable',
    'onScoreTable', 'onGameOver',
    'onStart', 'onLevel', 'onScoreTable'
  ]));
});

test('invalid transitions leave state and hooks unchanged', () => {
  const hooks = recordingHooks();
  const game = createGame(hooks);
  game.start({ level: 1 });
  const count = hooks.calls.length;

  let threw = false;
  try {
    game.start({ level: 9 });
  } catch (error) {
    threw = true;
  }
  assert(threw, 'start while running should throw');
  equal(game.getState(), 'running');
  equal(hooks.calls.length, count);

  const fresh = createGame(recordingHooks());
  threw = false;
  try {
    fresh.gameOver();
  } catch (error) {
    threw = true;
  }
  assert(threw, 'gameOver from boot should throw');
  equal(fresh.getState(), 'boot');
});

const failures = testResults.filter((result) => !result.ok);
for (const result of testResults) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.ok ? '' : `: ${result.error}`}`);
}
console.log(`${testResults.length - failures.length}/${testResults.length} logic tests passed`);
if (failures.length) {
  throw new Error(`${failures.length} logic test(s) failed`);
}
