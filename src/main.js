/**
 * Stage 0b application state machine.
 *
 * This module intentionally owns only lifecycle and score-table coordination.
 * Rendering, course generation, audio, and persistence belong to later stages.
 */

export const GameState = Object.freeze({
  Boot: 'boot',
  Running: 'running',
  GameOver: 'gameOver'
});

const DEFAULT_TRANSITIONS = Object.freeze({
  [GameState.Boot]: Object.freeze({ start: GameState.Running }),
  [GameState.Running]: Object.freeze({
    level: GameState.Running,
    score: GameState.Running,
    update: GameState.Running,
    gameOver: GameState.GameOver
  }),
  [GameState.GameOver]: Object.freeze({
    restart: GameState.Running,
    start: GameState.Running,
    level: GameState.GameOver,
    score: GameState.GameOver,
    update: GameState.GameOver
  })
});

function copyScoreTable(entries) {
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.map((entry, index) => ({
    rank: Number.isFinite(entry.rank) ? entry.rank : index + 1,
    name: typeof entry.name === 'string' ? entry.name : `RUNNER ${index + 1}`,
    score: Number.isFinite(entry.score) ? entry.score : 0
  }));
}

function validateLevel(level) {
  if (!Number.isInteger(level) || level < 1) {
    throw new RangeError(`Level must be a positive integer, received: ${level}`);
  }
  return level;
}

function validateScore(score) {
  if (!Number.isFinite(score) || score < 0) {
    throw new RangeError(`Score must be a finite non-negative number, received: ${score}`);
  }
  return score;
}

function emit(hook, ...args) {
  if (typeof hook === 'function') {
    hook(...args);
  }
}

/**
 * Create a testable game controller without constructing Three.js objects.
 *
 * Hooks are optional and may throw independently. State and score changes are
 * committed before lifecycle hooks run, preventing a bad hook from corrupting
 * the controller's visible state.
 */
export function createGame(options = {}) {
  const {
    transitions = DEFAULT_TRANSITIONS,
    onStart,
    onGameOver,
    onLevel,
    onScoreTable
  } = options;

  let state = GameState.Boot;
  let level = 1;
  let score = 0;
  let scoreTable = [];

  function transition(action) {
    const allowed = transitions[state] || {};
    const next = allowed[action];
    if (!next) {
      throw new Error(`Invalid ${action} transition from ${state}`);
    }
    state = next;
  }

  function emitLevel() {
    emit(onLevel, { level, state });
  }

  function emitScoreTable() {
    emit(onScoreTable, scoreTable.slice(), { score, state });
  }

  function startRun(run = {}) {
    if (state !== GameState.Boot) {
      throw new Error(`Cannot start from ${state}`);
    }
    if (run.level !== undefined) {
      level = validateLevel(run.level);
    }
    score = 0;
    scoreTable = copyScoreTable(run.scoreTable);
    transition('start');
    if (state !== GameState.Running) {
      throw new Error(`Start did not enter ${GameState.Running}`);
    }

    emit(onStart, { level, score, scoreTable: scoreTable.slice() });
    emitLevel();
    emitScoreTable();
  }

  const game = {
    getState() {
      return state;
    },
    getLevel() {
      return level;
    },
    getScore() {
      return score;
    },
    getScoreTable() {
      return scoreTable.map((entry) => ({ ...entry }));
    },
    start(run = {}) {
      if (state === GameState.Boot) {
        startRun(run);
        return game;
      }
      if (state === GameState.GameOver) {
        game.restart(run);
        return game;
      }
      throw new Error(`Cannot start from ${state}`);
    },
    restart(run = {}) {
      if (state !== GameState.GameOver) {
        throw new Error(`Cannot restart from ${state}`);
      }
      level = run.level === undefined ? level : validateLevel(run.level);
      score = 0;
      scoreTable = copyScoreTable(run.scoreTable);
      transition('restart');
      emit(onStart, { level, score, scoreTable: scoreTable.slice() });
      emitLevel();
      emitScoreTable();
      return game;
    },
    setLevel(nextLevel) {
      const checkedLevel = validateLevel(nextLevel);
      transition('level');
      level = checkedLevel;
      emitLevel();
      return game;
    },
    addScore(points) {
      const checkedPoints = validateScore(points);
      transition('score');
      score += checkedPoints;
      emitScoreTable();
      return game;
    },
    setScoreTable(entries) {
      transition('score');
      scoreTable = copyScoreTable(entries);
      emitScoreTable();
      return game;
    },
    update(deltaSeconds) {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
        throw new RangeError(`Delta seconds must be finite and non-negative, received: ${deltaSeconds}`);
      }
      transition('update');
      // Stage 1 will replace this no-op with simulation updates.
      return game;
    },
    gameOver() {
      transition('gameOver');
      emit(onGameOver, { score, level, scoreTable: scoreTable.slice() });
      return game;
    }
  };

  return game;
}

export default createGame;
