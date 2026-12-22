import assert from "node:assert/strict";
import ts from "typescript";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const compiled = path.join(os.tmpdir(), `remix-loudness-${process.pid}.mjs`);

const source = await fs.readFile("src/audio/loudness.ts", "utf8");
const javascript = ts.transpile(source, {
  module: ts.ModuleKind.ES2022,
  target: ts.ScriptTarget.ES2022,
});
await fs.writeFile(compiled, javascript, "utf8");

const { measureLoudness, measureTruePeak } = await import(pathToFileURL(compiled).href);
const sampleRate = 8000;
const duration = 20;
const frequency = 1000;

function stereoSegments(segments) {
  const totalFrames = segments.reduce((sum, segment) => sum + segment.seconds, 0) * sampleRate;
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  let offset = 0;

  for (const segment of segments) {
    const frames = segment.seconds * sampleRate;
    const amplitude = 10 ** (segment.dbfs / 20);
    for (let i = 0; i < frames; i++) {
      const value = amplitude * Math.sin((2 * Math.PI * frequency * (offset + i)) / sampleRate);
      left[offset + i] = value;
      right[offset + i] = value;
    }
    offset += frames;
  }

  return [left, right];
}

function measureLra(segments) {
  const [left, right] = stereoSegments(segments);
  return measureLoudness(left, right, sampleRate, false);
}

try {
  const test1 = measureLra([
    { dbfs: -20, seconds: duration },
    { dbfs: -30, seconds: duration },
  ]);
  assert.ok(Math.abs(test1.lra - 10) <= 1, `EBU LRA case 1: ${test1.lra}`);

  const test2 = measureLra([
    { dbfs: -20, seconds: duration },
    { dbfs: -15, seconds: duration },
  ]);
  assert.ok(Math.abs(test2.lra - 5) <= 1, `EBU LRA case 2: ${test2.lra}`);

  const test3 = measureLra([
    { dbfs: -40, seconds: duration },
    { dbfs: -20, seconds: duration },
  ]);
  assert.ok(Math.abs(test3.lra - 20) <= 1, `EBU LRA case 3: ${test3.lra}`);

  const test4 = measureLra([
    { dbfs: -50, seconds: duration },
    { dbfs: -35, seconds: duration },
    { dbfs: -20, seconds: duration },
    { dbfs: -35, seconds: duration },
    { dbfs: -50, seconds: duration },
  ]);
  assert.ok(Math.abs(test4.lra - 15) <= 1, `EBU LRA case 4: ${test4.lra}`);

  // Four seconds of a steady 1 kHz tone verifies I, M, S and 4x true peak.
  const [left, right] = stereoSegments([{ dbfs: -20, seconds: 4 }]);
  // measureLoudness applies K-weighting in place; keep the source PCM intact
  // because the mono true-peak check below must use unfiltered samples.
  const steady = measureLoudness(left.slice(), right.slice(), 8000);
  assert.ok(Number.isFinite(steady.integrated), "Integrated must be finite");
  assert.ok(Number.isFinite(steady.momentaryMax), "Momentary max must be finite");
  assert.ok(Number.isFinite(steady.shortTermMax), "Short-term max must be finite");
  assert.ok(Math.abs(steady.integrated - steady.momentaryMax) < 0.2);
  assert.ok(Math.abs(steady.integrated - steady.shortTermMax) < 0.2);
  assert.ok(Math.abs(steady.truePeak - -20) < 0.2, `True peak: ${steady.truePeak}`);

  // Mono input must not be counted twice by the instant analyzer's loudness pass.
  const mono = measureLoudness(left.slice(), right.slice(), 8000, false, 1);
  const duplicatedStereo = measureLoudness(left.slice(), right.slice(), 8000, false, 2);
  assert.ok(
    Math.abs((duplicatedStereo.integrated - mono.integrated) - 3.0103) < 0.15,
    `Mono/stereo channel weighting: ${duplicatedStereo.integrated - mono.integrated}`,
  );
  const monoTruePeak = measureTruePeak(left, right, 1);
  assert.ok(
    Math.abs(monoTruePeak - steady.truePeak) < 0.01,
    `Mono true peak: ${monoTruePeak}`,
  );

  // EBU Tech 3341 calibration: stereo 1 kHz, -23 dBFS per-channel peak.
  const calibrationRate = 48000;
  const calibrationFrames = 20 * calibrationRate;
  const calibrationAmplitude = 10 ** (-23 / 20);
  const calibrationLeft = new Float32Array(calibrationFrames);
  const calibrationRight = new Float32Array(calibrationFrames);
  for (let i = 0; i < calibrationFrames; i++) {
    const value = calibrationAmplitude * Math.sin((2 * Math.PI * 1000 * i) / calibrationRate);
    calibrationLeft[i] = value;
    calibrationRight[i] = value;
  }
  const calibration = measureLoudness(calibrationLeft, calibrationRight, calibrationRate);
  for (const [name, value] of [
    ["Integrated", calibration.integrated],
    ["Momentary", calibration.momentaryMax],
    ["Short-term", calibration.shortTermMax],
  ]) {
    assert.ok(Math.abs(value + 23) <= 0.1, `EBU -23 LUFS calibration ${name}: ${value}`);
  }

  // EBU Tech 3341 true-peak minimum-requirement sine tests (cases 15-19).
  function truePeakTone(freq, amplitude, phase) {
    const sr = 48000;
    const count = sr;
    const left = new Float32Array(count);
    const right = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const value = amplitude * Math.sin((2 * Math.PI * freq * i) / sr + phase);
      left[i] = value;
      right[i] = value;
    }
    return measureLoudness(left, right, sr).truePeak;
  }

  const tp15 = truePeakTone(12000, 0.5, 0);
  const tp16 = truePeakTone(12000, 0.5, Math.PI / 4);
  const tp17 = truePeakTone(8000, 0.5, Math.PI / 3);
  const tp18 = truePeakTone(6000, 0.5, (3 * Math.PI) / 8);
  const tp19 = truePeakTone(12000, 1.41, Math.PI / 4);
  for (const [caseNo, value] of [[15, tp15], [16, tp16], [17, tp17], [18, tp18]]) {
    assert.ok(value >= -6.4 && value <= -5.8, `EBU true-peak case ${caseNo}: ${value}`);
  }
  assert.ok(tp19 >= 2.6 && tp19 <= 3.2, `EBU true-peak case 19: ${tp19}`);

  // Doubling amplitude should increase programme loudness by about 6.02 LU.
  const [quietL, quietR] = stereoSegments([{ dbfs: -30, seconds: 4 }]);
  const [loudL, loudR] = stereoSegments([{ dbfs: -24, seconds: 4 }]);
  const quiet = measureLoudness(quietL, quietR, 8000, false);
  const loud = measureLoudness(loudL, loudR, 8000, false);
  assert.ok(Math.abs((loud.integrated - quiet.integrated) - 6) < 0.15);

  // Silence must return negative infinity, which the UI formats as an em dash.
  const silence = measureLoudness(new Float32Array(8000), new Float32Array(8000), 8000);
  assert.equal(silence.integrated, Number.NEGATIVE_INFINITY);
  assert.equal(silence.momentaryMax, Number.NEGATIVE_INFINITY);
  assert.equal(silence.shortTermMax, Number.NEGATIVE_INFINITY);

  console.log({
    ebU_LRA_case_1: test1.lra,
    ebU_LRA_case_2: test2.lra,
    ebU_LRA_case_3: test3.lra,
    ebU_LRA_case_4: test4.lra,
    steadyIntegrated: steady.integrated,
    steadyMomentaryMax: steady.momentaryMax,
    steadyShortTermMax: steady.shortTermMax,
    steadyTruePeak: steady.truePeak,
    EBU_calibration: calibration.integrated,
    EBU_true_peak_cases_15_to_19: [tp15, tp16, tp17, tp18, tp19],
    amplitudeDelta: loud.integrated - quiet.integrated,
    silence: "PASS",
  });
} finally {
  await fs.rm(compiled, { force: true });
}
