import { detectBpm } from "./bpm";
import { detectKey } from "./key";

type AnalysisRequest = {
  mono: Float32Array;
  sampleRate: number;
  speed?: number;
  semitones?: number;
};

type TempoEstimate = { bpm: number; confidence: number };

const NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "A♭", "A", "B♭", "B",
];

function sameTempoFamily(a: number, b: number) {
  return [0.5, 1, 2].some(
    (scale) => Math.abs(a * scale - b) / Math.max(1, b) <= 0.04,
  );
}

function detectTempo(mono: Float32Array, sampleRate: number) {
  const duration = mono.length / sampleRate;
  if (duration < 5) return { bpm: 0, confidence: 0, candidates: [] as number[] };

  const windowSeconds = Math.min(18, duration);
  const lastStart = Math.max(0, duration - windowSeconds);
  const starts = duration <= 20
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
    const end = Math.min(mono.length, start + Math.round(windowSeconds * sampleRate));
    const segment = mono.subarray(start, end);
    if (segment.length < sampleRate * 5) continue;
    const estimate = detectBpm(segment, segment, sampleRate);
    if (estimate.bpm > 0 && Number.isFinite(estimate.bpm)) {
      estimates.push({
        bpm: estimate.bpm,
        confidence: Math.max(0, Math.min(1, estimate.confidence)),
      });
    }
  }

  if (!estimates.length) {
    return { bpm: 0, confidence: 0, candidates: [] as number[] };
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
  families.sort((a, b) =>
    b.members.length - a.members.length || b.confidence - a.confidence
  );

  const winning = families[0];
  const reference = winning.members.reduce((best, candidate) =>
    candidate.confidence > best.confidence ? candidate : best
  );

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

  const bpm = totalWeight > 0 ? weightedBpm / totalWeight : reference.bpm;
  return {
    bpm,
    confidence: winning.members.reduce((sum, item) => sum + item.confidence, 0) /
      winning.members.length,
    candidates: [bpm / 2, bpm, bpm * 2],
  };
}

function transposeKey(key: string, semitones: number) {
  if (!key) return "";
  const [note, mode] = key.split(" ");
  const root = NOTE_NAMES.indexOf(note);
  if (root < 0 || (mode !== "major" && mode !== "minor")) return key;
  const shifted = ((root + Math.round(semitones)) % 12 + 12) % 12;
  return NOTE_NAMES[shifted] + " " + mode;
}

function camelotFor(key: string) {
  const [note, mode] = key.split(" ");
  const root = NOTE_NAMES.indexOf(note);
  if (root < 0 || (mode !== "major" && mode !== "minor")) return "";
  const major = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
  const minor = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
  return (mode === "major" ? major[root] + "B" : minor[root] + "A");
}

function fmt(value: number, suffix = "") {
  return Number.isFinite(value) ? (Math.round(value * 10) / 10) + suffix : "—";
}

self.onmessage = async ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    const { mono, sampleRate, speed = 1, semitones = 0 } = data;
    if (!(sampleRate >= 8000) || !Number.isFinite(sampleRate)) {
      throw new Error("Unsupported analysis sample rate.");
    }
    if (!mono.length || mono.length < sampleRate * 5) {
      throw new Error("Audio is too short. At least 5 seconds are required.");
    }

    // Let the browser paint the button state before the DSP work begins.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const tempo = detectTempo(mono, sampleRate);
    const keyResult = detectKey(mono, mono, sampleRate);
    const key = transposeKey(keyResult.key, semitones);
    const adjustedBpm = tempo.bpm > 0 ? tempo.bpm * speed : 0;
    const bpm = adjustedBpm > 0 ? Math.round(adjustedBpm) : 0;
    const half = bpm ? Math.round(bpm / 2) : 0;
    const doubled = bpm ? bpm * 2 : 0;

    self.postMessage({
      type: "result",
      result: {
        "Estimated BPM": bpm ? bpm + " BPM" : "—",
        "Half / double": bpm ? half + " / " + doubled : "—",
        "BPM candidates": tempo.bpm > 0
          ? tempo.candidates
              .map((candidate) => Math.round(candidate * speed))
              .join(" · ")
          : "—",
        "Estimated key": key || "—",
        "Camelot key": camelotFor(key) || "—",
        "Key confidence": key ? fmt(keyResult.confidence * 100, "%") : "—",
        "Key changes": keyResult.changes || "No stable changes detected",
      },
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
