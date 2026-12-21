const FFT_SIZE = 16384;
const HALF_SIZE = FFT_SIZE / 2;
const MAX_FRAMES = 240;
const MIN_DURATION_SECONDS = 5;
const MIN_FREQUENCY = 45;
const MAX_FREQUENCY = 5000;
const MIN_NOTE = 28;
const MAX_NOTE = 100;
const KEY_WINDOW_SECONDS = 12;
const KEY_WINDOW_STEP_SECONDS = 6;

const NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "A♭", "A", "B♭", "B",
];

const PROFILES = {
  major: [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09,
    2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
  ],
  minor: [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53,
    2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
  ],
};

type KeyMode = "major" | "minor";

type KeyCandidate = {
  key: string;
  score: number;
  profile: number;
  modeEvidence: number;
  bassRoot: number;
};

type KeyFrame = {
  time: number;
  chroma: Float64Array;
  bass: Float64Array;
  rms: number;
};

export type KeyDetection = {
  key: string;
  confidence: number;
  margin: number;
  frames: number;
  changes: string;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function mean(values: Float64Array) {
  let total = 0;
  for (let i = 0; i < values.length; i++) total += values[i];
  return total / Math.max(1, values.length);
}

function standardDeviation(values: Float64Array) {
  const average = mean(values);
  let total = 0;
  for (let i = 0; i < values.length; i++)
    total += (values[i] - average) ** 2;
  return Math.sqrt(total / Math.max(1, values.length));
}

function fft(real: Float64Array, imag: Float64Array) {
  for (let i = 1, j = 0; i < FFT_SIZE; i++) {
    let bit = HALF_SIZE;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;

    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }

  for (let length = 2; length <= FFT_SIZE; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepReal = Math.cos(angle);
    const stepImag = Math.sin(angle);

    for (let start = 0; start < FFT_SIZE; start += length) {
      let wr = 1;
      let wi = 0;

      for (let j = 0; j < length / 2; j++) {
        const even = start + j;
        const odd = even + length / 2;
        const oddReal = real[odd] * wr - imag[odd] * wi;
        const oddImag = real[odd] * wi + imag[odd] * wr;

        real[odd] = real[even] - oddReal;
        imag[odd] = imag[even] - oddImag;
        real[even] += oddReal;
        imag[even] += oddImag;

        const nextReal = wr * stepReal - wi * stepImag;
        wi = wr * stepImag + wi * stepReal;
        wr = nextReal;
      }
    }
  }
}

function analyzeChannel(
  data: Float32Array,
  start: number,
  window: Float64Array,
  real: Float64Array,
  imag: Float64Array,
  power: Float64Array,
) {
  let average = 0;
  for (let i = 0; i < FFT_SIZE; i++) average += data[start + i];
  average /= FFT_SIZE;

  for (let i = 0; i < FFT_SIZE; i++) {
    real[i] = (data[start + i] - average) * window[i];
    imag[i] = 0;
  }

  fft(real, imag);

  for (let bin = 1; bin <= HALF_SIZE; bin++)
    power[bin] = real[bin] ** 2 + imag[bin] ** 2;
}

function correlation(
  chroma: Float64Array,
  profile: readonly number[],
  tonic: number,
) {
  const averageChroma = mean(chroma);
  let averageProfile = 0;
  for (const value of profile) averageProfile += value;
  averageProfile /= profile.length;

  let dot = 0;
  let energyChroma = 0;
  let energyProfile = 0;

  for (let degree = 0; degree < 12; degree++) {
    const x = chroma[(tonic + degree) % 12] - averageChroma;
    const y = profile[degree] - averageProfile;
    dot += x * y;
    energyChroma += x * x;
    energyProfile += y * y;
  }

  return energyChroma > 0 && energyProfile > 0
    ? dot / Math.sqrt(energyChroma * energyProfile)
    : 0;
}

function scoreKeys(chroma: Float64Array, bass: Float64Array) {
  const maxChroma = Math.max(...chroma);
  const maxBass = Math.max(...bass);
  const candidates: KeyCandidate[] = [];

  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as const) {
      const profileScore = correlation(chroma, PROFILES[mode], tonic);
      const majorThird = chroma[(tonic + 4) % 12];
      const minorThird = chroma[(tonic + 3) % 12];
      const thirdTotal = majorThird + minorThird + 1e-9;
      const majorMinorEvidence = (majorThird - minorThird) / thirdTotal;
      const modeEvidence =
        mode === "major" ? majorMinorEvidence : -majorMinorEvidence;
      const tonicBass = maxBass > 1e-9 ? bass[tonic] : 0;
      const third = (tonic + (mode === "major" ? 4 : 3)) % 12;
      const fifth = (tonic + 7) % 12;
      const triadSupport =
        chroma[tonic] +
        0.75 * chroma[third] +
        0.35 * chroma[fifth];

      // Keep the candidate formula validated by the V2 regression suite.
      // V3 changes the temporal aggregation, not these key-profile weights.
      const score =
        0.68 * profileScore +
        0.22 * modeEvidence +
        0.07 * tonicBass +
        0.03 * triadSupport;

      candidates.push({
        key: NOTE_NAMES[tonic] + " " + mode,
        score,
        profile: profileScore,
        modeEvidence,
        bassRoot: tonicBass,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function analyzeWindow(frames: KeyFrame[]) {
  const maxRms = Math.max(...frames.map((frame) => frame.rms));
  if (maxRms <= 1e-8) return null;

  const chroma = new Float64Array(12);
  const bass = new Float64Array(12);
  let totalWeight = 0;
  let usedFrames = 0;

  for (const frame of frames) {
    if (frame.rms < maxRms * 0.05) continue;

    // A square-root level weight prevents quiet gaps from dominating,
    // without letting the loudest transient own the entire window.
    const weight = Math.sqrt(clamp(frame.rms / maxRms, 0.05, 1));
    for (let pitch = 0; pitch < 12; pitch++) {
      chroma[pitch] += frame.chroma[pitch] * weight;
      bass[pitch] += frame.bass[pitch] * weight;
    }
    totalWeight += weight;
    usedFrames++;
  }

  if (usedFrames < 3 || totalWeight <= 0) return null;

  for (let pitch = 0; pitch < 12; pitch++) {
    chroma[pitch] /= totalWeight;
    bass[pitch] /= totalWeight;
  }

  const chromaTotal = chroma.reduce((sum, value) => sum + value, 0);
  const bassTotal = bass.reduce((sum, value) => sum + value, 0);
  if (chromaTotal <= 1e-9) return null;

  for (let pitch = 0; pitch < 12; pitch++) {
    chroma[pitch] /= chromaTotal;
    if (bassTotal > 1e-9) bass[pitch] /= bassTotal;
  }

  const contrast = standardDeviation(chroma);
  const maxPitch = Math.max(...chroma);
  const activePitchClasses = chroma.filter(
    (value) => value >= maxPitch * 0.08,
  ).length;

  if (contrast < 0.012 || activePitchClasses < 3) return null;

  const candidates = scoreKeys(chroma, bass);
  const best = candidates[0];
  const runnerUp = candidates[1];
  const margin = Math.max(0, best.score - runnerUp.score);

  const profileQuality = clamp((best.profile - 0.05) / 0.75, 0, 1);
  const marginQuality = clamp(margin / 0.18, 0, 1);
  const modeQuality = clamp(Math.abs(best.modeEvidence), 0, 1);
  const bassQuality = clamp(best.bassRoot, 0, 1);
  const confidence = clamp(
    0.30 * profileQuality +
      0.30 * marginQuality +
      0.22 * modeQuality +
      0.18 * bassQuality,
    0,
    1,
  );

  if (best.profile < 0.08 || (margin < 0.008 && confidence < 0.2))
    return null;

  return {
    key: best.key,
    confidence,
    margin,
    profile: best.profile,
    frames: usedFrames,
  };
}

/**
 * Detects the dominant musical key across overlapping time windows.
 * Local windows preserve key changes instead of averaging different
 * sections into a misleading global chroma vector.
 *
 * Confidence is an evidence score, not a statistical probability.
 */
export function detectKey(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): KeyDetection {
  const length = Math.min(left.length, right.length);
  const empty: KeyDetection = {
    key: "",
    confidence: 0,
    margin: 0,
    frames: 0,
    changes: "",
  };

  if (
    !Number.isFinite(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 192000 ||
    length < sampleRate * MIN_DURATION_SECONDS ||
    length < FFT_SIZE
  ) {
    return empty;
  }

  const duration = length / sampleRate;
  const window = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++)
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));

  const leftReal = new Float64Array(FFT_SIZE);
  const leftImag = new Float64Array(FFT_SIZE);
  const rightReal = new Float64Array(FFT_SIZE);
  const rightImag = new Float64Array(FFT_SIZE);
  const leftPower = new Float64Array(HALF_SIZE + 1);
  const rightPower = new Float64Array(HALF_SIZE + 1);

  const availableFrames =
    Math.floor((length - FFT_SIZE) / (FFT_SIZE / 2)) + 1;
  const frameCount = Math.min(MAX_FRAMES, availableFrames);
  if (frameCount < 3) return empty;

  const frames: KeyFrame[] = [];
  let maxRms = 0;

  for (let frame = 0; frame < frameCount; frame++) {
    const start =
      frameCount === 1
        ? 0
        : Math.round((frame * (length - FFT_SIZE)) / (frameCount - 1));

    let square = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      square +=
        (left[start + i] ** 2 + right[start + i] ** 2) * 0.5;
    }
    const rms = Math.sqrt(square / FFT_SIZE);
    maxRms = Math.max(maxRms, rms);

    analyzeChannel(
      left, start, window, leftReal, leftImag, leftPower,
    );
    analyzeChannel(
      right, start, window, rightReal, rightImag, rightPower,
    );

    const noteEnergy = new Float64Array(MAX_NOTE + 1);
    const noteWeight = new Float64Array(MAX_NOTE + 1);

    for (let bin = 1; bin <= HALF_SIZE; bin++) {
      const frequency = (bin * sampleRate) / FFT_SIZE;
      if (frequency < MIN_FREQUENCY) continue;
      if (frequency > MAX_FREQUENCY) break;

      const midi = 69 + 12 * Math.log2(frequency / 440);
      const note = Math.round(midi);
      if (note < MIN_NOTE || note > MAX_NOTE) continue;

      const cents = Math.abs(midi - note) * 100;
      if (cents > 48) continue;

      const tuningWeight = 1 - cents / 50;
      const magnitude = Math.sqrt(
        (leftPower[bin] + rightPower[bin]) * 0.5,
      );

      noteEnergy[note] += magnitude * tuningWeight;
      noteWeight[note] += tuningWeight;
    }

    const chroma = new Float64Array(12);
    const bass = new Float64Array(12);

    for (let note = MIN_NOTE; note <= MAX_NOTE; note++) {
      if (noteWeight[note] <= 0) continue;

      const energy = noteEnergy[note] / noteWeight[note];
      const octaveWeight = note < 55 ? 1.25 : note > 80 ? 0.85 : 1;
      chroma[note % 12] += energy * octaveWeight;
      // Keep the same bass register for every pitch class.
      // MIDI 59 (B3) includes the upper bass octave for all 12 roots.
      if (note <= 59) bass[note % 12] += energy;
    }

    const chromaTotal = chroma.reduce((sum, value) => sum + value, 0);
    const bassTotal = bass.reduce((sum, value) => sum + value, 0);
    if (chromaTotal <= 1e-12) continue;

    for (let pitch = 0; pitch < 12; pitch++) {
      chroma[pitch] /= chromaTotal;
      if (bassTotal > 1e-12) bass[pitch] /= bassTotal;
    }

    frames.push({
      time: start / sampleRate,
      chroma,
      bass,
      rms,
    });
  }

  if (frames.length < 3 || maxRms <= 1e-8) return empty;

  const windowSeconds = Math.min(KEY_WINDOW_SECONDS, duration);
  const stepSeconds = Math.min(KEY_WINDOW_STEP_SECONDS, windowSeconds / 2);
  const finalStart = Math.max(0, duration - windowSeconds);
  const segmentCount = Math.max(
    1,
    Math.ceil(finalStart / stepSeconds) + 1,
  );

  const windows: {
    key: string;
    confidence: number;
    margin: number;
    profile: number;
    frames: number;
    duration: number;
  }[] = [];

  for (let i = 0; i < segmentCount; i++) {
    const start = Math.min(i * stepSeconds, finalStart);
    const end = Math.min(duration, start + windowSeconds);
    const selected = frames.filter(
      (frame) => frame.time >= start && frame.time < end,
    );
    if (selected.length < 3) continue;

    const result = analyzeWindow(selected);
    if (!result) continue;

    windows.push({
      ...result,
      duration: end - start,
    });
  }

  if (!windows.length) return empty;

  // Vote across sections. Overlapping windows make the dominant key robust
  // to a short outro, breakdown, or isolated harmonic change.
  const support = new Map<string, number>();
  let totalSupport = 0;
  let confidenceTotal = 0;
  let marginTotal = 0;
  let frameTotal = 0;

  for (const segment of windows) {
    const quality =
      0.25 +
      0.75 * segment.confidence;
    const fit = clamp((segment.profile + 0.1) / 0.8, 0, 1);
    const weight = segment.duration * quality * (0.5 + 0.5 * fit);

    support.set(
      segment.key,
      (support.get(segment.key) || 0) + weight,
    );
    totalSupport += weight;
    confidenceTotal += segment.confidence * weight;
    marginTotal += segment.margin * weight;
    frameTotal += segment.frames;
  }

  const ranked = [...support.entries()].sort((a, b) => b[1] - a[1]);
  const [dominantKey, dominantWeight] = ranked[0];
  const dominantShare = totalSupport > 0
    ? dominantWeight / totalSupport
    : 0;

  if (dominantShare < 0.30) return empty;

  const changes = ranked
    .slice(1)
    .filter(([, weight]) => totalSupport > 0 && weight / totalSupport >= 0.10)
    .slice(0, 3)
    .map(([key, weight]) =>
      `${key} (${Math.round((weight / totalSupport) * 100)}%)`,
    )
    .join(", ");

  const averageConfidence =
    totalSupport > 0 ? confidenceTotal / totalSupport : 0;
  const confidence = clamp(
    0.55 * averageConfidence + 0.45 * dominantShare,
    0,
    1,
  );

  return {
    key: dominantKey,
    confidence,
    margin: totalSupport > 0 ? marginTotal / totalSupport : 0,
    frames: frameTotal,
    changes,
  };
}
