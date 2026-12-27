/**
 * Brings one person's sound to the level the model knows: a whisper is lifted, a shouting microphone is lowered. One per person;
 * the level falls slowly, so the end of a word is not pumped up. samples: Float32Array, changed in place.
 */
export function createLevel({ target = 0.1, most = 30, least = 0.3, floor = 0.0006 } = {}) {
  let level = 0;
  return (samples) => {
    let e = 0; for (const v of samples) e += v * v;
    level = Math.max(Math.sqrt(e / Math.max(1, samples.length)), level * 0.9);
    if (level <= floor) return samples;                      // silence stays silence
    const gain = Math.min(most, Math.max(least, target / level));
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
    return samples;
  };
}
