import { num } from "./model";
import { detectBpm } from "./bpm";
import { detectKey } from "./key";
import { measureLoudness, measureTruePeak } from "./loudness";

type AnalysisRequest = {
  l: Float32Array;
  r: Float32Array;
  sr: number;
  channelCount: 1 | 2;
  speed?: number;
  semitones?: number;
};

type TempoEstimate = {
  bpm: number;
  confidence: number;
};

const NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "A♭", "A", "B♭", "B",
];
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

function progress(message: string) {
  self.postMessage({ type: "progress", message });
}

function yieldToWorker() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function sameTempoFamily(a: number, b: number) {
  return [0.5, 1, 2].some(
    (scale) => Math.abs(a * scale - b) / Math.max(1, b) <= 0.04,
  );
}

function detectTempo(left: Float32Array, right: Float32Array, sampleRate: number) {
  const duration = Math.min(left.length, right.length) / sampleRate;
  if (duration < 5) {
    return { bpm: 0, confidence: 0, agreement: 0, sections: 0 };
  }

  // Three short, distributed excerpts are enough to cross-check tempo without
  // running an FFT over every frame of a multi-minute track.
  const windowSeconds = Math.min(18, duration);
  const lastStart = Math.max(0, duration - windowSeconds);
  const starts =
    duration <= 20
      ? [0]
      : duration <= 38
        ? [0, lastStart]
        : [0, lastStart / 2, lastStart];

  const estimates: TempoEstimate[] = [];
  let previousStart = -1;

  for (const rawStart of starts) {
    const start = Math.round(rawStart * sampleRate);
    if (previousStart >= 0 && start - previousStart < sampleRate * 5) continue;
    previousStart = start;

    const end = Math.min(
      left.length,
      start + Math.round(windowSeconds * sampleRate),
    );
    const a = left.subarray(start, end);
    const b = right.subarray(start, Math.min(right.length, end));
    if (a.length < sampleRate * 5 || b.length !== a.length) continue;

    const estimate = detectBpm(a, b, sampleRate);
    if (estimate.bpm > 0 && Number.isFinite(estimate.bpm)) {
      estimates.push({
        bpm: estimate.bpm,
        confidence: Math.max(0, Math.min(1, estimate.confidence)),
      });
    }
  }

  if (!estimates.length) {
    return { bpm: 0, confidence: 0, agreement: 0, sections: 0 };
  }

  const families = estimates.map((anchor) => {
    const members = estimates.filter((candidate) =>
      sameTempoFamily(candidate.bpm, anchor.bpm),
    );
    return {
      members,
      confidence: members.reduce((sum, item) => sum + item.confidence, 0),
    };
  });

  families.sort(
    (a, b) =>
      b.members.length - a.members.length ||
      b.confidence - a.confidence,
  );

  const winning = families[0];
  const reference = winning.members.reduce((best, candidate) =>
    candidate.confidence > best.confidence ||
    (candidate.confidence === best.confidence && candidate.bpm > best.bpm)
      ? candidate
      : best,
  );

  // Align half/double-time readings to the strongest section before averaging.
  let weightedBpm = 0;
  let totalWeight = 0;
  for (const candidate of winning.members) {
    const aligned = [candidate.bpm, candidate.bpm * 2, candidate.bpm / 2]
      .reduce((best, value) =>
        Math.abs(value - reference.bpm) < Math.abs(best - reference.bpm)
          ? value
          : best,
      candidate.bpm);
    const weight = Math.max(0.05, candidate.confidence);
    weightedBpm += aligned * weight;
    totalWeight += weight;
  }

  return {
    bpm: totalWeight > 0 ? weightedBpm / totalWeight : reference.bpm,
    confidence:
      winning.members.reduce((sum, item) => sum + item.confidence, 0) /
      winning.members.length,
    agreement: Math.round((winning.members.length / estimates.length) * 100),
    sections: estimates.length,
  };
}

function transposeKey(key: string, semitones: number) {
  if (!key) return "";
  const [note, mode] = key.split(" ");
  const root = NOTE_NAMES.indexOf(note);
  if (root < 0 || (mode !== "major" && mode !== "minor")) return key;
  const shift = Math.round(semitones);
  const shifted = ((root + shift) % 12 + 12) % 12;
  return NOTE_NAMES[shifted] + " " + mode;
}

function camelotFor(key: string) {
  const [note, mode] = key.split(" ");
  const root = NOTE_NAMES.indexOf(note);
  if (root < 0 || (mode !== "major" && mode !== "minor")) return "";
  const number = mode === "major"
    ? CAMELOT_MAJOR[root]
    : CAMELOT_MINOR[root];
  return number + (mode === "major" ? "B" : "A");
}

function measureBasicSignal(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  channelCount: 1 | 2,
) {
  let peak = 0;
  let energy = 0;
  let cross = 0;
  let leftEnergy = 0;
  let rightEnergy = 0;
  const correlationHop = Math.max(1, Math.round(sampleRate / 100));

  for (let i = 0; i < left.length; i++) {
    const l = left[i];
    const r = channelCount === 2 ? right[i] : 0;
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    energy += l * l + r * r;

    if (channelCount === 2 && i % correlationHop === 0) {
      cross += l * r;
      leftEnergy += l * l;
      rightEnergy += r * r;
    }
  }

  const rms = Math.sqrt(energy / Math.max(1, left.length * channelCount));
  const correlation =
    channelCount === 1
      ? 0
      : cross / Math.sqrt(Math.max(1e-16, leftEnergy * rightEnergy));

  return {
    "Sample peak":
      peak > 0 ? num(20 * Math.log10(peak), 1) + " dBFS" : "—",
    RMS: rms > 0 ? num(20 * Math.log10(rms), 1) + " dBFS" : "—",
    "Stereo correlation":
      channelCount === 1 ? "Mono source" : num(correlation, 2).toFixed(2),
  };
}

function fmt(value: number, unit = " LUFS") {
  return Number.isFinite(value) ? num(value, 1) + unit : "—";
}

self.onmessage = async ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    const {
      l,
      r,
      sr,
      channelCount,
      speed = 1,
      semitones = 0,
    } = data;

    if (!(sr >= 8000) || !Number.isFinite(sr)) {
      throw new Error("Unsupported audio sample rate.");
    }
    if (!l.length || l.length !== r.length) {
      throw new Error("The audio buffer is empty or has mismatched channels.");
    }

    progress("Detecting BPM…");
    await yieldToWorker();
    const tempo = detectTempo(l, r, sr);

    progress("Detecting musical key…");
    await yieldToWorker();
    const sourceKey = detectKey(l, r, sr);
    const key = transposeKey(sourceKey.key, semitones);

    const adjustedBpm = tempo.bpm > 0 ? tempo.bpm * speed : 0;
    const shownBpm = adjustedBpm > 0 ? Math.round(adjustedBpm) : 0;
    const half = shownBpm ? Math.round(shownBpm / 2) : 0;
    const doubled = shownBpm ? Math.round(shownBpm * 2) : 0;

    // Tempo and key are posted before expensive loudness and true-peak passes.
    self.postMessage({
      type: "result",
      result: {
        "Analyzer engine": "Instant local DSP · distributed BPM + full-track key",
        "Estimated BPM": shownBpm ? shownBpm + " BPM" : "—",
        "Pulse confidence": tempo.bpm > 0
          ? fmt(tempo.confidence * 100, "%")
          : "—",
        "Half / double": shownBpm ? half + " / " + doubled : "—",
        "BPM candidates": shownBpm
          ? [half, shownBpm, doubled].join(" · ")
          : "—",
        "Tempo method agreement": tempo.sections
          ? tempo.agreement + "% (" + tempo.sections + " sections)"
          : "—",
        "Beat regularity": "Not calculated in instant mode",
        "Tempo stability": tempo.sections
          ? tempo.agreement + "%"
          : "—",
        "Estimated key": key || "—",
        "Camelot key": camelotFor(key) || "—",
        "Key confidence": key
          ? fmt(sourceKey.confidence * 100, "%")
          : "—",
        "Key candidates": key ? "Single-pass estimate" : "—",
        "Key changes": sourceKey.changes || "No stable changes detected",
        "Analysis source": "Original PCM · Speed & Pitch compensated",
        "Applied speed": num(speed, 2) + "×",
        "Applied pitch": (semitones >= 0 ? "+" : "") +
          num(semitones, 1) + " st",
        "Sample peak": "Calculating…",
        RMS: "Calculating…",
        Integrated: "Calculating…",
        "Momentary max": "Calculating…",
        "Short-term max": "Calculating…",
        "Loudness range": "Calculating…",
        "True peak": "Calculating…",
        "Stereo correlation": channelCount === 1 ? "Mono source" : "Calculating…",
      },
    });

    progress("Measuring signal levels…");
    await yieldToWorker();
    const signalMetrics = measureBasicSignal(l, r, sr, channelCount);
    self.postMessage({
      type: "update",
      done: false,
      result: signalMetrics,
    });

    progress("Calculating BS.1770 loudness…");
    await yieldToWorker();
    const loudness = measureLoudness(
      l.slice(),
      r.slice(),
      sr,
      false,
      channelCount,
    );
    self.postMessage({
      type: "update",
      done: false,
      result: {
        Integrated: fmt(loudness.integrated),
        "Momentary max": fmt(loudness.momentaryMax),
        "Short-term max": fmt(loudness.shortTermMax),
        "Loudness range": fmt(loudness.lra, " LU"),
      },
    });

    progress("Finalizing true peak…");
    await yieldToWorker();
    const truePeak = measureTruePeak(l, r, channelCount);
    self.postMessage({
      type: "update",
      done: true,
      result: { "True peak": fmt(truePeak, " dBTP") },
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

// Signal only after the worker entry and its BPM/key DSP dependencies have loaded.
self.postMessage({ type: "ready" });
