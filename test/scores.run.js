#!/usr/bin/env osascript -l JavaScript
// Headless Stage 1 scores tests. Run from the repository root:
//   osascript -l JavaScript test/scores.run.js
//
// Like test/run.js, this file stays synchronous and loads src/scores.js into
// the JSC script scope by stripping ES module syntax, so failures produce a
// normal non-zero JSC exit status. The browser still uses the untouched ES
// module through src/app.js.
//
// It covers the Stage 1 acceptance criteria:
// - ranking and deterministic tie-breaking
// - initials normalization and validation
// - top-8 capacity (default and configured)
// - corrupt/unavailable localStorage handling
// - reload persistence simulation (two stores sharing one storage adapter)
// - game-over summary presentation
// - integration with the state machine score hooks (onGameOver /
//   onScoreTable), matching the src/app.js composition seam.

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

function stripModuleSyntax(source) {
  return source
    .replace(/^import\s+[^;]+;\s*$/gm, '')
    .replace(/^export\s+default\s+[A-Za-z_$][\w$]*;?\s*$/gm, '')
    .replace(/^export\s+(?=(?:const|let|var|function|class)\b)/gm, '');
}

function loadScoresModule() {
  const source = stripModuleSyntax(sourceText('src/scores.js'));
  const exports = [
    'createScoreStore',
    'normalizeInitials',
    'rankEntries',
    'gameOverSummary'
  ];
  const loaded = new Function(
    `${source}\nreturn { createScoreStore: createScoreStore, normalizeInitials: normalizeInitials, rankEntries: rankEntries, gameOverSummary: gameOverSummary };`
  )();
  for (let index = 0; index < exports.length; index += 1) {
    const name = exports[index];
    if (typeof loaded[name] !== 'function') {
      throw new Error(`src/scores.js export missing after module strip: ${name}`);
    }
  }
  return loaded;
}

function loadMainModule() {
  const source = stripModuleSyntax(sourceText('src/main.js'));
  const loaded = new Function(
    `${source}\nreturn { GameState: GameState, createGame: createGame };`
  )();
  if (typeof loaded.createGame !== 'function') {
    throw new Error('src/main.js export missing after module strip: createGame');
  }
  return loaded;
}

var scoresModule = loadScoresModule();
var mainModule = loadMainModule();
var createScoreStore = scoresModule.createScoreStore;
var normalizeInitials = scoresModule.normalizeInitials;
var rankEntries = scoresModule.rankEntries;
var gameOverSummary = scoresModule.gameOverSummary;
var createGame = mainModule.createGame;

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

function deepEqual(actual, expected, message) {
  equal(JSON.stringify(actual), JSON.stringify(expected), message);
}

function test(name, fn) {
  try {
    fn();
    testResults.push({ name, ok: true });
  } catch (error) {
    testResults.push({ name, ok: false, error: error.message || String(error) });
  }
}

function throws(fn, errorType, message) {
  let caught = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert(caught !== null, message || 'Expected the call to throw');
  assert(
    caught instanceof errorType,
    `${message || 'Unexpected error type'}: received ${caught && caught.constructor && caught.constructor.name}`
  );
}

// A minimal in-memory stand-in for localStorage, shared across "reloads" to
// simulate persistence between page sessions.
function createMemoryStorage(initial) {
  const data = Object.assign(Object.create(null), initial || {});
  return {
    data,
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
    removeItem(key) {
      delete data[key];
    },
    clear() {
      for (const key of Object.keys(data)) {
        delete data[key];
      }
    }
  };
}

// A storage that always throws on write, simulating a quota/private-browsing
// failure after the store was constructed.
function createBrokenStorage(inner) {
  return {
    getItem(key) {
      return inner.getItem(key);
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {}
  };
}

// A storage whose getItem throws (blocked storage access).
function createBlockedStorage() {
  return {
    getItem() {
      throw new Error('SecurityError: storage blocked');
    },
    setItem() {},
    removeItem() {}
  };
}

const KEY = 'river-run.highscores.v1';

// --- normalizeInitials ---

test('normalizeInitials uppercases, strips non-alphanumerics, caps length', () => {
  equal(normalizeInitials('abc'), 'ABC');
  equal(normalizeInitials('a!b@c#1$'), 'ABC', 'default length is 3');
  equal(normalizeInitials('a!b@c#1$', { length: 4 }), 'ABC1');
  equal(normalizeInitials('abcdef', { length: 3 }), 'ABC');
  equal(normalizeInitials('zz-9', { length: 2 }), 'ZZ');
  equal(normalizeInitials('!!!'), '', 'pure punctuation normalizes to empty');
  equal(normalizeInitials(null), '');
  equal(normalizeInitials(undefined), '');
  equal(normalizeInitials(42), '42', 'numbers are coerced to strings');
});

test('normalizeInitials rejects invalid length options by falling back to 3', () => {
  equal(normalizeInitials('abcdef', { length: 0 }), 'ABC');
  equal(normalizeInitials('abcdef', { length: -2 }), 'ABC');
  equal(normalizeInitials('abcdef', { length: 1.5 }), 'ABC');
});

// --- ranking ---

test('rankEntries sorts by score descending then name ascending', () => {
  const ranked = rankEntries([
    { name: 'BOB', score: 100 },
    { name: 'ALICE', score: 500 },
    { name: 'amy', score: 100 }
  ]);
  deepEqual(
    ranked.map((entry) => [entry.name, entry.score]),
    [
      ['ALICE', 500],
      ['BOB', 100],
      ['amy', 100]
    ],
    'uppercase sorts before lowercase by code unit'
  );
  equal(ranked[0].rank, 1);
  equal(ranked[2].rank, 3);
});

test('rankEntries tie-breaking is deterministic across equal scores', () => {
  const entries = [
    { name: 'ZZZ', score: 10 },
    { name: 'AAA', score: 10 },
    { name: 'MMM', score: 10 }
  ];
  const first = rankEntries(entries);
  const second = rankEntries(entries.slice());
  deepEqual(first, second, 'identical input yields identical ranking');
  deepEqual(
    first.map((entry) => entry.name),
    ['AAA', 'MMM', 'ZZZ'],
    'name ascending breaks the tie'
  );
});

test('rankEntries keeps insertion order for fully equal entries', () => {
  const ranked = rankEntries([
    { name: 'AAA', score: 10 },
    { name: 'AAA', score: 10 }
  ]);
  equal(ranked.length, 2);
  equal(ranked[0].rank, 1);
  equal(ranked[1].rank, 2);
});

test('rankEntries drops invalid entries and assigns names to unnamed ones', () => {
  const ranked = rankEntries([
    { name: 'AAA', score: -5 },
    { name: 'BBB', score: 'not-a-number' },
    null,
    { score: 50 },
    { name: '  ', score: 10 }
  ]);
  deepEqual(
    ranked.map((entry) => [entry.name, entry.score]),
    [
      ['RUNNER 4', 50],
      ['RUNNER 5', 10]
    ],
    'invalid entries dropped; nameless entries get positional fallback names'
  );
});

// --- store capacity ---

test('createScoreStore defaults to a top-8 table', () => {
  const store = createScoreStore({ storage: createMemoryStorage() });
  equal(store.getLimit(), 8);
  for (let i = 0; i < 12; i += 1) {
    store.add(`P${i}`, i * 100);
  }
  const table = store.list();
  equal(table.length, 8, 'table caps at 8 entries');
  equal(table[0].score, 1100, 'highest score survives the cap');
  equal(table[0].name, 'P11');
  equal(table[7].score, 400, 'lowest surviving entry');
  equal(table[7].rank, 8);
});

test('createScoreStore honors a configured limit', () => {
  const store = createScoreStore({ limit: 3, storage: createMemoryStorage() });
  store.add('AAA', 1);
  store.add('BBB', 2);
  store.add('CCC', 3);
  store.add('DDD', 4);
  equal(store.list().length, 3);
  equal(store.list()[0].name, 'DDD');
});

test('store.add validates name and score like Stage 0b', () => {
  const store = createScoreStore({ storage: createMemoryStorage() });
  throws(() => store.add('', 10), TypeError, 'empty name rejected');
  throws(() => store.add('   ', 10), TypeError, 'whitespace name rejected');
  throws(() => store.add(null, 10), TypeError, 'non-string name rejected');
  throws(() => store.add('AAA', -1), RangeError, 'negative score rejected');
  throws(() => store.add('AAA', Number.NaN), RangeError, 'NaN score rejected');
  throws(() => store.add('AAA', 'x'), RangeError, 'non-numeric score rejected');
});

// --- initials entry ---

test('store.addInitials normalizes input and persists it', () => {
  const storage = createMemoryStorage();
  const store = createScoreStore({ storage });
  store.addInitials(' ab-c1 ', 250);
  const table = store.list();
  equal(table.length, 1);
  equal(table[0].name, 'ABC', 'normalized initials stored verbatim (3-char cap)');
  store.addInitials(' xy-z9 ', 500, { length: 4 });
  equal(store.list()[0].name, 'XYZ9', 'longer initials cap applies');
  equal(table[0].score, 250);
});

test('store.addInitials rejects input that normalizes to nothing', () => {
  const store = createScoreStore({ storage: createMemoryStorage() });
  throws(() => store.addInitials('!!!', 10), TypeError, 'no surviving characters rejected');
  throws(() => store.addInitials(null, 10), TypeError, 'null rejected');
  throws(() => store.addInitials('', 10), TypeError, 'empty rejected');
  throws(() => store.addInitials('AB', -1), RangeError, 'score validation still applies');
  equal(store.list().length, 0, 'rejected input leaves the table untouched');
});

// --- persistence and reload simulation ---

test('scores persist across reloads when the storage is shared', () => {
  const storage = createMemoryStorage();
  const first = createScoreStore({ storage });
  first.addInitials('AAA', 900);
  first.addInitials('BBB', 400);

  // "Reload": construct a fresh store over the same storage payload.
  const second = createScoreStore({ storage });
  const table = second.list();
  equal(table.length, 2);
  equal(table[0].name, 'AAA');
  equal(table[0].score, 900);
  equal(table[1].name, 'BBB');

  // Writes from the reloaded store keep persisting.
  second.addInitials('CCC', 100);
  const third = createScoreStore({ storage });
  equal(third.list().length, 3);
  equal(third.list()[0].name, 'AAA');
});

test('store.clear empties the table and the persisted payload', () => {
  const storage = createMemoryStorage();
  const store = createScoreStore({ storage });
  store.addInitials('AAA', 100);
  store.clear();
  equal(store.list().length, 0);
  const reloaded = createScoreStore({ storage });
  equal(reloaded.list().length, 0, 'cleared payload does not come back on reload');
});

test('unavailable storage degrades to a working memory-only table', () => {
  const store = createScoreStore({ storage: null });
  // storage: null means "no adapter"; simulate the defaultStorage probe
  // failing by passing a store built without one.
  equal(store.isPersistent(), false);
  store.addInitials('AAA', 100);
  equal(store.list().length, 1, 'memory-only mode still accepts scores');
});

test('quota failures on write do not throw or corrupt the in-memory table', () => {
  const broken = createBrokenStorage(createMemoryStorage());
  const store = createScoreStore({ storage: broken });
  store.addInitials('AAA', 100);
  store.addInitials('BBB', 200);
  const table = store.list();
  equal(table.length, 2, 'writes continue in memory despite storage failures');
  equal(table[0].name, 'BBB');
});

test('blocked getItem degrades to an empty table without throwing', () => {
  const store = createScoreStore({ storage: createBlockedStorage() });
  equal(store.list().length, 0);
  store.addInitials('AAA', 100);
  equal(store.list().length, 1, 'store remains usable after a blocked read');
});

// --- corrupt payloads ---

test('corrupt JSON payload starts clean and is overwritten by the next write', () => {
  const storage = createMemoryStorage();
  storage.setItem(KEY, '{not valid json');
  const store = createScoreStore({ storage });
  equal(store.list().length, 0, 'corrupt payload yields an empty table');
  store.addInitials('AAA', 100);
  equal(store.list().length, 1);
  // A fresh store reads back the repaired payload.
  const reloaded = createScoreStore({ storage });
  equal(reloaded.list().length, 1);
  equal(reloaded.list()[0].name, 'AAA');
});

test('wrong version or malformed payloads are treated as corrupt', () => {
  const wrongVersion = createMemoryStorage();
  wrongVersion.setItem(KEY, JSON.stringify({ version: 99, entries: [] }));
  equal(createScoreStore({ storage: wrongVersion }).list().length, 0);

  const missingEntries = createMemoryStorage();
  missingEntries.setItem(KEY, JSON.stringify({ version: 1, entries: 'nope' }));
  equal(createScoreStore({ storage: missingEntries }).list().length, 0);

  const garbage = createMemoryStorage();
  garbage.setItem(KEY, 'null');
  equal(createScoreStore({ storage: garbage }).list().length, 0);
});

test('stored entries with invalid scores are filtered on load', () => {
  const storage = createMemoryStorage();
  storage.setItem(
    KEY,
    JSON.stringify({
      version: 1,
      entries: [
        { name: 'AAA', score: 100 },
        { name: 'BBB', score: 'oops' },
        { name: 'CCC', score: -1 }
      ]
    })
  );
  const store = createScoreStore({ storage });
  equal(store.list().length, 1);
  equal(store.list()[0].name, 'AAA');
});

// --- game-over presentation ---

test('gameOverSummary reports rank, high score, and miss cases', () => {
  const table = [
    { name: 'AAA', score: 300 },
    { name: 'BBB', score: 200 }
  ];
  const top = gameOverSummary(table, 300);
  equal(top.rank, 1);
  equal(top.madeCut, true);
  equal(top.isNewHighScore, true);
  equal(top.lines[1], 'NEW HIGH SCORE');

  const middle = gameOverSummary(table, 200);
  equal(middle.rank, 2);
  equal(middle.isNewHighScore, false);
  equal(middle.lines[1], 'RANK 2 OF 2');

  const miss = gameOverSummary(table, 50);
  equal(miss.madeCut, false);
  equal(miss.rank, null);
  equal(miss.lines[1], 'NO HIGH SCORE THIS RUN');

  const empty = gameOverSummary([], 0);
  equal(empty.rank, 1);
  equal(empty.isNewHighScore, true, 'first score on an empty table is a high score');
});

// --- state machine integration ---

test('score store drives the game-over hook like the app composition', () => {
  const storage = createMemoryStorage();
  const store = createScoreStore({ storage });
  let gameOverPayload = null;
  let scoreTablePayload = null;

  const game = createGame({
    onStart(run) {
      game.setScoreTable(store.list());
    },
    onGameOver(payload) {
      gameOverPayload = payload;
      store.addInitials('AAA', payload.score);
    },
    onScoreTable(entries, payload) {
      scoreTablePayload = { entries, state: payload.state };
    }
  });

  game.start({ level: 1, scoreTable: store.list() });
  game.addScore(120);
  game.addScore(30);
  game.gameOver();

  equal(gameOverPayload.score, 150);
  equal(Array.isArray(gameOverPayload.scoreTable), true, 'game-over payload carries the score table');
  // gameOver() does not re-emit onScoreTable; the last emission came from
  // the final addScore while still running.
  equal(scoreTablePayload.state, 'running');

  const table = store.list();
  equal(table.length, 1);
  equal(table[0].name, 'AAA');
  equal(table[0].score, 150);

  const summary = gameOverSummary(store.list(), gameOverPayload.score);
  equal(summary.isNewHighScore, true);

  // A second, lower run persists below the first and reloads correctly.
  game.restart({ level: 1 });
  game.addScore(10);
  game.gameOver();
  const reloaded = createScoreStore({ storage });
  equal(reloaded.list().length, 2);
  equal(reloaded.list()[0].score, 150);
  equal(reloaded.list()[1].score, 10);
});

const failures = testResults.filter((result) => !result.ok);
for (const result of testResults) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.ok ? '' : `: ${result.error}`}`);
}
console.log(`${testResults.length - failures.length}/${testResults.length} scores tests passed`);
if (failures.length) {
  throw new Error(`${failures.length} scores test(s) failed`);
}