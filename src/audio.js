/**
 * Audio boundary for Stage 0b.
 *
 * No AudioContext is created until Stage 1 explicitly requests playback.
 * Keeping this module side-effect free makes offline loading and testing easy.
 */
export function createAudio(options = {}) {
  const volume = typeof options.volume === 'number' ? options.volume : 0.7;
  let muted = Boolean(options.muted);

  function applyVolume(_gainNode) {
    // Stage 1 can connect generated gain nodes here.
  }

  return {
    getVolume() {
      return muted ? 0 : volume;
    },
    isMuted() {
      return muted;
    },
    setMuted(nextMuted) {
      muted = Boolean(nextMuted);
    },
    play(_name, _options) {
      // Intentionally silent in Stage 0b.
      return false;
    },
    dispose() {
      // No resources are allocated by this placeholder.
    },
    applyVolume
  };
}

export default createAudio;
