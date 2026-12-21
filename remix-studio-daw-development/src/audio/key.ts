const FFT_SIZE = 16384;
const HALF_SIZE = FFT_SIZE / 2;
const MAX_FRAMES = 240;
const MIN_DURATION_SECONDS = 5;
const MIN_FREQUENCY = 45;
const MAX_FREQUENCY = 5000;
const MIN_NOTE = 28;
const MAX_NOTE = 100;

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

type KeyCandidate = {
  key: string;
  score: number;
  profile: number;
  modeEvidence: number;
};

export type KeyDetection = {
  key: string;
  confidence: number;
  margin: number;
  frames: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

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
  a: Float64Array,
  b: readonly number[],
  tonic: number,
) {
  const averageA = mean(a);
  let averageB = 0;
  for (const value of b) averageB += value;
  averageB /= b.length;

  let dot = 0;
  let energyA = 0;
  let energyB = 0;

  for (let i = 0; i < 12; i++) {
    // Rotate the key profile to the candidate tonic.
    const x = a[(tonic + i) % 12] - averageA;
    const y = b[i] - averageB;
    dot += x * y;
    energyA += x * x;
    energyB += y * y;
  }

  return energyA > 0 && energyB > 0
    ? dot / Math.sqrt(energyA * energyB)
    : 0;
}

/**
 * Estimates musical key from a complete, rendered stereo signal.
 *
 * The detector combines windowed FFT chroma, octave-aware note weighting,
 * bass-root evidence, major/minor third evidence and Krumhansl key profiles.
 * Confidence is a calibrated score margin, not a statistical probability.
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
  };

  if (
    !Number.isFinite(sampleRate) ||
    sampleRate < 8000 ||
    length < sampleRate * MIN_DURATION_SECONDS ||
    length < FFT_SIZE
  ) {
    return empty;
  }

  const availableFrames =
    Math.floor((length - FFT_SIZE) / (FFT_SIZE / 2)) + 1;
  const frameCount = Math.min(MAX_FRAMES, availableFrames);
  if (frameCount < 3) return empty;

  const window = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++)
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));

  const leftReal = new Float64Array(FFT_SIZE);
  const leftImag = new Float64Array(FFT_SIZE);
  const rightReal = new Float64Array(FFT_SIZE);
  const rightImag = new Float64Array(FFT_SIZE);
  const leftPower = new Float64Array(HALF_SIZE + 1);
  const rightPower = new Float64Array(HALF_SIZE + 1);

  const frames: {
    chroma: Float64Array;
    bass: Float64Array;
    rms: number;
  }[] = [];

  let maxRms = 0;
  const maxStart = length - FFT_SIZE;

  for (let frame = 0; frame < frameCount; frame++) {
    const start =
      frameCount === 1
        ? 0
        : Math.round((frame * maxStart) / (frameCount - 1));

    let square = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      square +=
        (left[start + i] ** 2 + right[start + i] ** 2) * 0.5;
    }
    const rms = Math.sqrt(square / FFT_SIZE);
    maxRms = Math.max(maxRms, rms);

    analyzeChannel(
      left,
      start,
      window,
      leftReal,
      leftImag,
      leftPower,
    );
    analyzeChannel(
      right,
      start,
      window,
      rightReal,
      rightImag,
      rightPower,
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

      const distance = Math.abs(midi - note);
      if (distance >= 0.5) continue;

      const weight = 1 - distance * 2;
      const magnitude = Math.sqrt(
        (leftPower[bin] + rightPower[bin]) * 0.5,
      );

      noteEnergy[note] += magnitude * weight;
      noteWeight[note] += weight;
    }

    const chroma = new Float64Array(12);
    const bass = new Float64Array(12);

    for (let note = MIN_NOTE; note <= MAX_NOTE; note++) {
      if (noteWeight[note] <= 0) continue;

      const energy = noteEnergy[note] / noteWeight[note];
      const octaveWeight = note < 55 ? 1.25 : note > 80 ? 0.85 : 1;
      chroma[note % 12] += energy * octaveWeight;

      if (note <= 52) bass[note % 12] += energy;
    }

    let chromaTotal = 0;
    let bassTotal = 0;
    for (let i = 0; i < 12; i++) {
      chromaTotal += chroma[i];
      bassTotal += bass[i];
    }

    if (chromaTotal <= 1e-12) continue;

    for (let i = 0; i < 12; i++) {
      chroma[i] /= chromaTotal;
      if (bassTotal > 1e-12) bass[i] /= bassTotal;
    }

    frames.push({ chroma, bass, rms });
  }

  if (frames.length < 3 || maxRms <= 1e-8) return empty;

  const chroma = new Float64Array(12);
  const bass = new Float64Array(12);
  let usedFrames = 0;

  // Ignore near-silent sections so pauses do not influence the key.
  for (const frame of frames) {
    if (frame.rms < maxRms * 0.05) continue;

    for (let i = 0; i < 12; i++) {
      chroma[i] += frame.chroma[i];
      bass[i] += frame.bass[i];
    }
    usedFrames++;
  }

  if (usedFrames < 3) return empty;

  let chromaTotal = 0;
  let bassTotal = 0;
  for (let i = 0; i < 12; i++) {
    chroma[i] /= usedFrames;
    bass[i] /= usedFrames;
    chromaTotal += chroma[i];
    bassTotal += bass[i];
  }

  if (chromaTotal <= 1e-12) return empty;

  for (let i = 0; i < 12; i++) {
    chroma[i] /= chromaTotal;
    if (bassTotal > 1e-12) bass[i] /= bassTotal;
  }

  const contrast = standardDeviation(chroma);
  const maximum = Math.max(...chroma);
  const activePitchClasses = chroma.filter(
    (value) => value >= maximum * 0.08,
  ).length;

  // A single sustained note or broadband noise cannot establish a musical key.
  if (contrast < 0.015 || activePitchClasses < 3) return empty;

  const candidates: KeyCandidate[] = [];

  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as const) {
      const profile = PROFILES[mode];
      const profileScore = correlation(chroma, profile, tonic);

      // A minor/major third is the strongest direct clue separating modes.
      const majorThird = chroma[(tonic + 4) % 12];
      const minorThird = chroma[(tonic + 3) % 12];
      const thirdTotal = majorThird + minorThird + 1e-9;
      const intervalEvidence = (majorThird - minorThird) / thirdTotal;
      const modeEvidence =
        mode === "major" ? intervalEvidence : -intervalEvidence;

      const tonicBass = bassTotal > 1e-12 ? bass[tonic] : 0.0;
      const third = (tonic + (mode === "major" ? 4 : 3)) % 12;
      const fifth = (tonic + 7) % 12;
      const triadSupport =
        chroma[tonic] + 0.75 * chroma[third] + 0.35 * chroma[fifth];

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
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const runnerUp = candidates[1];
  const margin = Math.max(0, best.score - runnerUp.score);

  const marginQuality = clamp((margin - 0.025) / 0.25, 0, 1);
  const profileQuality = clamp((best.profile - 0.1) / 0.7, 0, 1);
  const modeQuality = clamp(Math.abs(best.modeEvidence), 0, 1);
  const tonalQuality = clamp((contrast - 0.015) / 0.1, 0, 1);
  const coverageQuality = clamp((activePitchClasses - 2) / 4, 0, 1);

  // This percentage is a bounded evidence score, not a probability.
  const confidence =
    0.38 * marginQuality +
    0.25 * profileQuality +
    0.2 * modeQuality +
    0.1 * tonalQuality +
    0.07 * coverageQuality;

  return {
    key: best.key,
    confidence: clamp(confidence, 0, 1),
    margin,
    frames: usedFrames,
  };
}
