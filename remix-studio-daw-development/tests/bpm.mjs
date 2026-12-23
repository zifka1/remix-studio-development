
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


function makeDrumGroove(bpm, sampleRate, seconds = 12, options = {}) {
  const length = Math.floor(sampleRate * seconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const beatSeconds = 60 / bpm;
  let noiseState = 0x12345678;

  function noise() {
    noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
    return (noiseState / 4294967296) * 2 - 1;
  }

  function addKick(time, accent = 1) {
    const start = Math.round(time * sampleRate);
    const count = Math.min(Math.floor(sampleRate * 0.16), length - start);
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate;
      const pitch = 78 - 24 * Math.exp(-t * 38);
      const body = Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t * 25);
      const click = Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-t * 190);
      left[start + i] += accent * (0.72 * body + 0.12 * click);
    }
  }

  function addSnare(time) {
    const start = Math.round(time * sampleRate);
    const count = Math.min(Math.floor(sampleRate * 0.11), length - start);
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate;
      const body = Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t * 25);
      const snap = noise() * Math.exp(-t * 34);
      left[start + i] += 0.22 * body + 0.16 * snap;
    }
  }

  function addHat(time, accent = 1) {
    const start = Math.round(time * sampleRate);
    const count = Math.min(Math.floor(sampleRate * 0.028), length - start);
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate;
      left[start + i] += accent * 0.075 * noise() * Math.exp(-t * 150);
    }
  }

  for (let beat = 0; beat * beatSeconds < seconds; beat++) {
    const time = beat * beatSeconds;
    addKick(time, beat % 4 === 0 ? 1 : 0.88);
    if (beat % 4 === 1 || beat % 4 === 3) addSnare(time);

    if (options.syncopated && beat % 4 === 2) {
      addKick(time + beatSeconds * 0.5, 0.54);
    }
  }

  const subdivision = options.subdivision || 2;
  for (let step = 0; step * beatSeconds / subdivision < seconds; step++) {
    const swing = options.swing && step % 2 === 1 ? 1.08 : 1;
    const time = step * beatSeconds / subdivision * swing;
    const accent = step % subdivision === 0 ? 0.9 : 1;
    addHat(time, accent);
  }

  for (let i = 0; i < length; i++) {
    const sample = Math.max(-0.98, Math.min(0.98, left[i]));
    left[i] = sample;
    right[i] = sample * (0.86 + 0.08 * Math.sin(i / sampleRate * 0.7));
  }

  return { left, right };
}

  const silence = new Float32Array(8 * 44100);
  const silentResult = detectBpm(silence, silence, 44100);

  assert.equal(silentResult.bpm, 0);
  assert.equal(silentResult.confidence, 0);


  // Drums plus subdivisions and syncopation: high-frequency hats must not
  // override the low/mid pulse or force a false double-time estimate.
  const grooveCases = [
    { bpm: 73, options: { subdivision: 4, swing: true } },
    { bpm: 95, options: { subdivision: 2, syncopated: true } },
    { bpm: 103, options: { subdivision: 4, swing: true, syncopated: true } },
    { bpm: 147, options: { subdivision: 2 } },
    { bpm: 174, options: { subdivision: 4, syncopated: true } },
  ];
  const grooveResults = [];

  for (const item of grooveCases) {
    const groove = makeDrumGroove(item.bpm, 44100, 12, item.options);
    const result = detectBpm(groove.left, groove.right, 44100);
    assert.ok(
      Math.abs(result.bpm - item.bpm) <= 3,
      "Groove expected " + item.bpm + " BPM, got " + result.bpm.toFixed(2),
    );
    assert.ok(
      Array.isArray(result.candidates) && result.candidates.length > 0,
      "Expected ranked BPM candidates for " + item.bpm,
    );
    grooveResults.push({
      expected: item.bpm,
      detected: Number(result.bpm.toFixed(2)),
      confidence: Number(result.confidence.toFixed(3)),
    });
  }

  console.log({
    bpmTests: results,
    grooveTests: grooveResults,
    antiPhaseStereo: Number(antiPhaseResult.bpm.toFixed(2)),
    silence: "PASS",
  });
} finally {
  await fs.rm(compiled, { force: true });
}
