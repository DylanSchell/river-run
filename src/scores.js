/**
 * Persistent arcade high-score table for Stage 1.
 *
 * Stage 0b shipped an in-memory-only table. Stage 1 keeps the exact public
 * shape (`createScoreStore(options) -> { list, add, clear }`) and adds:
 *
 * - localStorage persistence behind a guarded adapter, so unavailable
 *   storage (private browsing, quota errors) degrades to memory-only and
 *   corrupt payloads degrade to an empty table instead of throwing.
 * - arcade initials entry: `normalizeInitials` validates/normalizes input to
 *   A-Z and 0-9, and `addInitials` records through the same validated path
 *   as `add`.
 * - deterministic ranking: higher score first, then name by code unit order
 *   (not locale-dependent), with equal entries kept in insertion order.
 * - `gameOverSummary` for the game-over presentation: rank, whether the run
 *   made the cut, whether it is a new high score, and HUD-ready lines.
 *
 * The table defaults to the top 8 entries (Stage 1 acceptance) but remains
 * configurable through `options.limit`.
 */

const DEFAULT_LIMIT = 8;
const DEFAULT_STORAGE_KEY = 'river-run.highscores.v1';
const DEFAULT_INITIALS_LENGTH = 3;
const STORAGE_FORMAT_VERSION = 1;

/**
 * Normalize arbitrary text into arcade initials: uppercase, letters and
 * digits only, truncated to `length`. Returns '' when nothing survives,
 * letting callers decide the fallback (the store throws; UI may default).
 *
 * @param {unknown} input
 * @param {{ length?: number }} [options]
 * @returns {string}
 */
export function normalizeInitials(input, options = {}) {
  const length =
    Number.isInteger(options.length) && options.length > 0
      ? options.length
      : DEFAULT_INITIALS_LENGTH;
  if (input === null || input === undefined) {
    return '';
  }
  return String(input)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, length);
}

/**
 * Deterministic ordering: score descending, then name ascending by code
 * units. `Array.prototype.sort` is stable, so entries with equal score and
 * name keep insertion order. No locale-sensitive comparison is used.
 */
function compareEntries(a, b) {
  if (a.score !== b.score) {
    return b.score - a.score;
  }
  if (a.name < b.name) {
    return -1;
  }
  if (a.name > b.name) {
    return 1;
  }
  return 0;
}

function sanitizeEntry(entry, fallbackName) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  if (!Number.isFinite(entry.score) || entry.score < 0) {
    return null;
  }
  const name =
    typeof entry.name === 'string' && entry.name.trim()
      ? entry.name.trim()
      : fallbackName;
  return { name, score: entry.score };
}

/**
 * Build the ranked, capped table. Exported for reuse by hosts that hold a
 * raw entry list (for example the state machine's score-table hook).
 */
export function rankEntries(entries, limit = DEFAULT_LIMIT) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
  return entries
    .map((entry, index) => sanitizeEntry(entry, `RUNNER ${index + 1}`))
    .filter((entry) => entry !== null)
    .sort(compareEntries)
    .slice(0, cap)
    .map((entry, index) => ({
      rank: index + 1,
      name: entry.name,
      score: entry.score
    }));
}

/**
 * Game-over presentation helper: tells the host where the finished run
 * landed and produces HUD-ready lines. Pure and synchronous so it can be
 * unit-tested headlessly.
 *
 * @param {Array<{name: string, score: number}>} entries ranked table
 * @param {number} score the final run score
 */
export function gameOverSummary(entries, score) {
  const table = rankEntries(Array.isArray(entries) ? entries : [], Number.MAX_SAFE_INTEGER);
  const ranked = Number.isFinite(score) && score >= 0 ? score : 0;
  const index = table.findIndex((entry) => entry.score === ranked);
  // An empty table always makes the cut: the first score is a high score.
  const madeCut = table.length === 0 || index !== -1;
  const rank = madeCut ? (index === -1 ? 1 : index + 1) : null;
  const lines = [`GAME OVER — SCORE ${ranked}`];
  if (madeCut) {
    if (index === -1 || index === 0) {
      lines.push('NEW HIGH SCORE');
    } else {
      lines.push(`RANK ${index + 1} OF ${table.length}`);
    }
  } else {
    lines.push('NO HIGH SCORE THIS RUN');
  }
  return {
    score: ranked,
    rank,
    madeCut,
    isNewHighScore: madeCut && (index === -1 || index === 0),
    lines
  };
}

function defaultStorage() {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== 'function') {
      return null;
    }
    // Probe writability once; private browsing modes can expose localStorage
    // but throw on setItem.
    const probe = '__river_run_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch (error) {
    return null;
  }
}

function readStoredPayload(storage, key) {
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    return { entries: [], corrupt: false };
  }
  if (typeof raw !== 'string' || raw === '') {
    return { entries: [], corrupt: false };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { entries: [], corrupt: true };
  }
  if (!data || data.version !== STORAGE_FORMAT_VERSION || !Array.isArray(data.entries)) {
    return { entries: [], corrupt: true };
  }
  return { entries: data.entries, corrupt: false };
}

/**
 * Create the score store.
 *
 * @param {object} [options]
 * @param {number} [options.limit=8] table capacity (top-N).
 * @param {Array} [options.entries] seed entries (used when storage is empty
 *   or unavailable; previously accepted and still honored).
 * @param {string} [options.storageKey] localStorage key.
 * @param {object} [options.storage] storage adapter override, mainly for
 *   tests; must implement getItem/setItem/removeItem.
 */
export function createScoreStore(options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LIMIT;
  const storageKey =
    typeof options.storageKey === 'string' && options.storageKey
      ? options.storageKey
      : DEFAULT_STORAGE_KEY;
  const storage =
    options.storage !== undefined && options.storage !== null
      ? options.storage
      : defaultStorage();

  let entries = [];

  function loadFromStorage() {
    const seed = Array.isArray(options.entries) ? options.entries : [];
    if (!storage) {
      entries = rankEntries(seed, limit);
      return;
    }
    const { entries: stored, corrupt } = readStoredPayload(storage, storageKey);
    if (corrupt) {
      // Corrupt payload: start clean and overwrite on the next write.
      entries = rankEntries(seed, limit);
      return;
    }
    entries = stored.length ? rankEntries(stored, limit) : rankEntries(seed, limit);
  }

  function persist() {
    if (!storage) {
      return;
    }
    try {
      storage.setItem(
        storageKey,
        JSON.stringify({ version: STORAGE_FORMAT_VERSION, entries })
      );
    } catch (error) {
      // Quota or access errors must not break the game; stay in memory.
    }
  }

  function addEntry(name, score) {
    if (typeof name !== 'string' || !name.trim()) {
      throw new TypeError('Score name must be a non-empty string');
    }
    if (!Number.isFinite(score) || score < 0) {
      throw new RangeError('Score must be a finite non-negative number');
    }
    entries = rankEntries([...entries, { name: name.trim(), score }], limit);
    persist();
    return entries.map((entry) => ({ ...entry }));
  }

  loadFromStorage();

  return {
    /** Ranked copy of the persisted table. */
    list() {
      return entries.map((entry) => ({ ...entry }));
    },
    /** Record a score with an arbitrary (trimmed) name. Persisted. */
    add(name, score) {
      return addEntry(name, score);
    },
    /**
     * Record a score from arcade initials input. The initials are
     * normalized (A-Z/0-9, uppercase, capped); an input that normalizes to
     * nothing throws TypeError. Persisted.
     */
    addInitials(initials, score, initialsOptions = {}) {
      const normalized = normalizeInitials(initials, initialsOptions);
      if (!normalized) {
        throw new TypeError('Initials must contain at least one letter or digit');
      }
      return addEntry(normalized, score);
    },
    /** Drop the table and clear persisted storage. */
    clear() {
      entries = [];
      persist();
      return [];
    },
    /** True when writes reach localStorage (false when memory-only). */
    isPersistent() {
      return storage !== null;
    },
    /** Capacity of the table. */
    getLimit() {
      return limit;
    }
  };
}

export default createScoreStore;