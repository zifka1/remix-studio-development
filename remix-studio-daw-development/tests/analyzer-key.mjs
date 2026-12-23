import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";

const bundlePath = path.join(
  os.tmpdir(),
  "remix-analysis-worker-" + process.pid + ".mjs",
);
const sampleRate = 48000;
const seconds = 10;
const length = sampleRate * seconds;
const left = new Float32Array(length);
const right = new Float32Array(length);
const tonic = 4; // E
const roots = [tonic, (tonic + 5) % 12, (tonic + 7) % 12, tonic];
const qualities = [
  [0, 3, 7],
  [0, 3, 7],
  [0, 4, 7],
  [0, 3, 7],
];

for (let chord = 0; chord < roots.length; chord++) {
  const start = Math.floor((chord * length) / roots.length);
  const end = Math.floor(((chord + 1) * length) / roots.length);
  const notes = [
    36 + roots[chord],
    48 + roots[chord],
    ...qualities[chord].map((interval) => 60 + roots[chord] + interval),
  ];

  for (let i = start; i < end; i++) {
    const t = (i - start) / sampleRate;
    const fade = Math.min(
      1,
      t * 18,
      Math.max(0, ((end - i) / sampleRate) * 12),
    );
    let value = 0;

    for (let note = 0; note < notes.length; note++) {
      const frequency = 440 * 2 ** ((notes[note] - 69) / 12);
      for (let harmonic = 1; harmonic <= 4; harmonic++) {
        value +=
          (0.16 / harmonic ** 1.25) *
          Math.sin(
            2 * Math.PI * frequency * harmonic * t + note * 0.73 + chord * 0.31,
          );
      }
    }

    const sample = value * fade * 0.4;
    left[i] = sample;
    right[i] = sample;
  }
}

const messages = [];
globalThis.self = {
  postMessage(message) {
    messages.push(message);
  },
};

try {
  await build({
    entryPoints: ["src/audio/analysis.worker.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: bundlePath,
  });

  await import(pathToFileURL(bundlePath).href);
  await globalThis.self.onmessage({
    data: {
      left,
      right,
      sampleRate,
      speed: 1,
      // Legacy clients may still send this field. Source-key detection must
      // ignore it because the worker analyzes the unprocessed imported buffer.
      semitones: -1,
    },
  });

  const result = messages.find((message) => message.type === "result")?.result;
  assert.ok(result, "Analysis worker did not return a result");
  assert.equal(
    result["Estimated key"],
    "E minor",
    "The worker must not turn original E minor into E-flat minor from a legacy pitch-shift value",
  );
  assert.equal(result["Camelot key"], "9A");
  console.log("Analysis worker source-key regression: PASS");
} finally {
  delete globalThis.self;
  await fs.rm(bundlePath, { force: true });
}
