import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { pathToFileURL } from "node:url";

const compiled = path.join(os.tmpdir(), "remix-key-" + process.pid + ".mjs");
const majorNoteNames = [
  "C", "D♭", "D", "E♭", "E", "F",
  "G♭", "G", "A♭", "A", "B♭", "B",
];
const minorNoteNames = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "G♯", "A", "B♭", "B",
];

function expectedKey(tonic, mode) {
  const names = mode === "major" ? majorNoteNames : minorNoteNames;
  return names[tonic] + " " + mode;
}

const camelotMajor = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const camelotMinor = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

function makeDominantHeavyMajorProgression(
  sampleRate,
  tonic = 9,
  includeBlueNote = true,
) {
  const progression = [
    { root: tonic, intervals: [0, 4, 7], seconds: 8 },
    { root: (tonic + 5) % 12, intervals: [0, 4, 7], seconds: 4 },
    { root: (tonic + 7) % 12, intervals: [0, 4, 7], seconds: 3 },
    { root: (tonic + 2) % 12, intervals: [0, 3, 7], seconds: 3 },
    { root: (tonic + 7) % 12, intervals: [0, 4, 7], seconds: 4 },
    { root: tonic, intervals: [0, 4, 7], seconds: 11 },
  ];
  const length = Math.floor(
    sampleRate * progression.reduce((sum, part) => sum + part.seconds, 0),
  );
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const melody = (
    includeBlueNote
      ? [0, 2, 3, 4, 5, 7, 9, 11]
      : [0, 2, 4, 5, 7, 9, 11]
  ).map((note) => (tonic + note) % 12);

  let offset = 0;
  for (let chordIndex = 0; chordIndex < progression.length; chordIndex++) {
    const part = progression[chordIndex];
    const partLength = Math.floor(sampleRate * part.seconds);
    const midiNotes = [
      36 + part.root,
      48 + part.root,
      ...part.intervals.map((interval) => 60 + part.root + interval),
      ...part.intervals.map((interval) => 72 + part.root + interval),
    ];

    for (let i = 0; i < partLength; i++) {
      const t = i / sampleRate;
      const fade = Math.min(
        1,
        t * 18,
        Math.max(0, ((partLength - i) / sampleRate) * 12),
      );
      let value = 0;

      for (let noteIndex = 0; noteIndex < midiNotes.length; noteIndex++) {
        const frequency =
          440 * 2 ** ((midiNotes[noteIndex] - 69) / 12);
        const amplitude = noteIndex < 2 ? 0.24 : 0.12;
        for (let harmonic = 1; harmonic <= 4; harmonic++) {
          value +=
            (amplitude / harmonic ** 1.25) *
            Math.sin(
              2 * Math.PI * frequency * harmonic * t +
                noteIndex * 0.73 + chordIndex * 0.31,
            );
        }
      }

      const melodyNote =
        72 + melody[Math.floor(t * 2.5 + chordIndex) % melody.length];
      const melodyFrequency = 440 * 2 ** ((melodyNote - 69) / 12);
      value += 0.08 * Math.sin(2 * Math.PI * melodyFrequency * t);

      const sample = value * fade * 0.3;
      left[offset + i] = sample;
      right[offset + i] = sample;
    }

    offset += partLength;
  }

  return { left, right };
}

function makeDominantHeavyMinorProgression(sampleRate, tonic = 3) {
  const progression = [
    { root: tonic, intervals: [0, 3, 7], seconds: 4 },
    { root: (tonic + 8) % 12, intervals: [0, 4, 7], seconds: 3 },
    { root: (tonic + 3) % 12, intervals: [0, 4, 7], seconds: 3 },
    { root: (tonic + 5) % 12, intervals: [0, 3, 7], seconds: 3 },
    { root: (tonic + 7) % 12, intervals: [0, 4, 7], seconds: 8 },
    { root: tonic, intervals: [0, 3, 7], seconds: 9 },
  ];
  const length = Math.floor(
    sampleRate * progression.reduce((sum, part) => sum + part.seconds, 0),
  );
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const melody = [0, 2, 3, 5, 7, 11, 10].map((note) => (tonic + note) % 12);

  let offset = 0;
  for (let chordIndex = 0; chordIndex < progression.length; chordIndex++) {
    const part = progression[chordIndex];
    const partLength = Math.floor(sampleRate * part.seconds);
    const midiNotes = [
      36 + part.root,
      48 + part.root,
      ...part.intervals.map((interval) => 60 + part.root + interval),
      ...part.intervals.map((interval) => 72 + part.root + interval),
    ];

    for (let i = 0; i < partLength; i++) {
      const t = i / sampleRate;
      const fade = Math.min(
        1,
        t * 18,
        Math.max(0, ((partLength - i) / sampleRate) * 12),
      );
      let value = 0;

      for (let noteIndex = 0; noteIndex < midiNotes.length; noteIndex++) {
        const frequency =
          440 * 2 ** ((midiNotes[noteIndex] - 69) / 12);
        const amplitude = noteIndex < 2 ? 0.24 : 0.12;
        for (let harmonic = 1; harmonic <= 4; harmonic++) {
          value +=
            (amplitude / harmonic ** 1.25) *
            Math.sin(
              2 * Math.PI * frequency * harmonic * t +
                noteIndex * 0.73 + chordIndex * 0.31,
            );
        }
      }

      const melodyNote =
        72 + melody[Math.floor(t * 2.5 + chordIndex) % melody.length];
      const melodyFrequency = 440 * 2 ** ((melodyNote - 69) / 12);
      value += 0.08 * Math.sin(2 * Math.PI * melodyFrequency * t);

      const sample = value * fade * 0.3;
      left[offset + i] = sample;
      right[offset + i] = sample;
    }

    offset += partLength;
  }

  return { left, right };
}

function makeDiverseProgression(
  tonic,
  mode,
  sampleRate,
  seconds = 18,
  bassPedalOffset = 0,
) {
  const majorScale = [0, 2, 4, 5, 7, 9, 11];
  const minorScale = [0, 2, 3, 5, 7, 8, 10];
  const scale = mode === "major" ? majorScale : minorScale;
  const degrees = mode === "major"
    ? [0, 5, 3, 4, 0, 4, 0]
    : [0, 5, 6, 3, 4, 0, 0];
  const chordSeconds = seconds / degrees.length;
  const length = Math.floor(sampleRate * seconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const melodyDegrees = [0, 2, 4, 3, 1, 5, 4, 6, 2, 0];

  for (let chord = 0; chord < degrees.length; chord++) {
    const degree = degrees[chord];
    const root = (tonic + scale[degree]) % 12;
    const third = (tonic + scale[(degree + 2) % 7] - root + 12) % 12;
    const chordIntervals = [0, third, 7];
    const from = Math.floor(chord * length / degrees.length);
    const to = Math.floor((chord + 1) * length / degrees.length);

    for (let i = from; i < to; i++) {
      const t = (i - from) / sampleRate;
      const fade = Math.min(1, t * 14, Math.max(0, ((to - i) / sampleRate) * 9));
      const beatPulse = 0.78 + 0.22 * Math.sin(2 * Math.PI * 2.0 * t) ** 2;
      const notes = [
        ...(bassPedalOffset
          ? [36 + ((tonic + bassPedalOffset) % 12)]
          : []),
        36 + root,
        48 + root,
        ...chordIntervals.map((interval) => 60 + root + interval),
        ...chordIntervals.map((interval) => 72 + root + interval),
      ];
      let value = 0;

      for (let n = 0; n < notes.length; n++) {
        const frequency = 440 * 2 ** ((notes[n] - 69) / 12);
        const amplitude = n < 2 ? 0.20 : 0.105;
        value += amplitude * Math.sin(2 * Math.PI * frequency * t + n * 0.61);
        value += amplitude * 0.22 * Math.sin(4 * Math.PI * frequency * t + n * 0.37);
      }

      const melodyDegree = melodyDegrees[(Math.floor(t * 3.1) + chord) % melodyDegrees.length];
      const melodyMidi = 72 + tonic + scale[melodyDegree];
      const melodyFrequency = 440 * 2 ** ((melodyMidi - 69) / 12);
      value += 0.11 * Math.sin(2 * Math.PI * melodyFrequency * t);

      const sample = value * fade * beatPulse * 0.34;
      left[i] = sample;
      right[i] = sample * (0.82 + 0.18 * Math.sin(2 * Math.PI * 0.13 * t));
    }
  }

  return { left, right };
}

function makeProgression(
  tonic,
  mode,
  sampleRate,
  seconds = 10,
  antiPhase = false,
  detuneSemitones = 0,
) {
  const length = Math.floor(sampleRate * seconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const roots = [tonic, (tonic + 5) % 12, (tonic + 7) % 12, tonic];
  const chords =
    mode === "major"
      ? [[0, 4, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]]
      : [[0, 3, 7], [0, 3, 7], [0, 4, 7], [0, 3, 7]];

  for (let chord = 0; chord < 4; chord++) {
    const from = Math.floor((chord * length) / 4);
    const to = Math.floor(((chord + 1) * length) / 4);
    const root = roots[chord];

    for (let i = from; i < to; i++) {
      const t = (i - from) / sampleRate;
      const fade = Math.min(
        1,
        t * 18,
        Math.max(0, ((to - i) / sampleRate) * 12),
      );
      const midiNotes = [
        36 + root,
        48 + root,
        ...chords[chord].map((offset) => 60 + root + offset),
      ];
      let value = 0;

      for (let noteIndex = 0; noteIndex < midiNotes.length; noteIndex++) {
        const frequency =
          440 * 2 ** ((midiNotes[noteIndex] + detuneSemitones - 69) / 12);
        const phase = noteIndex * 0.73 + chord * 0.31;

        for (let harmonic = 1; harmonic <= 4; harmonic++) {
          value +=
            (0.16 / harmonic ** 1.25) *
            Math.sin(
              2 * Math.PI * frequency * harmonic * 1.0003 * t + phase,
            );
        }
      }

      const sample = value * fade * 0.4;
      left[i] = sample;
      right[i] = antiPhase ? -sample : sample;
    }
  }

  return { left, right };
}

function addNoiseAndDrums(track, sampleRate, amount = 0.045) {
  const left = new Float32Array(track.left.length);
  const right = new Float32Array(track.right.length);
  let seed = 0x5eed1234;
  const beatSeconds = 60 / 98;

  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296 * 2 - 1;
  }

  for (let i = 0; i < left.length; i++) {
    const time = i / sampleRate;
    const beatPhase = time % beatSeconds;
    const kickEnvelope = Math.exp(-beatPhase * 34);
    const kick = 0.028 * kickEnvelope *
      Math.sin(2 * Math.PI * (48 + 18 * Math.exp(-beatPhase * 50)) * beatPhase);
    const hats = amount * 0.24 * noise();
    const roomNoise = amount * 0.16 * noise();
    const sample = track.left[i] + kick + hats + roomNoise;
    left[i] = Math.max(-0.98, Math.min(0.98, sample));
    right[i] = Math.max(
      -0.98,
      Math.min(0.98, track.right[i] + kick * 0.88 + amount * 0.3 * noise()),
    );
  }

  return { left, right };
}

/**
 * Musically grounded fixture: full diatonic triads, inversions/voicings,
 * independent bass roots, a moving scale-tone melody and multiple authentic
 * cadences. Unlike the legacy fixture, this does not make every chord major.
 */
function makeFunctionalProgression(tonic, mode, sampleRate, variant = 0) {
  const scale = mode === "major"
    ? [0, 2, 4, 5, 7, 9, 11]
    : [0, 2, 3, 5, 7, 8, 10];
  const patterns = mode === "major"
    ? [
        [0, 4, 5, 3, 1, 4, 0], // I-V-vi-IV-ii-V-I
        [0, 3, 1, 4, 0, 5, 4, 0], // I-IV-ii-V-I-vi-V-I
        [5, 3, 0, 4, 2, 5, 0], // vi-IV-I-V-iii-vi-I
        [1, 4, 0, 3, 6, 2, 5, 0], // ii-V-I-IV-vii°-iii-vi-I
      ]
    : [
        [0, 5, 6, 4, 0, 3, 4], // i-VI-VII-V-i-iv-V
        [0, 3, 6, 2, 4, 0], // i-iv-VII-III-V-i
        [5, 3, 0, 6, 4, 0], // VI-iv-i-VII-V-i
        [0, 4, 2, 5, 6, 4, 0], // i-V-iii-VI-VII-V-i
      ];
  const degrees = patterns[variant % patterns.length];
  const chordDurations = [2.15, 2.55, 2.35, 2.8, 2.25, 2.6, 2.4, 2.7];
  const totalSeconds = degrees.reduce(
    (sum, _, index) => sum + chordDurations[index % chordDurations.length],
    0,
  );
  const length = Math.floor(sampleRate * totalSeconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const melodyDegrees = [0, 2, 4, 1, 3, 5, 2, 6, 4, 3, 1, 0];
  let offset = 0;

  for (let chordIndex = 0; chordIndex < degrees.length; chordIndex++) {
    const degree = degrees[chordIndex];
    const rootOffset = scale[degree];
    const thirdOffset = scale[(degree + 2) % 7];
    const fifthOffset = scale[(degree + 4) % 7];
    let third = (thirdOffset - rootOffset + 12) % 12;
    const fifth = (fifthOffset - rootOffset + 12) % 12;

    // In minor, use the harmonic-minor dominant (V), not the natural-minor v.
    if (mode === "minor" && degree === 4) third = 4;

    const root = (tonic + rootOffset) % 12;
    const notes = [
      36 + root,
      48 + root,
      60 + root,
      60 + root + third,
      60 + root + fifth,
      72 + root,
      72 + root + third,
      72 + root + fifth,
    ];
    const chordLength = Math.floor(
      sampleRate * chordDurations[chordIndex % chordDurations.length],
    );
    const melodyMidiBase = 72 + tonic;
    const chordStart = offset;

    for (let i = 0; i < chordLength; i++) {
      const t = i / sampleRate;
      const fade = Math.min(
        1,
        t * 16,
        Math.max(0, ((chordLength - i) / sampleRate) * 10),
      );
      let value = 0;

      for (let noteIndex = 0; noteIndex < notes.length; noteIndex++) {
        const frequency = 440 * 2 ** ((notes[noteIndex] - 69) / 12);
        const amplitude = noteIndex < 2 ? 0.15 : noteIndex < 5 ? 0.095 : 0.045;
        value += amplitude * Math.sin(
          2 * Math.PI * frequency * t + noteIndex * 0.47 + chordIndex * 0.19,
        );
        value += amplitude * 0.18 * Math.sin(
          4 * Math.PI * frequency * t + noteIndex * 0.23,
        );
      }

      const melodyStep = Math.floor(t * 2.2 + chordIndex) % melodyDegrees.length;
      const melodyMidi = melodyMidiBase + scale[melodyDegrees[melodyStep]];
      const melodyFrequency = 440 * 2 ** ((melodyMidi - 69) / 12);
      value += 0.075 * Math.sin(2 * Math.PI * melodyFrequency * t);

      const pulse = 0.9 + 0.1 * Math.sin(2 * Math.PI * 2.0 * t) ** 2;
      const sample = value * fade * pulse * 0.38;
      const position = chordStart + i;
      left[position] = sample;
      right[position] = sample * (
        0.88 + 0.12 * Math.sin(2 * Math.PI * 0.17 * t + chordIndex * 0.2)
      );
    }

    offset += chordLength;
  }

  return { left, right };
}

try {
  const source = await fs.readFile("src/audio/key.ts", "utf8");
  const javascript = ts.transpile(source, {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  });
  await fs.writeFile(compiled, javascript, "utf8");

  const { detectKey } = await import(pathToFileURL(compiled).href);
  const results = [];

  for (const mode of ["major", "minor"]) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const sampleRate = tonic % 2 ? 48000 : 44100;
      const { left, right } = makeProgression(
        tonic,
        mode,
        sampleRate,
        10,
        tonic === 3,
      );
      const result = detectKey(left, right, sampleRate);
      const expected = expectedKey(tonic, mode);

      assert.equal(
        result.key,
        expected,
        "Expected " + expected + ", got " + result.key,
      );
      assert.ok(
        result.confidence >= 0.25,
        "Low confidence for " + expected + ": " + result.confidence,
      );
      const expectedCamelot =
        (mode === "major" ? camelotMajor : camelotMinor)[tonic] +
        (mode === "major" ? "B" : "A");
      assert.equal(
        result.camelot,
        expectedCamelot,
        "Expected Camelot " + expectedCamelot + " for " + expected +
          ", got " + result.camelot,
      );

      results.push({
        expected,
        detected: result.key,
        camelot: result.camelot,
        confidence: Number(result.confidence.toFixed(3)),
      });
    }
  }

  // A second independent arrangement family checks transposition invariance
  // across every tonic and both modes, with diatonic chord movement, bass,
  // melody, harmonics and stereo variation.
  const diverseResults = [];
  for (const mode of ["major", "minor"]) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const sampleRate = tonic % 2 ? 44100 : 48000;
      const diverse = makeDiverseProgression(tonic, mode, sampleRate);
      const result = detectKey(diverse.left, diverse.right, sampleRate);
      const expected = expectedKey(tonic, mode);
      assert.equal(
        result.key,
        expected,
        "Diverse arrangement expected " + expected + ", got " + result.key,
      );
      diverseResults.push(expected);
    }
  }

  // A persistent non-tonic bass pedal must not overpower the full harmonic
  // context. Exercise all 24 keys, rotating the pedal with the tonic.
  const pedalResults = [];
  for (const mode of ["major", "minor"]) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const sampleRate = tonic % 2 ? 48000 : 44100;
      const pedalOffset = mode === "minor" ? 8 : 9;
      const pedal = makeDiverseProgression(
        tonic,
        mode,
        sampleRate,
        18,
        pedalOffset,
      );
      const result = detectKey(pedal.left, pedal.right, sampleRate);
      const expected = expectedKey(tonic, mode);
      assert.equal(
        result.key,
        expected,
        "Bass-pedal arrangement expected " + expected + ", got " + result.key,
      );
      pedalResults.push(expected);
    }
  }

  // A D-sharp-minor progression with an extended A-sharp-major dominant
  // must remain D-sharp minor rather than mistaking V for the tonic.
  const dominantHeavyMinor = makeDominantHeavyMinorProgression(48000);
  const dominantHeavyResult = detectKey(
    dominantHeavyMinor.left,
    dominantHeavyMinor.right,
    48000,
  );
  assert.equal(
    dominantHeavyResult.key,
    "E♭ minor",
    "Expected E♭ minor despite an extended A♯ major dominant, got " +
      dominantHeavyResult.key,
  );
  assert.equal(dominantHeavyResult.camelot, "2A");

  // The same dominant-heavy progression transposed to C-sharp minor must
  // not be mistaken for its G-sharp-major dominant.
  const cSharpMinor = makeDominantHeavyMinorProgression(48000, 1);
  const cSharpMinorResult = detectKey(
    cSharpMinor.left,
    cSharpMinor.right,
    48000,
  );
  assert.equal(
    cSharpMinorResult.key,
    "C♯ minor",
    "Expected C♯ minor despite an extended G♯ major dominant, got " +
      cSharpMinorResult.key,
  );
  assert.equal(cSharpMinorResult.camelot, "12A");

  // A major-key V-I cadence must outrank its relative F-sharp minor,
  // even when the lead briefly uses the blues/minor third (C natural).
  const aMajorBlueNote = makeDominantHeavyMajorProgression(48000, 9, true);
  const aMajorBlueNoteResult = detectKey(
    aMajorBlueNote.left,
    aMajorBlueNote.right,
    48000,
  );
  assert.equal(
    aMajorBlueNoteResult.key,
    "A major",
    "Expected A major with a blues-note melody, got " +
      aMajorBlueNoteResult.key,
  );
  assert.equal(aMajorBlueNoteResult.camelot, "11B");

  // The tuning estimator must compensate for a track shifted by +28 cents.
  const detuned = makeProgression(3, "minor", 48000, 10, false, 0.28);
  const detunedResult = detectKey(detuned.left, detuned.right, 48000);
  assert.equal(
    detunedResult.key,
    "E♭ minor",
    "Expected E♭ minor after tuning correction, got " + detunedResult.key,
  );

  // A track with a long E-flat-minor body and two shorter key changes.
  const mainLoop = makeProgression(3, "minor", 44100, 12);
  const mainBodyLeft = new Float32Array(mainLoop.left.length * 4);
  const mainBodyRight = new Float32Array(mainLoop.right.length * 4);
  for (let repeat = 0; repeat < 4; repeat++) {
    const offset = repeat * mainLoop.left.length;
    mainBodyLeft.set(mainLoop.left, offset);
    mainBodyRight.set(mainLoop.right, offset);
  }
  const mainBody = { left: mainBodyLeft, right: mainBodyRight };
  const firstOutro = makeProgression(6, "major", 44100, 8);
  const finalOutro = makeProgression(0, "minor", 44100, 8);
  const mixedLeft = new Float32Array(
    mainBody.left.length + firstOutro.left.length + finalOutro.left.length,
  );
  const mixedRight = new Float32Array(mixedLeft.length);
  let offset = 0;
  for (const part of [mainBody, firstOutro, finalOutro]) {
    mixedLeft.set(part.left, offset);
    mixedRight.set(part.right, offset);
    offset += part.left.length;
  }
  const mixedResult = detectKey(mixedLeft, mixedRight, 44100);
  assert.equal(
    mixedResult.key,
    "E♭ minor",
    "Expected dominant E♭ minor with short outro changes, got " + mixedResult.key,
  );

  // Flat-key spelling and noisy-mix robustness. The pitch classes are
  // enharmonic, so key naming follows conventional key-signature spellings.
  const dbMajorNoisy = addNoiseAndDrums(
    makeProgression(1, "major", 48000, 14, false, 0.32),
    48000,
  );
  const dbMajorResult = detectKey(
    dbMajorNoisy.left,
    dbMajorNoisy.right,
    48000,
  );
  assert.equal(
    dbMajorResult.key,
    "D♭ major",
    "Expected D♭ major in a noisy mix, got " + dbMajorResult.key,
  );
  assert.equal(dbMajorResult.camelot, "3B");

  const bbMinorNoisy = addNoiseAndDrums(
    makeProgression(10, "minor", 44100, 14, false, -0.24),
    44100,
    0.055,
  );
  const bbMinorResult = detectKey(
    bbMinorNoisy.left,
    bbMinorNoisy.right,
    44100,
  );
  assert.equal(
    bbMinorResult.key,
    "B♭ minor",
    "Expected B♭ minor in a noisy mix, got " + bbMinorResult.key,
  );
  assert.equal(bbMinorResult.camelot, "3A");

  const gbMajor = makeProgression(6, "major", 44100, 12);
  assert.equal(
    detectKey(gbMajor.left, gbMajor.right, 44100).key,
    "G♭ major",
    "Expected G♭ major spelling",
  );


  // Independent, functional-harmony corpus: each of the 24 keys is tested
  // with authentic diatonic chord qualities, a raised minor dominant, bass,
  // changing melody, varied chord lengths and stereo movement.
  const functional24KeyResults = [];
  for (const mode of ["major", "minor"]) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const sampleRate = tonic % 2 ? 44100 : 48000;
      const variant = (tonic + (mode === "minor" ? 1 : 0)) % 4;
      const track = makeFunctionalProgression(
        tonic,
        mode,
        sampleRate,
        variant,
      );
      const mixed = addNoiseAndDrums(track, sampleRate, 0.018);
      const result = detectKey(mixed.left, mixed.right, sampleRate, {
        includeDiagnostics: true,
      });
      const expected = expectedKey(tonic, mode);
      assert.equal(
        result.key,
        expected,
        "Functional progression " + (variant + 1) + " expected " +
          expected + ", got " + result.key + "; candidates=" +
          JSON.stringify(result.diagnostics),
      );
      assert.equal(
        result.camelot,
        (mode === "major" ? camelotMajor : camelotMinor)[tonic] +
          (mode === "major" ? "B" : "A"),
        "Wrong Camelot value for functional " + expected,
      );
      functional24KeyResults.push(expected);
    }
  }

  // Directly guard the easily-confused E-major/A-major pair with different
  // functional progressions in both directions. The distinguishing D/D♯
  // evidence and the B→E versus E→A tonic resolutions must both be retained.
  for (const [tonic, variant, expected] of [
    [4, 1, "E major"],
    [9, 2, "A major"],
    [4, 3, "E major"],
    [9, 3, "A major"],
  ]) {
    const track = makeFunctionalProgression(tonic, "major", 48000, variant);
    const result = detectKey(track.left, track.right, 48000, {
      includeDiagnostics: true,
    });
    assert.equal(
      result.key,
      expected,
      "E/A major separation expected " + expected + ", got " + result.key +
        "; candidates=" + JSON.stringify(result.diagnostics),
    );
  }

  const sampleRate = 44100;
  const silence = new Float32Array(sampleRate * 4);
  assert.equal(detectKey(silence, silence, sampleRate).key, "");

  const short = new Float32Array(sampleRate * 2);
  assert.equal(detectKey(short, short, sampleRate).key, "");

  const tone = new Float32Array(sampleRate * 5);
  for (let i = 0; i < tone.length; i++) {
    tone[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
  }
  assert.equal(detectKey(tone, tone, sampleRate).key, "");

  const noise = new Float32Array(sampleRate * 5);
  let seed = 7;
  for (let i = 0; i < noise.length; i++) {
    seed = Math.imul(seed, 16807) >>> 0;
    noise[i] = (seed / 4294967296 - 0.5) * 0.4;
  }
  assert.equal(detectKey(noise, noise, sampleRate).key, "");

  console.log({
    keyCases: results,
    majorMinorCases: results.length,
    diverseArrangementCases: diverseResults.length,
    bassPedalCases: pedalResults.length,
    detunedEFlatMinor: "PASS",
    silence: "PASS",
    shortAudio: "PASS",
    singleTone: "PASS",
    whiteNoise: "PASS",
    dominantKeyWithChanges: "PASS",
    flatKeySpelling: "PASS",
    noisyDbMajor: "PASS",
    noisyBbMinor: "PASS",
  });
} finally {
  await fs.rm(compiled, { force: true });
}
