/**
 * In-memory score table for Stage 0b.
 *
 * Persistence is deliberately absent. Stage 1 can replace these methods with
 * a storage adapter while retaining the same public shape.
 */
export function createScoreStore(options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10;
  let entries = normalize(options.entries || []);

  function normalize(items) {
    return items
      .filter((entry) => entry && Number.isFinite(entry.score) && entry.score >= 0)
      .map((entry, index) => ({
        rank: Number.isFinite(entry.rank) ? entry.rank : index + 1,
        name: typeof entry.name === 'string' && entry.name ? entry.name : `RUNNER ${index + 1}`,
        score: entry.score
      }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  return {
    list() {
      return entries.map((entry) => ({ ...entry }));
    },
    add(name, score) {
      if (typeof name !== 'string' || !name.trim()) {
        throw new TypeError('Score name must be a non-empty string');
      }
      if (!Number.isFinite(score) || score < 0) {
        throw new RangeError('Score must be a finite non-negative number');
      }
      entries = normalize([...entries, { name: name.trim(), score }]);
      return entries.map((entry) => ({ ...entry }));
    },
    clear() {
      entries = [];
      return [];
    }
  };
}

export default createScoreStore;
