import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  analyzeBpm,
  detectKeyCandidates,
  init,
} from "@libraz/libsonare/analysis";
import moduleFactory from "@libraz/libsonare/module/analysis";

const sampleRate = 22050;
const wasmBytes = await readFile(
  new URL("../public/sonare-analysis.wasm", import.meta.url),
);
const wasmBinary = Uint8Array.from(wasmBytes).buffer;
await init({ moduleFactory, wasmBinary });

const noteNames = [
  "C", "C#", "D", "D#", "E", "F",
  "F#", "G", "G#", "A", "A#", "B",
];

const profiles = [
  "krumhanslSchmuckler",
  "temperley",
  "shaath",
  "faraldoEdmt",
  "faraldoEdmm",
  "bellmanBudge",
];

function makeKeySample(tonic, mode, seconds = 12) {
  const length = Math.floor(sampleRate * seconds);
  const samples = new Float32Array(length);
  const progression =
    mode === "major"
      ? [
          { root: tonic, intervals: [0, 4, 7] },
          { root: (tonic + 5) % 12, intervals: [0, 4, 7] },
          { root: (tonic + 7) % 12, intervals: [0, 4, 7] },
          { root: tonic, intervals: [0, 4, 7] },
        ]
      : [
          { root: tonic, intervals: [0, 3, 7] },
          { root: (tonic + 5) % 12, intervals: [0, 3, 7] },
          { root: (tonic + 7) % 12, intervals: [0, 4, 7] },
          { root: tonic, intervals: [0, 3, 7] },
        ];

  const chordLength = Math.floor(length / progression.length);
  const scale = mode === "major"
    ? [0, 2, 4, 5, 7, 9, 11]
    : [0, 2, 3, 5, 7, 8, 10];

  for (let chordIndex = 0; chordIndex < progression.length; chordIndex++) {
    const part = progression[chordIndex];
    const from = chordIndex * chordLength;
    const to = chordIndex === progression.length - 1
      ? length
      : from + chordLength;
    const notes = [
      36 + part.root,
      48 + part.root,
      ...part.intervals.map((interval) => 60 + part.root + interval),
      ...part.intervals.map((interval) => 72 + part.root + interval),
    ];

    for (let i = from; i < to; i++) {
      const localTime = (i - from) / sampleRate;
      const fade = Math.min(
        1,
        localTime * 12,
        Math.max(0, ((to - i) / sampleRate) * 8),
      );
      let value = 0;

      for (let noteIndex = 0; noteIndex < notes.length; noteIndex++) {
        const frequency = 440 * 2 ** ((notes[noteIndex] - 69) / 12);
        const amplitude = noteIndex < 2 ? 0.18 : 0.11;
        for (let harmonic = 1; harmonic <= 3; harmonic++) {
          value +=
            amplitude / harmonic ** 1.15 *
            Math.sin(
              2 * Math.PI * frequency * harmonic * localTime +
              noteIndex * 0.53 + chordIndex * 0.21,
            );
        }
      }

      const melodyStep = Math.floor(localTime * 2.2 + chordIndex) % scale.length;
      const melodyMidi = 72 + tonic + scale[melodyStep];
      const melodyFrequency = 440 * 2 ** ((melodyMidi - 69) / 12);
      value += 0.08 * Math.sin(2 * Math.PI * melodyFrequency * localTime);

      samples[i] = value * fade * 0.25;
    }
  }

  return samples;
}

function rankEnsemble(samples) {
  const scores = new Map();
  let completed = 0;

  for (const profile of profiles) {
    const candidates = detectKeyCandidates(samples, sampleRate, {
      profile,
      modes: "majorMinor",
      useHpss: true,
      loudnessWeighted: false,
      chromaHighPassHz: 70,
      nFft: 2048,
      hopLength: 512,
      tuningCents: "auto",
    });

    assert.ok(candidates.length >= 20, profile + " returned too few key candidates");
    candidates.forEach((candidate, index) => {
      const id = candidate.key.root + ":" + candidate.key.mode;
      const current = scores.get(id) || {
        name: candidate.key.name,
        root: candidate.key.root,
        mode: candidate.key.mode,
        score: 0,
        firstVotes: 0,
      };
      current.score += 1 / Math.log2(index + 2);
      if (index === 0) current.firstVotes++;
      scores.set(id, current);
    });
    completed++;
  }

  return [...scores.values()]
    .map((candidate) => ({
      ...candidate,
      score: candidate.score / completed,
    }))
    .sort((a, b) => b.score - a.score || b.firstVotes - a.firstVotes);
}

function makeClickTrack(bpm, seconds = 18) {
  const length = Math.floor(sampleRate * seconds);
  const samples = new Float32Array(length);
  const beatSeconds = 60 / bpm;

  for (let beat = 0; beatSeconds * beat < seconds; beat++) {
    const start = Math.round(beat * beatSeconds * sampleRate);
    const transientLength = Math.min(Math.floor(sampleRate * 0.075), length - start);

    for (let i = 0; i < transientLength; i++) {
      const t = i / sampleRate;
      const envelope = Math.exp(-t * 85);
      const fundamental = Math.sin(2 * Math.PI * 92 * t);
      const overtone = 0.24 * Math.sin(2 * Math.PI * 184 * t);
      samples[start + i] += 0.75 * envelope * (fundamental + overtone);
    }
  }

  return samples;
}

const keyCases = [];
for (const mode of ["major", "minor"]) {
  for (let tonic = 0; tonic < 12; tonic++) {
    const samples = makeKeySample(tonic, mode);
    const ranked = rankEnsemble(samples);
    const expected = noteNames[tonic] + " " + mode;

    assert.ok(
      ranked.slice(0, 3).some((candidate) => candidate.name === expected),
      "Expected " + expected + " in top 3, got " +
        ranked.slice(0, 5).map((candidate) => candidate.name).join(", "),
    );

    keyCases.push({
      expected,
      top: ranked.slice(0, 3).map((candidate) => candidate.name),
    });
  }
}

const bpmCases = [];
for (const expected of [95, 98, 147, 160]) {
  const samples = makeClickTrack(expected);
  const result = analyzeBpm(samples, sampleRate, {
    bpmMin: 50,
    bpmMax: 220,
    nFft: 2048,
    hopLength: 512,
    maxCandidates: 7,
  });

  const tempoHypotheses = [
    result.bpm,
    ...result.candidates.map((candidate) => candidate.bpm),
  ].filter((value) => Number.isFinite(value) && value > 0);
  const samePulseFamily = tempoHypotheses.some((detected) =>
    [0.5, 1, 2].some(
      (scale) => Math.abs(detected * scale - expected) / expected < 0.035,
    ),
  );

  assert.ok(
    samePulseFamily,
    "Expected a tempo candidate in the " + expected +
      " BPM half/double family, got " + tempoHypotheses.join(", "),
  );

  bpmCases.push({
    expected,
    detected: Number(result.bpm.toFixed(2)),
    confidence: Number(result.confidence.toFixed(3)),
    alternatives: result.candidates.slice(0, 4).map((candidate) =>
      Number(candidate.bpm.toFixed(2)),
    ),
  });
}

console.log({
  engine: "libsonare WASM 2.1.0",
  keyCases: keyCases.length,
  keyTests: "PASS",
  bpmCases,
  bpmTests: "PASS",
});
