
const FRAME = 2048;
const HOP_SECONDS = 0.01;

function fft(real: Float64Array, imag: Float64Array) {
  const n = real.length;

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;

    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;

    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr0 = Math.cos(angle);
    const wi0 = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;

      for (let j = 0; j < len / 2; j++) {
        const u = i + j;
        const v = u + len / 2;

        const vr = real[v] * wr - imag[v] * wi;
        const vi = real[v] * wi + imag[v] * wr;

        real[v] = real[u] - vr;
        imag[v] = imag[u] - vi;
        real[u] += vr;
        imag[u] += vi;

        const next = wr * wr0 - wi * wi0;
        wi = wr * wi0 + wi * wr0;
        wr = next;
      }
    }
  }
}

export function detectBpm(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
) {
  const length = Math.min(left.length, right.length);

  if (sampleRate <= 0 || length < sampleRate * 5) {
    return { bpm: 0, confidence: 0 };
  }

  const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
  const frameRate = sampleRate / hop;

  const real = new Float64Array(FRAME);
  const imag = new Float64Array(FRAME);
  const previous = new Float64Array(FRAME / 2);
  const onset: number[] = [];

  for (let start = 0; start + FRAME <= length; start += hop) {
    for (let i = 0; i < FRAME; i++) {
      const window =
        0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));

      real[i] =
        ((left[start + i] + right[start + i]) * 0.5) * window;

      imag[i] = 0;
    }

    fft(real, imag);

    let flux = 0;

    for (let bin = 2; bin < FRAME / 2; bin++) {
      const magnitude = Math.hypot(real[bin], imag[bin]);
      const difference = magnitude - previous[bin];

      if (difference > 0) flux += difference;

      previous[bin] = magnitude;
    }

    onset.push(flux);
  }

  if (onset.length < frameRate * 3) {
    return { bpm: 0, confidence: 0 };
  }

  // Remove slow changes in the onset envelope.
  const centered = onset.map((value, i) => {
    const from = Math.max(0, i - 5);
    const to = Math.min(onset.length, i + 6);

    let local = 0;

    for (let j = from; j < to; j++) {
      local += onset[j];
    }

    return Math.max(0, value - local / (to - from));
  });

  const correlation = (lag: number) => {
    let cross = 0;
    let energyA = 0;
    let energyB = 0;

    for (let i = lag; i < centered.length; i++) {
      const a = centered[i];
      const b = centered[i - lag];

      cross += a * b;
      energyA += a * a;
      energyB += b * b;
    }

    return energyA > 0 && energyB > 0
      ? cross / Math.sqrt(energyA * energyB)
      : 0;
  };

  const minLag = Math.floor((60 * frameRate) / 200);
  const maxLag = Math.ceil((60 * frameRate) / 60);

  let bestLag = 0;
  let bestScore = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const score = correlation(lag);

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (!bestLag || bestScore < 0.08) {
    return { bpm: 0, confidence: 0 };
  }

  // Sub-frame peak interpolation.
  const leftScore =
    bestLag > minLag ? correlation(bestLag - 1) : bestScore;

  const rightScore =
    bestLag < maxLag ? correlation(bestLag + 1) : bestScore;

  const denominator =
    leftScore - 2 * bestScore + rightScore;

  const offset =
    Math.abs(denominator) > 1e-12
      ? Math.max(
          -0.5,
          Math.min(
            0.5,
            0.5 * (leftScore - rightScore) / denominator,
          ),
        )
      : 0;

  const bpm = (60 * frameRate) / (bestLag + offset);

  return {
    bpm,
    confidence: bestScore,
  };
}
