
const FRAME_SIZE = 2048;
const HOP_SECONDS = 0.01;

const MIN_BPM = 60;
const MAX_BPM = 200;

// When two tempo peaks are close, prefer the faster plausible tempo.
// This helps prevent 160 BPM from being reported as 80 BPM.
const FASTER_TEMPO_THRESHOLD = 0.82;

function fft(real: Float64Array, imag: Float64Array) {
  const n = real.length;

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;

    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }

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

type TempoCandidate = {
  bpm: number;
  confidence: number;
  lag: number;
};

export function detectBpm(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
) {
  const length = Math.min(left.length, right.length);

  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    length < sampleRate * 5
  ) {
    return { bpm: 0, confidence: 0 };
  }

  const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
  const frameRate = sampleRate / hop;

  const real = new Float64Array(FRAME_SIZE);
  const imag = new Float64Array(FRAME_SIZE);
  const previous = new Float64Array(FRAME_SIZE / 2);
  const window = new Float64Array(FRAME_SIZE);

  for (let i = 0; i < FRAME_SIZE; i++) {
    window[i] =
      0.5 -
      0.5 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
  }

  const onset: number[] = [];

  // 1. Spectral flux onset detection.
  for (
    let start = 0;
    start + FRAME_SIZE <= length;
    start += hop
  ) {
    for (let i = 0; i < FRAME_SIZE; i++) {
      real[i] =
        ((left[start + i] + right[start + i]) * 0.5) *
        window[i];

      imag[i] = 0;
    }

    fft(real, imag);

    let flux = 0;

    for (let bin = 2; bin < FRAME_SIZE / 2; bin++) {
      const magnitude = Math.hypot(real[bin], imag[bin]);
      const difference = magnitude - previous[bin];

      if (difference > 0) {
        flux += difference;
      }

      previous[bin] = magnitude;
    }

    onset.push(flux);
  }

  if (onset.length < frameRate * 3) {
    return { bpm: 0, confidence: 0 };
  }

  // 2. Remove slow changes from the onset envelope.
  const centered = onset.map((value, i) => {
    const from = Math.max(0, i - 5);
    const to = Math.min(onset.length, i + 6);

    let local = 0;

    for (let j = from; j < to; j++) {
      local += onset[j];
    }

    const average = local / (to - from);

    return Math.max(0, value - average);
  });

  // 3. Normalized autocorrelation.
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

    if (energyA <= 0 || energyB <= 0) {
      return 0;
    }

    return cross / Math.sqrt(energyA * energyB);
  };

  const minLag = Math.floor((60 * frameRate) / MAX_BPM);
  const maxLag = Math.ceil((60 * frameRate) / MIN_BPM);

  const scores: number[] = [];

  for (let lag = minLag; lag <= maxLag; lag++) {
    scores.push(correlation(lag));
  }

  // 4. Find local tempo peaks and interpolate their positions.
  const candidates: TempoCandidate[] = [];

  for (let i = 0; i < scores.length; i++) {
    const current = scores[i];
    const previousScore = i > 0 ? scores[i - 1] : 0;
    const nextScore =
      i + 1 < scores.length ? scores[i + 1] : 0;

    // Keep local maxima. The strict right comparison avoids
    // counting both sides of a flat peak.
    if (
      current < previousScore ||
      current <= nextScore ||
      current < 0.08
    ) {
      continue;
    }

    const denominator =
      previousScore - 2 * current + nextScore;

    let offset = 0;

    if (Math.abs(denominator) > 1e-12) {
      offset = 0.5 * (previousScore - nextScore) / denominator;
      offset = Math.max(-0.5, Math.min(0.5, offset));
    }

    const integerLag = minLag + i;
    const refinedLag = integerLag + offset;

    if (refinedLag <= 0) {
      continue;
    }

    const bpm = (60 * frameRate) / refinedLag;

    if (bpm < MIN_BPM || bpm > MAX_BPM) {
      continue;
    }

    candidates.push({
      bpm,
      confidence: current,
      lag: refinedLag,
    });
  }

  if (candidates.length === 0) {
    return { bpm: 0, confidence: 0 };
  }

  // 5. Find the strongest rhythm peak.
  const strongest = candidates.reduce((best, candidate) =>
    candidate.confidence > best.confidence
      ? candidate
      : best,
  );

  // 6. Resolve half-time / double-time ambiguity.
  // If a faster peak has at least 82% of the strongest peak's
  // confidence, prefer it. This is a deliberate tempo preference,
  // not a guarantee of the artist's intended beat interpretation.
  const plausibleFaster = candidates.filter(
    (candidate) =>
      candidate.bpm > strongest.bpm &&
      candidate.confidence >=
        strongest.confidence * FASTER_TEMPO_THRESHOLD,
  );

  const selected =
    plausibleFaster.length > 0
      ? plausibleFaster.reduce((fastest, candidate) =>
          candidate.bpm > fastest.bpm
            ? candidate
            : fastest,
        )
      : strongest;

  return {
    bpm: selected.bpm,
    confidence: selected.confidence,
  };
}
