const FRAME_SIZE = 2048;
const HOP_SECONDS = 0.01;

const MIN_BPM = 45;
const MAX_BPM = 220;

const FEATURE_WEIGHTS = [0.34, 0.24, 0.27, 0.15] as const;
const WINDOW_SECONDS = 24;
const WINDOW_STEP_SECONDS = 12;
const TEMPO_MATCH_TOLERANCE = 0.035;

type TempoCandidate = {
  bpm: number;
  confidence: number;
  lag: number;
  consensus: number;
  gridScore: number;
  rank: number;
};

type TempoWindow = {
  start: number;
  end: number;
  bestLag: number;
  bestScore: number;
};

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

/**
 * Remove slow envelope movement and normalize each onset feature separately.
 * This prevents loud bass or bright hi-hats from dominating every other band.
 */
function normalizeOnset(values: number[]) {
  const output = new Float64Array(values.length);
  let energy = 0;

  for (let i = 0; i < values.length; i++) {
    const from = Math.max(0, i - 6);
    const to = Math.min(values.length, i + 7);
    let localMean = 0;

    for (let j = from; j < to; j++) localMean += values[j];
    localMean /= Math.max(1, to - from);

    const value = Math.max(0, values[i] - localMean);
    output[i] = value;
    energy += value * value;
  }

  const rms = Math.sqrt(energy / Math.max(1, output.length));
  if (rms <= 1e-12) return output;

  for (let i = 0; i < output.length; i++) {
    // Log-like compression limits isolated transients without flattening
    // the weaker rhythmic events that are useful for beat tracking.
    output[i] = Math.log1p(output[i] / rms);
  }

  return output;
}

function normalizedCorrelation(
  envelope: Float64Array,
  lag: number,
  start: number,
  end: number,
) {
  let cross = 0;
  let energyA = 0;
  let energyB = 0;

  for (let i = start + lag; i < end; i++) {
    const a = envelope[i];
    const b = envelope[i - lag];

    cross += a * b;
    energyA += a * a;
    energyB += b * b;
  }

  if (energyA <= 1e-16 || energyB <= 1e-16) return 0;
  return cross / Math.sqrt(energyA * energyB);
}

function featureCorrelation(
  features: Float64Array[],
  lag: number,
  start: number,
  end: number,
) {
  let weighted = 0;
  let totalWeight = 0;

  for (let feature = 0; feature < features.length; feature++) {
    const weight = FEATURE_WEIGHTS[feature];
    const score = normalizedCorrelation(
      features[feature],
      lag,
      start,
      end,
    );

    weighted += Math.max(0, score) * weight;
    totalWeight += weight;
  }

  return totalWeight > 0 ? weighted / totalWeight : 0;
}


/**
 * Score how much onset energy falls on a candidate beat grid.
 *
 * Plain autocorrelation often returns a strong subdivision (hi-hats) or a
 * half-time pulse (backbeat). A phase-optimized beat grid rewards candidates
 * that explain repeated low/mid-register attacks across the whole excerpt.
 * Bass is weighted more heavily than high-frequency transients so hats alone
 * cannot force the estimate to double time.
 */
function beatGridEvidence(
  features: Float64Array[],
  lag: number,
  start: number,
  end: number,
) {
  // Keep the fractional frame period. Rounding a 37.5-frame beat to 38
  // accumulates drift and eventually moves the grid away from real attacks.
  const period = Math.max(1, lag);
  const phaseCount = Math.ceil(period);
  const tolerance = Math.max(1, Math.min(3, Math.round(period * 0.04)));
  const weights = [0.12, 0.48, 0.30, 0.10];
  const frameCount = Math.max(1, end - start);
  let best = 0;

  for (let phase = 0; phase < phaseCount; phase++) {
    let sum = 0;
    let lowEven = 0;
    let lowOdd = 0;

    for (
      let beatIndex = 0, beatPosition = start + phase;
      beatPosition < end;
      beatIndex++, beatPosition = start + phase + beatIndex * period
    ) {
      const beat = Math.round(beatPosition);
      let pulse = 0;
      let lowPulse = 0;

      for (let offset = -tolerance; offset <= tolerance; offset++) {
        const frame = beat + offset;
        if (frame < start || frame >= end) continue;

        let value = 0;
        for (let feature = 0; feature < features.length; feature++) {
          value += features[feature][frame] * weights[feature];
        }
        pulse = Math.max(pulse, value);
        lowPulse = Math.max(lowPulse, features[1][frame]);
      }

      sum += pulse;
      if (beatIndex % 2 === 0) lowEven += lowPulse;
      else lowOdd += lowPulse;
    }

    // A false double-time grid often alternates between strong on-beat kicks
    // and weak offbeat events. Penalize that alternation using low-band energy
    // only, so an ordinary snare backbeat does not distort the pulse measure.
    const lowTotal = lowEven + lowOdd;
    const alternation = lowTotal > 1e-12
      ? Math.abs(lowEven - lowOdd) / lowTotal
      : 0;
    const regularized = (sum / frameCount) * (1 - 0.72 * alternation);

    if (regularized > best) best = regularized;
  }

  return best;
}

function matchesTempoFamily(localBpm: number, candidateBpm: number) {
  const ratio = localBpm / candidateBpm;
  const relatives = [0.5, 1, 2];
  return relatives.some(
    (target) => Math.abs(ratio - target) / target <= TEMPO_MATCH_TOLERANCE,
  );
}

function interpolatePeak(scores: Float64Array, index: number) {
  const left = index > 0 ? scores[index - 1] : scores[index];
  const center = scores[index];
  const right = index + 1 < scores.length
    ? scores[index + 1]
    : scores[index];

  const denominator = left - 2 * center + right;
  if (Math.abs(denominator) <= 1e-12) return 0;

  return Math.max(
    -0.5,
    Math.min(0.5, 0.5 * (left - right) / denominator),
  );
}

function findWindowTempo(
  features: Float64Array[],
  start: number,
  end: number,
  minLag: number,
  maxLag: number,
) {
  let bestLag = 0;
  let bestScore = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const score = featureCorrelation(features, lag, start, end);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (!bestLag) return { bestLag: 0, bestScore: 0 };

  return {
    bestLag: bestLag + interpolatePeak(
      Float64Array.from(
        { length: maxLag - minLag + 1 },
        (_, i) => featureCorrelation(features, minLag + i, start, end),
      ),
      bestLag - minLag,
    ),
    bestScore,
  };
}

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
    return { bpm: 0, confidence: 0, candidates: [] as { bpm: number; confidence: number; score: number }[] };
  }

  const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
  const frameRate = sampleRate / hop;

  // Choose a phase-safe mono fold. A simple L+R average can erase a
  // deliberately anti-phase recording, so use L-R for strongly negative
  // inter-channel correlation.
  let leftEnergy = 0;
  let rightEnergy = 0;
  let crossEnergy = 0;
  for (let i = 0; i < length; i++) {
    leftEnergy += left[i] * left[i];
    rightEnergy += right[i] * right[i];
    crossEnergy += left[i] * right[i];
  }
  const channelCorrelation = crossEnergy /
    Math.sqrt(Math.max(1e-16, leftEnergy * rightEnergy));
  const useDifferenceFold = channelCorrelation < -0.25;

  const real = new Float64Array(FRAME_SIZE);
  const imag = new Float64Array(FRAME_SIZE);
  const previous = new Float64Array(FRAME_SIZE / 2);
  const window = new Float64Array(FRAME_SIZE);

  for (let i = 0; i < FRAME_SIZE; i++) {
    window[i] = 0.5 - 0.5 * Math.cos(
      (2 * Math.PI * i) / (FRAME_SIZE - 1),
    );
  }

  const fluxAll: number[] = [];
  const fluxLow: number[] = [];
  const fluxMid: number[] = [];
  const fluxHigh: number[] = [];

  // 1. Multi-band spectral flux. Using frequency bands separately keeps
  // bass transients, body/percussion and high-frequency attacks represented.
  for (
    let start = 0;
    start + FRAME_SIZE <= length;
    start += hop
  ) {
    for (let i = 0; i < FRAME_SIZE; i++) {
      const leftSample = left[start + i];
      const rightSample = right[start + i];
      const mono = useDifferenceFold
        ? (leftSample - rightSample) * 0.5
        : (leftSample + rightSample) * 0.5;
      real[i] = mono * window[i];
      imag[i] = 0;
    }

    fft(real, imag);

    let total = 0;
    let low = 0;
    let mid = 0;
    let high = 0;

    for (let bin = 2; bin < FRAME_SIZE / 2; bin++) {
      const magnitude = Math.hypot(real[bin], imag[bin]);
      const difference = Math.max(0, magnitude - previous[bin]);
      previous[bin] = magnitude;

      if (difference <= 0) continue;

      const frequency = (bin * sampleRate) / FRAME_SIZE;
      total += difference;

      if (frequency >= 35 && frequency < 180) {
        low += difference;
      } else if (frequency >= 180 && frequency < 2200) {
        mid += difference;
      } else if (frequency >= 2200 && frequency < 10000) {
        high += difference;
      }
    }

    fluxAll.push(total);
    fluxLow.push(low);
    fluxMid.push(mid);
    fluxHigh.push(high);
  }

  if (fluxAll.length < frameRate * 3) {
    return { bpm: 0, confidence: 0, candidates: [] as { bpm: number; confidence: number; score: number }[] };
  }

  const features = [
    normalizeOnset(fluxAll),
    normalizeOnset(fluxLow),
    normalizeOnset(fluxMid),
    normalizeOnset(fluxHigh),
  ];

  const minLag = Math.max(1, Math.floor((60 * frameRate) / MAX_BPM));
  const maxLag = Math.ceil((60 * frameRate) / MIN_BPM);
  const frameCount = features[0].length;

  // 2. Global autocorrelation plus overlapping local tempograms.
  // Local windows make a short intro/drop less likely to dictate the BPM
  // of the complete track.
  const windowSize = Math.min(
    frameCount,
    Math.max(1, Math.round(frameRate * WINDOW_SECONDS)),
  );
  const windowStep = Math.max(
    1,
    Math.round(frameRate * WINDOW_STEP_SECONDS),
  );
  const windows: TempoWindow[] = [];

  for (let start = 0; start + Math.min(windowSize, frameRate * 5) <= frameCount; start += windowStep) {
    const end = Math.min(frameCount, start + windowSize);
    const result = findWindowTempo(features, start, end, minLag, maxLag);

    windows.push({
      start,
      end,
      bestLag: result.bestLag,
      bestScore: result.bestScore,
    });

    if (end === frameCount) break;
  }

  if (!windows.length) {
    const result = findWindowTempo(features, 0, frameCount, minLag, maxLag);
    windows.push({
      start: 0,
      end: frameCount,
      bestLag: result.bestLag,
      bestScore: result.bestScore,
    });
  }

  const globalScores = new Float64Array(maxLag - minLag + 1);
  const localScores = new Float64Array(maxLag - minLag + 1);
  const combinedScores = new Float64Array(maxLag - minLag + 1);

  for (let lag = minLag; lag <= maxLag; lag++) {
    const index = lag - minLag;
    globalScores[index] = featureCorrelation(
      features,
      lag,
      0,
      frameCount,
    );

    let localTotal = 0;
    let localWeight = 0;

    for (const segment of windows) {
      const durationWeight = Math.sqrt(
        (segment.end - segment.start) / Math.max(1, windowSize),
      );
      localTotal +=
        featureCorrelation(features, lag, segment.start, segment.end) *
        durationWeight;
      localWeight += durationWeight;
    }

    localScores[index] = localWeight > 0
      ? localTotal / localWeight
      : globalScores[index];

    combinedScores[index] =
      0.62 * globalScores[index] +
      0.38 * localScores[index];
  }

  // 3. Keep only local maxima and interpolate each tempo peak.
  const candidates: TempoCandidate[] = [];

  for (let i = 0; i < combinedScores.length; i++) {
    const current = combinedScores[i];
    const previousScore = i > 0 ? combinedScores[i - 1] : 0;
    const nextScore = i + 1 < combinedScores.length
      ? combinedScores[i + 1]
      : 0;

    if (
      current < previousScore ||
      current <= nextScore ||
      current < 0.055
    ) {
      continue;
    }

    const refinedLag = minLag + i + interpolatePeak(combinedScores, i);
    if (refinedLag <= 0) continue;

    const bpm = (60 * frameRate) / refinedLag;
    if (bpm < MIN_BPM || bpm > MAX_BPM) continue;

    // Consensus counts the number of time windows whose strongest local
    // period agrees with this candidate, without confusing half/double time.
    let matchingWindows = 0;
    let availableWindows = 0;

    for (const segment of windows) {
      if (segment.bestLag <= 0 || segment.bestScore < 0.055) continue;
      const localBpm = (60 * frameRate) / segment.bestLag;
      availableWindows++;
      // A window may lock onto the tactus, half-time or double-time pulse.
      // Count these as one metrical family when measuring temporal consensus.
      if (matchesTempoFamily(localBpm, bpm))
        matchingWindows++;
    }

    const consensus = availableWindows > 0
      ? matchingWindows / availableWindows
      : 0;
    const confidence =
      0.82 * current + 0.18 * consensus * current;

    candidates.push({
      bpm,
      confidence,
      lag: refinedLag,
      consensus,
      gridScore: beatGridEvidence(features, refinedLag, 0, frameCount),
      rank: 0,
    });
  }

  // Add explicit half/double-time hypotheses for every real peak. A beat
  // subdivision is not guaranteed to form a separate local maximum in the
  // autocorrelation curve, so relying only on local peaks can miss the true
  // tactus (for example, returning 80 when the track is 160 BPM).
  const observedPeaks = [...candidates];
  for (const peak of observedPeaks) {
    for (const bpm of [peak.bpm / 2, peak.bpm * 2]) {
      if (bpm < MIN_BPM || bpm > MAX_BPM) continue;

      const lag = (60 * frameRate) / bpm;
      const position = lag - minLag;
      if (position < 0 || position > combinedScores.length - 1) continue;

      const lowerIndex = Math.floor(position);
      const upperIndex = Math.min(combinedScores.length - 1, lowerIndex + 1);
      const fraction = position - lowerIndex;
      const current =
        combinedScores[lowerIndex] * (1 - fraction) +
        combinedScores[upperIndex] * fraction;
      if (current < 0.025) continue;

      let matchingWindows = 0;
      let availableWindows = 0;
      for (const segment of windows) {
        if (segment.bestLag <= 0 || segment.bestScore < 0.055) continue;
        const localBpm = (60 * frameRate) / segment.bestLag;
        availableWindows++;
        if (matchesTempoFamily(localBpm, bpm)) matchingWindows++;
      }

      const consensus = availableWindows > 0
        ? matchingWindows / availableWindows
        : 0;
      const confidence = 0.82 * current + 0.18 * consensus * current;

      candidates.push({
        bpm,
        confidence,
        lag,
        consensus,
        gridScore: beatGridEvidence(features, lag, 0, frameCount),
        rank: 0,
      });
    }
  }

  if (!candidates.length) {
    return { bpm: 0, confidence: 0, candidates: [] as { bpm: number; confidence: number; score: number }[] };
  }

  // 4. Rank peaks using both periodicity and beat-grid alignment.
  // Autocorrelation alone can mistake a subdivision for the main beat.
  const maxCorrelation = Math.max(
    1e-12,
    ...candidates.map((candidate) => candidate.confidence),
  );
  const maxGridScore = Math.max(
    1e-12,
    ...candidates.map((candidate) => candidate.gridScore),
  );

  for (const candidate of candidates) {
    const periodicity = candidate.confidence / maxCorrelation;
    const grid = candidate.gridScore / maxGridScore;
    candidate.rank = 0.42 * periodicity + 0.58 * grid;
  }

  candidates.sort((a, b) => b.rank - a.rank);

  // Merge adjacent FFT-lag peaks that describe the same tempo.
  const uniqueCandidates: TempoCandidate[] = [];
  for (const candidate of candidates) {
    const duplicate = uniqueCandidates.some(
      (existing) =>
        Math.abs(existing.bpm - candidate.bpm) /
          Math.max(existing.bpm, candidate.bpm) < 0.025,
    );
    if (!duplicate) uniqueCandidates.push(candidate);
    if (uniqueCandidates.length >= 8) break;
  }

  const selected = uniqueCandidates[0];
  const strength = Math.max(
    0,
    Math.min(1, (selected.confidence - 0.035) / 0.42),
  );
  const confidence = Math.max(
    0,
    Math.min(1, 0.62 * strength + 0.23 * selected.consensus + 0.15 * selected.rank),
  );

  return {
    bpm: selected.bpm,
    confidence,
    candidates: uniqueCandidates.map((candidate) => ({
      bpm: candidate.bpm,
      confidence: candidate.confidence,
      score: candidate.rank,
    })),
  };
}
