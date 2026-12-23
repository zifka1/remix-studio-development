const FFT_SIZE = 16384;
const HALF_SIZE = FFT_SIZE / 2;
const MAX_FRAMES = 360;
const MIN_DURATION_SECONDS = 5;
const KEY_WINDOW_SECONDS = 12;
const KEY_WINDOW_STEP_SECONDS = 6;

// Pitch-class spelling is selected from conventional key signatures.
// Audio determines the sounding pitch class; enharmonic notation itself is
// not encoded in the waveform, so these are the least-accidental common forms.
const MAJOR_NOTE_NAMES = [
  "C", "D♭", "D", "E♭", "E", "F",
  "G♭", "G", "A♭", "A", "B♭", "B",
];
const MINOR_NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "G♯", "A", "B♭", "B",
];
const NOTE_TO_PITCH_CLASS: Record<string, number> = {
  C: 0, "B♯": 0, "D♭": 1, "C♯": 1,
  D: 2, "E♭": 3, "D♯": 3,
  E: 4, "F♭": 4, "E♯": 5, F: 5,
  "G♭": 6, "F♯": 6, G: 7,
  "A♭": 8, "G♯": 8, A: 9,
  "B♭": 10, "A♯": 10, B: 11, "C♭": 11,
};

const KEY_NOTE_NAMES: Record<KeyMode, readonly string[]> = {
  major: MAJOR_NOTE_NAMES,
  minor: MINOR_NOTE_NAMES,
};

const SCALE_INTERVALS = {
  major: [0, 2, 4, 5, 7, 9, 11],
  naturalMinor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  melodicMinor: [0, 2, 3, 5, 7, 9, 11],
} as const;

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

/**
 * Secondary diatonic profiles. Combining two profile families reduces
 * dependence on one corpus' note-frequency statistics.
 */
const TEMPERLEY_PROFILES = {
  // Temperley's empirical scale-degree probabilities, transposed from C.
  // Source: David Temperley, "A Bayesian Key-Finding Model" (2005).
  major: [
    0.748, 0.060, 0.488, 0.082, 0.670, 0.460,
    0.096, 0.715, 0.104, 0.366, 0.057, 0.400,
  ],
  minor: [
    0.712, 0.084, 0.474, 0.618, 0.049, 0.460,
    0.060, 0.747, 0.404, 0.067, 0.133, 0.330,
  ],
};

const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

function getCamelotKey(key: string) {
  const [note, mode] = key.split(" ");
  const tonic = NOTE_TO_PITCH_CLASS[note];
  if (tonic === undefined || (mode !== "major" && mode !== "minor")) return "";
  const number = mode === "major"
    ? CAMELOT_MAJOR[tonic]
    : CAMELOT_MINOR[tonic];
  return number + (mode === "major" ? "B" : "A");
}

type KeyMode = "major" | "minor";

type KeyCandidate = {
  key: string;
  score: number;
  profile: number;
  modeEvidence: number;
};

type SpectrumFrame = {
  time: number;
  power: Float32Array;
  rms: number;
};

type KeyFrame = {
  time: number;
  chroma: Float64Array;
  bass: Float64Array;
  rms: number;
};

type ChordQuality = "major" | "minor" | "diminished";

type ChordObservation = {
  root: number;
  quality: ChordQuality;
  support: number;
  confidence: number;
};

type ChordEvent = {
  root: number;
  quality: ChordQuality;
  start: number;
  end: number;
  duration: number;
  strength: number;
  confidence: number;
};

export type KeyDetection = {
  key: string;
  camelot: string;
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

function estimateTuning(
  frames: SpectrumFrame[],
  sampleRate: number,
) {
  const peakOffsets: number[] = [];
  const peakMagnitudes: number[] = [];
  const minBin = Math.max(1, Math.ceil((150 * FFT_SIZE) / sampleRate));
  const maxBin = Math.min(
    HALF_SIZE - 1,
    Math.floor((4000 * FFT_SIZE) / sampleRate),
  );

  for (const frame of frames) {
    let frameMaximum = 0;
    for (let bin = 1; bin <= HALF_SIZE; bin++) {
      const magnitude = Math.sqrt(frame.power[bin]);
      if (magnitude > frameMaximum) frameMaximum = magnitude;
    }
    if (frameMaximum <= 1e-12) continue;

    const threshold = frameMaximum * 0.1;
    for (let bin = minBin; bin <= maxBin; bin++) {
      const magnitude = Math.sqrt(frame.power[bin]);
      if (
        magnitude < threshold ||
        magnitude < Math.sqrt(frame.power[bin - 1]) ||
        magnitude < Math.sqrt(frame.power[bin + 1])
      ) {
        continue;
      }

      const left = Math.log(Math.max(Math.sqrt(frame.power[bin - 1]), 1e-12));
      const center = Math.log(Math.max(magnitude, 1e-12));
      const right = Math.log(Math.max(Math.sqrt(frame.power[bin + 1]), 1e-12));
      const denominator = left - 2 * center + right;
      const shift = Math.abs(denominator) > 1e-12
        ? clamp(0.5 * (left - right) / denominator, -0.5, 0.5)
        : 0;
      const frequency = ((bin + shift) * sampleRate) / FFT_SIZE;
      if (frequency <= 0) continue;

      const midi = 69 + 12 * Math.log2(frequency / 440);
      let residual = midi - Math.round(midi);
      if (residual >= 0.5) residual -= 1;
      if (residual < -0.5) residual += 1;

      peakOffsets.push(residual);
      peakMagnitudes.push(magnitude);
    }
  }

  if (peakOffsets.length < 8) return 0;

  const sortedMagnitudes = [...peakMagnitudes].sort((a, b) => a - b);
  const median = sortedMagnitudes[Math.floor(sortedMagnitudes.length / 2)];
  const histogram = new Int32Array(100);
  let accepted = 0;

  for (let i = 0; i < peakOffsets.length; i++) {
    if (peakMagnitudes[i] < median) continue;
    const index = clamp(
      Math.floor((peakOffsets[i] + 0.5) * 100),
      0,
      99,
    );
    histogram[index]++;
    accepted++;
  }

  let bestIndex = 0;
  let bestCount = 0;
  for (let i = 0; i < histogram.length; i++) {
    if (histogram[i] > bestCount) {
      bestCount = histogram[i];
      bestIndex = i;
    }
  }

  // Avoid applying a random tuning shift when the pitch evidence is diffuse.
  if (accepted < 8 || bestCount / accepted < 0.035) return 0;
  return -0.5 + bestIndex * 0.01;
}

function buildChromaWeights(sampleRate: number, tuning: number) {
  const weights = Array.from(
    { length: 12 },
    () => new Float64Array(HALF_SIZE + 1),
  );
  const referenceA = 440 * 2 ** (tuning / 12);
  let previousFrqBin = 0;

  for (let bin = 1; bin <= HALF_SIZE; bin++) {
    const frequency = (bin * sampleRate) / FFT_SIZE;
    const frqBin = 12 * Math.log2(frequency / (referenceA / 16));
    const width = bin === 1
      ? 18
      : Math.max(frqBin - previousFrqBin, 1);
    const octaveWeight = Math.exp(
      -0.5 * (((frqBin / 12 - 5) / 2) ** 2),
    );

    const raw = new Float64Array(12);
    let normSquared = 0;

    for (let pitchClass = 0; pitchClass < 12; pitchClass++) {
      // Rotate the A-based chroma bank so output row zero is C.
      const filterPitch = (pitchClass + 3) % 12;
      let distance = frqBin - filterPitch;
      distance = ((distance + 6) % 12 + 12) % 12 - 6;
      const weight = Math.exp(-0.5 * (2 * distance / width) ** 2);
      raw[pitchClass] = weight;
      normSquared += weight * weight;
    }

    const norm = Math.sqrt(normSquared) || 1;
    for (let pitchClass = 0; pitchClass < 12; pitchClass++) {
      weights[pitchClass][bin] =
        (raw[pitchClass] / norm) * octaveWeight;
    }

    previousFrqBin = frqBin;
  }

  return weights;
}

function createBassChroma(
  power: Float32Array,
  sampleRate: number,
  tuning: number,
) {
  const bass = new Float64Array(12);
  const minBin = Math.max(1, Math.ceil((38 * FFT_SIZE) / sampleRate));
  const maxBin = Math.min(
    HALF_SIZE - 1,
    Math.floor((220 * FFT_SIZE) / sampleRate),
  );

  let maximum = 0;
  for (let bin = minBin; bin <= maxBin; bin++) {
    maximum = Math.max(maximum, Math.sqrt(power[bin]));
  }
  if (maximum <= 1e-12) return bass;

  const threshold = maximum * 0.12;
  for (let bin = minBin; bin <= maxBin; bin++) {
    const magnitude = Math.sqrt(power[bin]);
    if (
      magnitude < threshold ||
      magnitude < Math.sqrt(power[bin - 1]) ||
      magnitude <= Math.sqrt(power[bin + 1])
    ) {
      continue;
    }

    const left = Math.log(Math.max(Math.sqrt(power[bin - 1]), 1e-12));
    const center = Math.log(Math.max(magnitude, 1e-12));
    const right = Math.log(Math.max(Math.sqrt(power[bin + 1]), 1e-12));
    const denominator = left - 2 * center + right;
    const shift = Math.abs(denominator) > 1e-12
      ? clamp(0.5 * (left - right) / denominator, -0.5, 0.5)
      : 0;
    const frequency = ((bin + shift) * sampleRate) / FFT_SIZE;
    if (frequency <= 0) continue;

    const midi = 69 + 12 * Math.log2(frequency / 440) - tuning;
    const nearestNote = Math.round(midi);
    const deviation = Math.abs(midi - nearestNote);
    if (deviation > 0.42) continue;

    const tuningWeight = Math.exp(-0.5 * (deviation / 0.22) ** 2);
    const registerWeight = frequency < 110 ? 1.2 : 1;
    bass[((nearestNote % 12) + 12) % 12] +=
      magnitude * tuningWeight * registerWeight;
  }

  let total = 0;
  for (let pitch = 0; pitch < 12; pitch++) total += bass[pitch];
  if (total > 1e-12) {
    for (let pitch = 0; pitch < 12; pitch++) bass[pitch] /= total;
  }

  return bass;
}

function createChromaFrames(
  spectra: SpectrumFrame[],
  weights: Float64Array[],
  sampleRate: number,
  tuning: number,
) {
  const frames: KeyFrame[] = [];

  for (const spectrum of spectra) {
    const powerChroma = new Float64Array(12);
    const magnitudeChroma = new Float64Array(12);

    for (let bin = 1; bin <= HALF_SIZE; bin++) {
      const energy = spectrum.power[bin];
      if (energy <= 0) continue;

      // Keep both energy and amplitude views. Pure power weighting lets a
      // single loud bass harmonic dominate; magnitude weighting compresses
      // that dynamic range and gives quieter chord tones more influence.
      const magnitude = Math.sqrt(energy);
      for (let pitchClass = 0; pitchClass < 12; pitchClass++) {
        const weight = weights[pitchClass][bin];
        powerChroma[pitchClass] += weight * energy;
        magnitudeChroma[pitchClass] += weight * magnitude;
      }
    }

    let powerNormSquared = 0;
    let magnitudeNormSquared = 0;
    for (let pitch = 0; pitch < 12; pitch++) {
      powerNormSquared += powerChroma[pitch] ** 2;
      magnitudeNormSquared += magnitudeChroma[pitch] ** 2;
    }
    const powerNorm = Math.sqrt(powerNormSquared);
    const magnitudeNorm = Math.sqrt(magnitudeNormSquared);
    if (powerNorm <= 1e-12 && magnitudeNorm <= 1e-12) continue;

    const chroma = new Float64Array(12);
    for (let pitch = 0; pitch < 12; pitch++) {
      const powerValue = powerNorm > 1e-12
        ? powerChroma[pitch] / powerNorm
        : 0;
      const magnitudeValue = magnitudeNorm > 1e-12
        ? magnitudeChroma[pitch] / magnitudeNorm
        : 0;
      chroma[pitch] = 0.38 * powerValue + 0.62 * magnitudeValue;
    }

    let blendedNormSquared = 0;
    for (let pitch = 0; pitch < 12; pitch++)
      blendedNormSquared += chroma[pitch] ** 2;
    const blendedNorm = Math.sqrt(blendedNormSquared);
    if (blendedNorm <= 1e-12) continue;
    for (let pitch = 0; pitch < 12; pitch++) chroma[pitch] /= blendedNorm;

    const bass = createBassChroma(spectrum.power, sampleRate, tuning);
    frames.push({
      time: spectrum.time,
      chroma,
      bass,
      rms: spectrum.rms,
    });
  }

  return frames;
}

/**
 * Detects a sustained bass pedal that stays present while the harmony changes.
 * Its harmonic series can dominate the full-band chroma and make the pedal's
 * relative major/minor look like the tonic. We suppress only the pitch-class
 * evidence that is persistently present in the bass register; chord changes,
 * upper-register notes, cadence evidence and non-pedal bass movement remain.
 */
function suppressPersistentBassPedal(frames: KeyFrame[]) {
  if (frames.length < 6) return;

  const presence = new Float64Array(12);
  let activeFrames = 0;

  for (const frame of frames) {
    let maximum = 0;
    for (let pitch = 0; pitch < 12; pitch++) {
      maximum = Math.max(maximum, frame.bass[pitch]);
    }
    if (maximum < 1e-6) continue;

    activeFrames++;
    for (let pitch = 0; pitch < 12; pitch++) {
      if (frame.bass[pitch] >= Math.max(0.18, maximum * 0.52)) {
        presence[pitch]++;
      }
    }
  }

  if (activeFrames < 6) return;

  const suppression = new Float64Array(12);
  for (let pitch = 0; pitch < 12; pitch++) {
    const persistence = presence[pitch] / activeFrames;
    // Only a note that is present through most of the arrangement qualifies
    // as a pedal. A recurring tonic chord (typically under half the frames)
    // therefore keeps its full pitch-class evidence.
    suppression[pitch] = persistence >= 0.62
      ? clamp((persistence - 0.52) / 0.40, 0, 0.72)
      : 0;
  }

  if (Math.max(...suppression) < 0.08) return;

  for (const frame of frames) {
    let normSquared = 0;
    for (let pitch = 0; pitch < 12; pitch++) {
      frame.chroma[pitch] *= 1 - suppression[pitch];
      normSquared += frame.chroma[pitch] ** 2;
    }

    const norm = Math.sqrt(normSquared);
    if (norm <= 1e-12) continue;
    for (let pitch = 0; pitch < 12; pitch++) {
      frame.chroma[pitch] /= norm;
    }
  }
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

/**
 * Diatonic fit rewards notes that belong to the candidate scale while
 * penalizing chromatic pitch classes. Minor keys are tested against natural,
 * harmonic and melodic-minor forms so a raised leading tone does not make a
 * minor track look like the dominant major key.
 */
function scaleCompatibility(
  chroma: Float64Array,
  tonic: number,
  intervals: readonly number[],
) {
  const inScale = new Set(intervals.map((interval) => (tonic + interval) % 12));
  let inside = 0;
  let outside = 0;
  for (let pitch = 0; pitch < 12; pitch++) {
    if (inScale.has(pitch)) inside += chroma[pitch];
    else outside += chroma[pitch];
  }
  return (inside - 0.9 * outside) / (inside + outside + 1e-9);
}

function chordSupport(
  frame: KeyFrame,
  root: number,
  thirdInterval: number,
  fifthInterval = 7,
) {
  const third = (root + thirdInterval) % 12;
  const fifth = (root + fifthInterval) % 12;
  const maxChroma = Math.max(...frame.chroma);
  if (maxChroma <= 1e-12) return 0;

  const chromaSupport =
    (0.42 * frame.chroma[root] +
      0.33 * frame.chroma[third] +
      0.25 * frame.chroma[fifth]) /
    maxChroma;

  let bassTotal = 0;
  for (let pitch = 0; pitch < 12; pitch++) bassTotal += frame.bass[pitch];
  const bassSupport = bassTotal > 1e-12
    ? frame.bass[root] / bassTotal
    : 0;

  // Bass is supporting evidence only: kick/sub energy can strongly favor
  // one pitch class without establishing the song's harmonic tonic.
  return clamp(0.9 * chromaSupport + 0.1 * bassSupport, 0, 1);
}

function detectFrameChord(frame: KeyFrame): ChordObservation | null {
  const candidates: Array<ChordObservation & { score: number }> = [];

  for (let root = 0; root < 12; root++) {
    const majorSupport = chordSupport(frame, root, 4, 7);
    const minorSupport = chordSupport(frame, root, 3, 7);
    const diminishedSupport = chordSupport(frame, root, 3, 6);
    candidates.push({
      root,
      quality: "major",
      support: majorSupport,
      confidence: 0,
      score: majorSupport,
    });
    candidates.push({
      root,
      quality: "minor",
      support: minorSupport,
      confidence: 0,
      score: minorSupport,
    });
    candidates.push({
      root,
      quality: "diminished",
      support: diminishedSupport,
      confidence: 0,
      score: diminishedSupport,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const runnerUp = candidates[1];
  if (!best || best.score < 0.28) return null;

  // Confidence depends on separation from competing chord roots and
  // qualities, not simply on absolute spectral energy.
  const margin = best.score - (runnerUp?.score || 0);
  const confidence = clamp(0.18 + margin / 0.24, 0.18, 1);
  if (margin < 0.012 && best.score < 0.46) return null;

  return {
    root: best.root,
    quality: best.quality,
    support: best.score,
    confidence,
  };
}

/**
 * Converts overlapping spectral frames into a compact chord timeline.
 * A short majority pass removes isolated frame-to-frame chord flips before
 * equal chord labels are collapsed into duration-weighted events.
 */
function extractChordEvents(frames: KeyFrame[]): ChordEvent[] {
  if (frames.length < 3) return [];

  const observations = frames.map(detectFrameChord);
  const smoothed = observations.map((current, index) => {
    const previous = observations[index - 1] || null;
    const next = observations[index + 1] || null;
    if (
      previous &&
      next &&
      previous.root === next.root &&
      previous.quality === next.quality
    ) {
      const matchesCurrent =
        !!current &&
        current.root === previous.root &&
        current.quality === previous.quality;
      const count = matchesCurrent ? 3 : 2;
      return {
        ...previous,
        support:
          (previous.support +
            (matchesCurrent ? current.support : 0) +
            next.support) / count,
        confidence:
          (previous.confidence +
            (matchesCurrent ? current.confidence : 0) +
            next.confidence) / count,
      };
    }
    return current;
  });

  const frameStep = frames.length > 1
    ? frames.slice(1).reduce(
        (sum, frame, index) => sum + frame.time - frames[index].time,
        0,
      ) / (frames.length - 1)
    : 0.25;

  const events: ChordEvent[] = [];
  let startIndex = -1;
  let currentId = "";

  const flush = (endIndex: number) => {
    if (startIndex < 0) return;
    const observation = smoothed[startIndex];
    if (!observation) {
      startIndex = -1;
      currentId = "";
      return;
    }

    let support = 0;
    let confidence = 0;
    let count = 0;
    for (let i = startIndex; i <= endIndex; i++) {
      const item = smoothed[i];
      if (!item) continue;
      support += item.support;
      confidence += item.confidence;
      count++;
    }

    const start = frames[startIndex].time;
    const end = frames[endIndex].time + frameStep;
    const duration = Math.max(frameStep, end - start);
    if (
      count > 0 &&
      duration >= Math.max(0.22, frameStep * 0.72)
    ) {
      events.push({
        root: observation.root,
        quality: observation.quality,
        start,
        end,
        duration,
        strength: support / count,
        confidence: confidence / count,
      });
    }

    startIndex = -1;
    currentId = "";
  };

  for (let i = 0; i < smoothed.length; i++) {
    const item = smoothed[i];
    const id = item ? item.root + ":" + item.quality : "";
    if (!id) {
      flush(i - 1);
      continue;
    }
    if (startIndex < 0) {
      startIndex = i;
      currentId = id;
    } else if (id !== currentId) {
      flush(i - 1);
      startIndex = i;
      currentId = id;
    }
  }
  flush(smoothed.length - 1);

  return events;
}

function scaleDegrees(tonic: number, mode: "major" | "minor") {
  const intervals = mode === "major"
    ? SCALE_INTERVALS.major
    : SCALE_INTERVALS.naturalMinor;
  return intervals.map((interval) => (tonic + interval) % 12);
}

function eventDegree(
  event: ChordEvent,
  tonic: number,
  mode: "major" | "minor",
) {
  const degrees = scaleDegrees(tonic, mode);
  return degrees.indexOf(event.root);
}

function chordQualityFit(
  degree: number,
  quality: ChordQuality,
  mode: "major" | "minor",
) {
  if (degree < 0) return -0.52;

  const majorQualities: readonly ChordQuality[] = [
    "major", "minor", "minor", "major", "major", "minor", "diminished",
  ];
  const minorQualities: readonly ChordQuality[] = [
    "minor", "diminished", "major", "minor", "major", "major", "major",
  ];
  const expected = mode === "major"
    ? majorQualities[degree]
    : minorQualities[degree];

  if (quality === expected) return 1;

  // Natural-minor v and the raised-leading-tone vii°/VII are both common.
  if (
    mode === "minor" &&
    ((degree === 4 && quality === "minor") ||
      (degree === 6 && quality === "diminished"))
  ) {
    return 0.58;
  }

  // Borrowed iv and bVII are common in major-key pop, rock and electronic music.
  if (
    mode === "major" &&
    ((degree === 3 && quality === "minor") ||
      (degree === 6 && quality === "major"))
  ) {
    return 0.22;
  }

  return quality === "diminished" ? -0.55 : -0.34;
}

function functionalTransitionFit(
  from: number,
  to: number,
  mode: "major" | "minor",
) {
  const major: Record<string, number> = {
    "0-3": 0.34, "0-4": 0.48, "0-5": 0.28,
    "1-4": 0.82, "2-5": 0.30, "3-0": 0.30,
    "3-4": 0.52, "4-0": 1.00, "4-5": -0.38,
    "5-1": 0.36, "5-3": 0.22, "6-0": 0.20,
  };
  const minor: Record<string, number> = {
    "0-3": 0.38, "0-4": 0.27, "0-5": 0.32,
    "1-4": 0.76, "2-5": 0.28, "3-0": 0.22,
    "3-4": 0.74, "4-0": 1.00, "4-5": -0.34,
    "5-6": 0.34, "6-2": 0.26, "6-0": 0.20,
  };

  const table = mode === "major" ? major : minor;
  return table[from + "-" + to] ?? 0;
}

/**
 * Scores the actual sequence of detected chords in a candidate key.
 * This is the main relative-key discriminator: E major and A major share
 * many pitch classes, but their diatonic chord qualities and functions differ.
 */
function harmonicSequenceEvidence(
  events: ChordEvent[],
  tonic: number,
  mode: "major" | "minor",
) {
  if (events.length < 3) return 0;

  let chordTotal = 0;
  let chordWeight = 0;
  let tonicWeight = 0;

  const degrees = events.map((event) =>
    eventDegree(event, tonic, mode),
  );

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const weight =
      Math.min(3, Math.max(0.35, event.duration)) *
      (0.35 + 0.65 * event.strength) *
      (0.35 + 0.65 * event.confidence);
    const fit = chordQualityFit(degrees[i], event.quality, mode);

    chordTotal += fit * weight;
    chordWeight += weight;
    if (degrees[i] === 0) tonicWeight += weight;
  }

  if (chordWeight <= 1e-9) return 0;
  const chordFit = chordTotal / chordWeight;

  let transitionTotal = 0;
  let transitionWeight = 0;
  for (let i = 0; i < events.length - 1; i++) {
    const current = events[i];
    const next = events[i + 1];
    if (next.start - current.end > 3.2) continue;

    const pairWeight =
      Math.min(
        Math.min(3, current.duration),
        Math.min(3, next.duration),
      ) *
      Math.sqrt(
        Math.max(0.05, current.strength * next.strength),
      ) *
      Math.sqrt(current.confidence * next.confidence);
    const fit =
      degrees[i] < 0 || degrees[i + 1] < 0
        ? -0.22
        : functionalTransitionFit(degrees[i], degrees[i + 1], mode);

    transitionTotal += fit * pairWeight;
    transitionWeight += pairWeight;
  }

  const transitionFit = transitionWeight > 1e-9
    ? transitionTotal / transitionWeight
    : 0;
  const tonicEvidence = clamp(tonicWeight / (chordWeight * 0.38), 0, 1);

  return clamp(
    0.56 * chordFit +
      0.32 * transitionFit +
      0.12 * tonicEvidence,
    -1,
    1,
  );
}

/**
 * Measures sustained dominant-to-tonic resolutions in the detected chord
 * timeline instead of matching isolated, overlapping FFT frames.
 */
function cadenceEvidence(
  events: ChordEvent[],
  tonic: number,
  tonicThirdInterval: number,
) {
  if (events.length < 3) return 0;

  const dominant = (tonic + 7) % 12;
  const tonicQuality = tonicThirdInterval === 4 ? "major" : "minor";
  const transitions: number[] = [];

  for (let from = 0; from < events.length - 1; from++) {
    const source = events[from];
    if (source.root !== dominant || source.quality !== "major") continue;

    for (let to = from + 1; to < events.length; to++) {
      const target = events[to];
      const gap = target.start - source.end;
      if (gap > 3.2) break;
      if (gap < -0.08) continue;
      if (target.root !== tonic || target.quality !== tonicQuality) continue;

      const sourceQuality =
        source.strength * source.confidence;
      const targetQuality =
        target.strength * target.confidence;
      const bridgePenalty = 1 / (1 + 0.35 * (to - from - 1));
      const transition =
        Math.sqrt(sourceQuality * targetQuality) * bridgePenalty;
      if (transition > 0) transitions.push(transition);
      break;
    }
  }

  if (!transitions.length) return 0;
  transitions.sort((a, b) => b - a);
  const top = transitions.slice(0, 3);
  const averageTop = top.reduce((sum, value) => sum + value, 0) / top.length;
  return clamp(0.75 * top[0] + 0.25 * averageTop, 0, 1);
}

function scoreKeys(
  chroma: Float64Array,
  bass: Float64Array,
  frames: KeyFrame[],
  chordEvents: ChordEvent[],
  includePhraseBoundaryEvidence = false,
) {
  const candidates: KeyCandidate[] = [];
  const maxBass = Math.max(...bass);
  const maxChroma = Math.max(...chroma);
  const hasBassEvidence = maxBass > 1e-9;

  // The strongest local triad is independent of the candidate key. Compute
  // it once per frame instead of repeating the same 24 chord checks for all
  // 24 key candidates.
  const strongestTriadByFrame = frames.map((frame) => {
    let strongestTriad = 0;
    for (let root = 0; root < 12; root++) {
      strongestTriad = Math.max(
        strongestTriad,
        chordSupport(frame, root, 3),
        chordSupport(frame, root, 4),
      );
    }
    return strongestTriad;
  });

  // Only the whole-track estimate uses phrase boundaries. A local rolling
  // window can begin or end on any chord, so treating its edges as tonic
  // would bias key-change detection.
  const phraseStartFrameIndices = new Set<number>();
  const phraseEndFrameIndices = new Set<number>();
  if (includePhraseBoundaryEvidence && frames.length >= 6) {
    const firstTime = frames[0].time;
    const lastTime = frames[frames.length - 1].time;
    const edgeDuration = Math.min(
      2.5,
      Math.max(0.8, (lastTime - firstTime) * 0.15),
    );
    const maxFrameRms = Math.max(...frames.map((frame) => frame.rms));
    frames.forEach((frame, index) => {
      if (frame.rms < maxFrameRms * 0.05) return;
      if (frame.time - firstTime <= edgeDuration)
        phraseStartFrameIndices.add(index);
      if (lastTime - frame.time <= edgeDuration)
        phraseEndFrameIndices.add(index);
    });
  }

  const cadenceByMinorTonic = new Float64Array(12);
  const cadenceByMajorTonic = new Float64Array(12);
  for (let tonic = 0; tonic < 12; tonic++) {
    cadenceByMinorTonic[tonic] = cadenceEvidence(chordEvents, tonic, 3);
    cadenceByMajorTonic[tonic] = cadenceEvidence(chordEvents, tonic, 4);
  }

  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as const) {
      const krumhanslScore = correlation(chroma, PROFILES[mode], tonic);
      const temperleyScore = correlation(
        chroma,
        TEMPERLEY_PROFILES[mode],
        tonic,
      );
      // Krumhansl remains the primary profile; Temperley's corpus-derived
      // probabilities provide a smaller independent correction.
      const profileScore =
        0.70 * krumhanslScore + 0.30 * temperleyScore;
      const majorThird = chroma[(tonic + 4) % 12];
      const minorThird = chroma[(tonic + 3) % 12];
      const thirdTotal = majorThird + minorThird + 1e-9;
      const majorMinorEvidence = (majorThird - minorThird) / thirdTotal;
      const leadingTone = chroma[(tonic + 11) % 12];
      const subtonic = chroma[(tonic + 10) % 12];
      const minorLeadingToneEvidence =
        (leadingTone - 0.55 * subtonic) /
        (leadingTone + subtonic + 1e-9);
      const modeEvidence = mode === "major"
        ? majorMinorEvidence
        : 0.78 * -majorMinorEvidence +
          0.22 * minorLeadingToneEvidence;

      const majorScaleFit = scaleCompatibility(
        chroma,
        tonic,
        SCALE_INTERVALS.major,
      );
      const naturalMinorFit = scaleCompatibility(
        chroma,
        tonic,
        SCALE_INTERVALS.naturalMinor,
      );
      const harmonicMinorFit = scaleCompatibility(
        chroma,
        tonic,
        SCALE_INTERVALS.harmonicMinor,
      );
      const melodicMinorFit = scaleCompatibility(
        chroma,
        tonic,
        SCALE_INTERVALS.melodicMinor,
      );
      const scaleFit = mode === "major"
        ? majorScaleFit
        : Math.max(
            naturalMinorFit,
            0.88 * harmonicMinorFit,
            0.84 * melodicMinorFit,
          );
      const third = (tonic + (mode === "major" ? 4 : 3)) % 12;
      const fifth = (tonic + 7) % 12;
      const triadSupport =
        chroma[tonic] +
        0.75 * chroma[third] +
        0.35 * chroma[fifth];

      const bassRoot = hasBassEvidence ? bass[tonic] / maxBass : 0;
      const rootProminence = maxChroma > 1e-9
        ? chroma[tonic] / maxChroma
        : 0;
      let tonicChordEvidence = 0;
      let tonicChordWins = 0;
      let chordFrames = 0;
      let phraseStartTonicWins = 0;
      let phraseStartChordFrames = 0;
      let phraseEndTonicWins = 0;
      let phraseEndChordFrames = 0;
      let phraseStartBassRoot = 0;
      let phraseStartBassFrames = 0;
      let phraseEndBassRoot = 0;
      let phraseEndBassFrames = 0;
      const candidateThird = mode === "major" ? 4 : 3;

      for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
        const frame = frames[frameIndex];
        const candidateSupport = chordSupport(
          frame,
          tonic,
          candidateThird,
        );
        const strongestTriad = strongestTriadByFrame[frameIndex];

        if (phraseStartFrameIndices.has(frameIndex)) {
          let bassTotal = 0;
          for (let pitch = 0; pitch < 12; pitch++)
            bassTotal += frame.bass[pitch];
          if (bassTotal > 1e-9) {
            phraseStartBassRoot += frame.bass[tonic] / bassTotal;
            phraseStartBassFrames++;
          }
        }
        if (phraseEndFrameIndices.has(frameIndex)) {
          let bassTotal = 0;
          for (let pitch = 0; pitch < 12; pitch++)
            bassTotal += frame.bass[pitch];
          if (bassTotal > 1e-9) {
            phraseEndBassRoot += frame.bass[tonic] / bassTotal;
            phraseEndBassFrames++;
          }
        }

        tonicChordEvidence += candidateSupport;
        if (strongestTriad > 0.08) {
          chordFrames++;
          const wins = candidateSupport >= strongestTriad * 0.88;
          if (wins) tonicChordWins++;

          if (phraseStartFrameIndices.has(frameIndex)) {
            phraseStartChordFrames++;
            if (wins) phraseStartTonicWins++;
          }
          if (phraseEndFrameIndices.has(frameIndex)) {
            phraseEndChordFrames++;
            if (wins) phraseEndTonicWins++;
          }
        }
      }

      tonicChordEvidence /= Math.max(1, frames.length);
      const tonicChordWinRate = chordFrames > 0
        ? tonicChordWins / chordFrames
        : 0;
      const phraseStartTonicWinRate = phraseStartChordFrames > 0
        ? phraseStartTonicWins / phraseStartChordFrames
        : 0;
      const phraseEndTonicWinRate = phraseEndChordFrames > 0
        ? phraseEndTonicWins / phraseEndChordFrames
        : 0;
      // Require the candidate tonic to be established independently at both
      // the opening and closing phrase, rather than pooling one strong edge
      // with an unrelated chord at the other edge.
      const phraseBoundaryTonicWinRate =
        phraseStartChordFrames > 0 && phraseEndChordFrames > 0
          ? Math.sqrt(phraseStartTonicWinRate * phraseEndTonicWinRate)
          : 0;
      const phraseStartBassRootRate = phraseStartBassFrames > 0
        ? phraseStartBassRoot / phraseStartBassFrames
        : 0;
      const phraseEndBassRootRate = phraseEndBassFrames > 0
        ? phraseEndBassRoot / phraseEndBassFrames
        : 0;
      const phraseBoundaryBassRoot =
        phraseStartBassFrames > 0 && phraseEndBassFrames > 0
          ? Math.sqrt(phraseStartBassRootRate * phraseEndBassRootRate)
          : 0;

      // Reward the candidate's own V-to-I / V-to-i movement. Penalize a
      // cadence that instead supports its related key or a dominant major chord.
      // A major key's relative minor is a minor third below (+9 pitch
      // classes), while a minor key's relative major is a minor third above
      // (+3). Using +5 here incorrectly compared each major candidate with
      // its subdominant minor and biased the functional-cadence penalty.
      const relativeMinorTonic = (tonic + 9) % 12;
      const relativeMajorTonic = (tonic + 3) % 12;
      const harmonicEvidence = harmonicSequenceEvidence(
        chordEvents,
        tonic,
        mode,
      );
      const ownCadence = mode === "major"
        ? cadenceByMajorTonic[tonic]
        : cadenceByMinorTonic[tonic];
      const competingCadence = mode === "major"
        ? cadenceByMinorTonic[relativeMinorTonic]
        : cadenceByMajorTonic[relativeMajorTonic];
      // A relative-key V-I pattern is not strong negative evidence:
      // VII-III is a normal progression in minor, and iii-vi is normal in
      // major. Give the candidate's own V-I/V-i resolution and repeated
      // tonic-triad support more weight than a single relative-key cadence.
      const functionalEvidence =
        0.14 * ownCadence -
        0.035 * competingCadence +
        0.06 * tonicChordEvidence +
        0.075 * tonicChordWinRate +
        0.09 * phraseBoundaryTonicWinRate +
        0.07 * phraseBoundaryBassRoot +
        0.15 * harmonicEvidence;
      // Blend global pitch-class statistics with actual chord/root behaviour.
      // No single pitch class or training example receives a special case.
      const score = (hasBassEvidence
        ? 0.66 * profileScore +
          0.17 * modeEvidence +
          0.05 * bassRoot +
          0.02 * rootProminence +
          0.045 * triadSupport +
          0.055 * scaleFit
        : 0.68 * profileScore +
          0.23 * modeEvidence +
          0.045 * triadSupport +
          0.045 * scaleFit) + functionalEvidence;

      candidates.push({
        key: KEY_NOTE_NAMES[mode][tonic] + " " + mode,
        score,
        profile: profileScore,
        modeEvidence,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function analyzeWindow(
  frames: KeyFrame[],
  chordEvents: ChordEvent[] = [],
  includePhraseBoundaryEvidence = false,
) {
  const maxRms = Math.max(...frames.map((frame) => frame.rms));
  if (maxRms <= 1e-8) return null;

  const chroma = new Float64Array(12);
  const bass = new Float64Array(12);
  let usedFrames = 0;

  for (const frame of frames) {
    if (frame.rms < maxRms * 0.05) continue;
    for (let pitch = 0; pitch < 12; pitch++) {
      chroma[pitch] += frame.chroma[pitch];
      bass[pitch] += frame.bass[pitch];
    }
    usedFrames++;
  }

  if (usedFrames < 3) return null;
  for (let pitch = 0; pitch < 12; pitch++) {
    chroma[pitch] /= usedFrames;
    bass[pitch] /= usedFrames;
  }

  const contrast = standardDeviation(chroma);
  const maxPitch = Math.max(...chroma);
  const activePitchClasses = chroma.filter(
    (value) => value >= maxPitch * 0.08,
  ).length;
  if (contrast < 0.012 || activePitchClasses < 4) return null;

  const candidates = scoreKeys(
    chroma,
    bass,
    frames,
    chordEvents,
    includePhraseBoundaryEvidence,
  );
  const best = candidates[0];
  const runnerUp = candidates[1];
  const margin = Math.max(0, best.score - runnerUp.score);
  const profileQuality = clamp((best.profile - 0.05) / 0.75, 0, 1);
  const marginQuality = clamp(margin / 0.18, 0, 1);
  const modeQuality = clamp(Math.abs(best.modeEvidence), 0, 1);
  const confidence = clamp(
    0.4 * profileQuality +
      0.35 * marginQuality +
      0.25 * modeQuality,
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
 * Detects the dominant musical key from tuning-corrected, log-frequency
 * chroma features and overlapping temporal windows.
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
    camelot: "",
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

  const spectra: SpectrumFrame[] = [];

  for (let frame = 0; frame < frameCount; frame++) {
    const start = Math.round(
      (frame * (length - FFT_SIZE)) / (frameCount - 1),
    );

    let square = 0;
    let identicalChannels = true;
    let inverseChannels = true;
    for (let i = 0; i < FFT_SIZE; i++) {
      const leftSample = left[start + i];
      const rightSample = right[start + i];
      square += (leftSample ** 2 + rightSample ** 2) * 0.5;
      if (leftSample !== rightSample) identicalChannels = false;
      if (leftSample !== -rightSample) inverseChannels = false;
    }
    const rms = Math.sqrt(square / FFT_SIZE);

    analyzeChannel(
      left, start, window, leftReal, leftImag, leftPower,
    );
    if (identicalChannels || inverseChannels) {
      rightPower.set(leftPower);
    } else {
      analyzeChannel(
        right, start, window, rightReal, rightImag, rightPower,
      );
    }

    const power = new Float32Array(HALF_SIZE + 1);
    for (let bin = 1; bin <= HALF_SIZE; bin++) {
      power[bin] = (leftPower[bin] + rightPower[bin]) * 0.5;
    }

    spectra.push({
      time: start / sampleRate,
      power,
      rms,
    });
  }

  const tuning = estimateTuning(spectra, sampleRate);
  const chromaWeights = buildChromaWeights(sampleRate, tuning);
  const frames = createChromaFrames(
    spectra,
    chromaWeights,
    sampleRate,
    tuning,
  );
  if (frames.length < 3) return empty;

  // Remove duplicated evidence from sustained low-note pedals before building
  // whole-track and local key profiles.
  suppressPersistentBassPedal(frames);

  // Build the chord timeline once. The global score and rolling windows reuse
  // these events, avoiding repeated frame-level chord extraction.
  const chordEvents = extractChordEvents(frames);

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

    const selectedChordEvents = chordEvents.filter((event) => {
      const center = (event.start + event.end) * 0.5;
      return center >= start && center < end;
    });
    const result = analyzeWindow(selected, selectedChordEvents);
    if (!result) continue;

    windows.push({
      ...result,
      duration: end - start,
    });
  }

  if (!windows.length) return empty;

  const support = new Map<string, number>();
  let totalSupport = 0;
  let confidenceTotal = 0;
  let marginTotal = 0;
  let frameTotal = 0;

  // The whole-track estimate anchors the primary key. Overlapping short
  // windows still report local changes, but a barely winning local window
  // cannot overturn stronger evidence accumulated across the complete song.
  const globalResult = analyzeWindow(frames, chordEvents, true);
  if (globalResult) {
    const quality = 0.25 + 0.75 * globalResult.confidence;
    const fit = clamp((globalResult.profile + 0.1) / 0.8, 0, 1);
    // A full-track estimate has broader harmonic context than any
    // individual 12-second window. Give it enough total weight to anchor the
    // dominant key, while still allowing repeated local windows to reveal
    // sustained modulations and key changes.
    const weight =
      duration * 2.0 * quality * (0.5 + 0.5 * fit);

    support.set(
      globalResult.key,
      (support.get(globalResult.key) || 0) + weight,
    );
    totalSupport += weight;
    confidenceTotal += globalResult.confidence * weight;
    marginTotal += globalResult.margin * weight;
    frameTotal += globalResult.frames;
  }

  for (const segment of windows) {
    const quality = 0.25 + 0.75 * segment.confidence;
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
  const runnerUpWeight = ranked[1]?.[1] || 0;
  const dominantShare = totalSupport > 0
    ? dominantWeight / totalSupport
    : 0;
  const globalSeparation = totalSupport > 0
    ? Math.max(0, dominantWeight - runnerUpWeight) / totalSupport
    : 0;

  if (dominantShare < 0.3) return empty;

  const changes = ranked
    .slice(1)
    .filter(([, weight]) => totalSupport > 0 && weight / totalSupport >= 0.06)
    .slice(0, 3)
    .map(([key, weight]) =>
      key + " (" + Math.round((weight / totalSupport) * 100) + "%)",
    )
    .join(", ");

  const averageConfidence =
    totalSupport > 0 ? confidenceTotal / totalSupport : 0;
  // Confidence reflects three independent signals: local evidence quality,
  // temporal dominance and separation from the runner-up key.
  const confidence = clamp(
    0.35 * averageConfidence +
      0.35 * dominantShare +
      0.30 * globalSeparation,
    0,
    1,
  );

  return {
    key: dominantKey,
    camelot: getCamelotKey(dominantKey),
    confidence,
    margin: totalSupport > 0 ? marginTotal / totalSupport : 0,
    frames: frameTotal,
    changes,
  };
}
