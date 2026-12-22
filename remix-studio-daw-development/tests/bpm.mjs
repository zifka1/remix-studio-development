
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { pathToFileURL } from "node:url";

const compiled = path.join(os.tmpdir(), `remix-bpm-${process.pid}.mjs`);

function makeClickTrack(bpm, sampleRate, seconds = 12) {
  const length = Math.floor(sampleRate * seconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const beatSamples = (60 * sampleRate) / bpm;

  for (let beat = 0; ; beat++) {
    const start = Math.round(beat * beatSamples);
    if (start >= length) break;

    const count = Math.min(1400, length - start);

    for (let i = 0; i < count; i++) {
      const time = i / sampleRate;
      const body =
        Math.exp(-time * 48) * Math.sin(2 * Math.PI * 65 * time);
      const click = Math.exp(-time * 900) * 0.35;
      const value = 0.8 * (body + click);

      left[start + i] = value;
      right[start + i] = value;
    }
  }

  return { left, right };
}

try {
  const source = await fs.readFile("src/audio/bpm.ts", "utf8");

  const javascript = ts.transpile(source, {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  });

  await fs.writeFile(compiled, javascript, "utf8");

  const { detectBpm } = await import(pathToFileURL(compiled).href);

  const cases = [
    { bpm: 120, sampleRate: 44100 },
    { bpm: 147, sampleRate: 44100 },
    { bpm: 147, sampleRate: 48000 },
    { bpm: 160, sampleRate: 44100 },
    { bpm: 190, sampleRate: 44100 },
    { bpm: 90, sampleRate: 44100 },
    { bpm: 95, sampleRate: 44100 },
    { bpm: 98, sampleRate: 48000 },
  ];

  const results = [];

  for (const test of cases) {
    const { left, right } = makeClickTrack(
      test.bpm,
      test.sampleRate,
    );

    const result = detectBpm(left, right, test.sampleRate);

    assert.ok(
      Math.abs(result.bpm - test.bpm) <= 2,
      `Expected ${test.bpm} BPM, got ${result.bpm.toFixed(2)} BPM`,
    );

    assert.ok(
      result.confidence >= 0.2,
      `Weak confidence for ${test.bpm} BPM: ${result.confidence}`,
    );

    results.push({
      expected: test.bpm,
      detected: Number(result.bpm.toFixed(2)),
      sampleRate: test.sampleRate,
      confidence: Number(result.confidence.toFixed(3)),
    });
  }

  // Anti-phase stereo must not cancel the beat signal during downmixing.
  const antiPhase = makeClickTrack(98, 44100, 12);
  for (let i = 0; i < antiPhase.right.length; i++)
    antiPhase.right[i] = -antiPhase.left[i];
  const antiPhaseResult = detectBpm(
    antiPhase.left,
    antiPhase.right,
    44100,
  );
  assert.ok(
    Math.abs(antiPhaseResult.bpm - 98) <= 2,
    "Expected 98 BPM from anti-phase stereo, got " +
      antiPhaseResult.bpm.toFixed(2),
  );

  const silence = new Float32Array(8 * 44100);
  const silentResult = detectBpm(silence, silence, 44100);

  assert.equal(silentResult.bpm, 0);
  assert.equal(silentResult.confidence, 0);

  console.log({
    bpmTests: results,
    antiPhaseStereo: Number(antiPhaseResult.bpm.toFixed(2)),
    silence: "PASS",
  });
} finally {
  await fs.rm(compiled, { force: true });
}
