/**
 * ITU-R BS.1770-5 / EBU R128 loudness analysis for mono and stereo PCM.
 *
 * 100 ms update step:
 * - 400 ms Momentary and Integrated blocks (75% overlap).
 * - 3 s Short-term blocks (2.9 s overlap, satisfying EBU Tech 3342).
 *
 * The channel arrays are K-weighted in place. Pass copies when the original
 * PCM must remain untouched.
 */
export type LoudnessMetrics = {
  integrated: number;
  momentaryMax: number;
  shortTermMax: number;
  lra: number;
  truePeak: number;
};

const ABSOLUTE_GATE = -70;
const INTEGRATED_RELATIVE_GATE = 10;
const LRA_RELATIVE_GATE = 20;
const FRAME_SECONDS = 0.1;
const MOMENTARY_FRAMES = 4;
const SHORT_TERM_FRAMES = 30;

/**
 * Four-phase, 48-tap FIR interpolator from ITU-R BS.1770-5 Annex 2.
 * Rows are input-sample delays; columns are the four output phases.
 */
const TRUE_PEAK_FIR = [
  [0.001708984375, -0.0291748046875, -0.0189208984375, -0.00830078125],
  [0.010986328125, 0.029296875, 0.0330810546875, 0.014892578125],
  [-0.0196533203125, -0.0517578125, -0.0582275390625, -0.026611328125],
  [0.033203125, 0.089111328125, 0.1015625, 0.047607421875],
  [-0.0594482421875, -0.16650390625, -0.2003173828125, -0.102294921875],
  [0.1373291015625, 0.465087890625, 0.77978515625, 0.97216796875],
  [0.97216796875, 0.77978515625, 0.465087890625, 0.1373291015625],
  [-0.102294921875, -0.2003173828125, -0.16650390625, -0.0594482421875],
  [0.047607421875, 0.1015625, 0.089111328125, 0.033203125],
  [-0.026611328125, -0.0582275390625, -0.0517578125, -0.0196533203125],
  [0.014892578125, 0.0330810546875, 0.029296875, 0.010986328125],
  [-0.00830078125, -0.0189208984375, -0.0291748046875, 0.001708984375],
] as const;

const toLufs = (energy: number) =>
  energy > 0 ? -0.691 + 10 * Math.log10(energy) : Number.NEGATIVE_INFINITY;

const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;

const max = (values: number[]) =>
  values.reduce((result, value) => Math.max(result, value), Number.NEGATIVE_INFINITY);

function applyBiquad(
  data: Float32Array,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number,
) {
  let z1 = 0;
  let z2 = 0;

  for (let i = 0; i < data.length; i++) {
    const input = data[i];
    const output = b0 * input + z1;
    z1 = b1 * input - a1 * output + z2;
    z2 = b2 * input - a2 * output;
    data[i] = output;
  }
}

/** K-weighting: high-shelf stage followed by the RLB high-pass stage. */
function applyKWeighting(data: Float32Array, sampleRate: number) {
  // Stage 1: high-shelf filter.
  const shelfK = Math.tan((Math.PI * 1681.974) / sampleRate);
  const shelfQ = 0.707175;
  const shelfV = 1.584864;
  const shelfW = 1.25872;
  const shelfA = 1 + shelfK / shelfQ + shelfK * shelfK;

  applyBiquad(
    data,
    (shelfV + (shelfW * shelfK) / shelfQ + shelfK * shelfK) / shelfA,
    (2 * (shelfK * shelfK - shelfV)) / shelfA,
    (shelfV - (shelfW * shelfK) / shelfQ + shelfK * shelfK) / shelfA,
    (2 * (shelfK * shelfK - 1)) / shelfA,
    (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA,
  );

  // Stage 2: RLB high-pass filter.
  const highPassK = Math.tan((Math.PI * 38.135) / sampleRate);
  const highPassQ = 0.500327;
  const highPassA = 1 + highPassK / highPassQ + highPassK * highPassK;

  applyBiquad(
    data,
    1,
    -2,
    1,
    (2 * (highPassK * highPassK - 1)) / highPassA,
    (1 - highPassK / highPassQ + highPassK * highPassK) / highPassA,
  );
}

/** 4-phase FIR true-peak estimate; floating-point processing needs no -12.04 dB pad. */
function channelTruePeak(data: Float32Array) {
  let peak = 0;
  const taps = TRUE_PEAK_FIR.length;

  // Only evaluate complete FIR windows. Zero-padding the start or end of a
  // file creates artificial filter transients that are not part of the
  // continuous PCM stream and can violate the EBU sine-wave TP test signals.
  if (data.length < taps) {
    for (const sample of data) peak = Math.max(peak, Math.abs(sample));
    return peak;
  }

  for (let n = taps - 1; n < data.length; n++) {
    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;

    for (let tap = 0; tap < taps; tap++) {
      const index = n - tap;
      if (index < 0 || index >= data.length) continue;
      const input = data[index];
      const row = TRUE_PEAK_FIR[tap];
      p0 += input * row[0];
      p1 += input * row[1];
      p2 += input * row[2];
      p3 += input * row[3];
    }

    peak = Math.max(peak, Math.abs(p0), Math.abs(p1), Math.abs(p2), Math.abs(p3));
  }

  return peak;
}

function toDbtp(linear: number) {
  return linear > 0 ? 20 * Math.log10(linear) : Number.NEGATIVE_INFINITY;
}

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return Number.NEGATIVE_INFINITY;
  // Matches the percentile indexing in EBU Tech 3342-2023 MATLAB reference.
  return sorted[Math.round((sorted.length - 1) * p)];
}

/**
 * Measures BS.1770 loudness and EBU LRA.
 *
 * @param measureTruePeak Set false for tests that only exercise loudness/LRA.
 *                        Production analysis should leave this enabled.
 */
function measureTruePeakValue(
  left: Float32Array,
  right: Float32Array,
  channelCount: 1 | 2,
) {
  if (left.length !== right.length)
    throw new Error("Left and right audio buffers must have equal lengths.");

  return toDbtp(
    Math.max(
      channelTruePeak(left),
      channelCount === 2 ? channelTruePeak(right) : 0,
    ),
  );
}

export { measureTruePeakValue as measureTruePeak };

export function measureLoudness(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  measureTruePeak = true,
  channelCount: 1 | 2 = 2,
): LoudnessMetrics {
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate))
    throw new Error("A valid audio sample rate is required.");
  if (left.length !== right.length)
    throw new Error("Left and right audio buffers must have equal lengths.");

  // True peak and the caller's sample-peak/RMS readings must use unweighted PCM.
  const truePeak = measureTruePeak
    ? measureTruePeakValue(left, right, channelCount)
    : Number.NEGATIVE_INFINITY;

  applyKWeighting(left, sampleRate);
  if (channelCount === 2) applyKWeighting(right, sampleRate);

  const frameSize = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  const frameCount = Math.floor(left.length / frameSize);
  const prefix = new Float64Array(frameCount + 1);

  // Sum of the mean-square energy of both channels for each 100 ms frame.
  for (let frame = 0; frame < frameCount; frame++) {
    const start = frame * frameSize;
    const end = start + frameSize;
    let energy = 0;

    for (let i = start; i < end; i++)
      energy += left[i] * left[i] +
        (channelCount === 2 ? right[i] * right[i] : 0);

    prefix[frame + 1] = prefix[frame] + energy / frameSize;
  }

  const momentaryEnergy: number[] = [];
  const shortTermLoudness: number[] = [];

  // 400 ms sliding windows, advanced every 100 ms: 75% overlap.
  for (let end = MOMENTARY_FRAMES; end <= frameCount; end++) {
    momentaryEnergy.push(
      (prefix[end] - prefix[end - MOMENTARY_FRAMES]) / MOMENTARY_FRAMES,
    );
  }

  // 3 s sliding windows, advanced every 100 ms: 2.9 s overlap (96.7%).
  for (let end = SHORT_TERM_FRAMES; end <= frameCount; end++) {
    const energy =
      (prefix[end] - prefix[end - SHORT_TERM_FRAMES]) / SHORT_TERM_FRAMES;
    shortTermLoudness.push(toLufs(energy));
  }

  // Integrated loudness: -70 LUFS absolute gate, then -10 LU relative gate.
  const absoluteGated = momentaryEnergy.filter(
    (energy) => toLufs(energy) > ABSOLUTE_GATE,
  );
  const absoluteMeanEnergy = mean(absoluteGated);
  const relativeThresholdEnergy =
    absoluteMeanEnergy * 10 ** (-INTEGRATED_RELATIVE_GATE / 10);
  const integratedEnergy = mean(
    absoluteGated.filter((energy) => energy > relativeThresholdEnergy),
  );

  // LRA: the relative threshold is derived from the absolute-gated 3 s blocks.
  const absoluteGatedShortTerm = shortTermLoudness.filter(
    (level) => level >= ABSOLUTE_GATE,
  );
  const shortTermMeanEnergy = mean(
    absoluteGatedShortTerm.map((level) => 10 ** (level / 10)),
  );
  const absoluteGatedShortTermLufs =
    shortTermMeanEnergy > 0
      ? 10 * Math.log10(shortTermMeanEnergy)
      : Number.NEGATIVE_INFINITY;
  const lraThreshold = absoluteGatedShortTermLufs - LRA_RELATIVE_GATE;
  const relativeGatedShortTerm = absoluteGatedShortTerm
    .filter((level) => level >= lraThreshold)
    .sort((a, b) => a - b);
  const lra =
    relativeGatedShortTerm.length > 1
      ? percentile(relativeGatedShortTerm, 0.95) -
        percentile(relativeGatedShortTerm, 0.1)
      : Number.NEGATIVE_INFINITY;

  return {
    integrated: toLufs(integratedEnergy),
    momentaryMax: max(momentaryEnergy.map(toLufs)),
    shortTermMax: max(shortTermLoudness),
    lra,
    truePeak,
  };
}
