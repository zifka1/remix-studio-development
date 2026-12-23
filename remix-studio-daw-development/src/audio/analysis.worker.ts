import { detectBpm } from "./bpm";
import { detectKey } from "./key";

type AnalysisRequest = {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  speed?: number;
  semitones?: number;
};

const MAJOR_NOTE_NAMES = [
  "C", "D♭", "D", "E♭", "E", "F",
  "G♭", "G", "A♭", "A", "B♭", "B",
];
const MINOR_NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "G♯", "A", "B♭", "B",
];
const NOTE_TO_PITCH_CLASS: Record<string, number> = {
  C: 0, "B♯": 0, "D♭": 1, "C♯": 1,
  D: 2, "E♭": 3, "D♯": 3,
  E: 4, "F♭": 4, "E♯": 5, F: 5,
  "G♭": 6, "F♯": 6, G: 7,
  "A♭": 8, "G♯": 8, A: 9,
  "B♭": 10, "A♯": 10, B: 11, "C♭": 11,
};

/**
 * Collect several tempo hypotheses from distributed sections and favor the
 * pulse that repeats consistently. Candidate support is combined by exact
 * tempo, not only by half/double family, so conflicting sections remain visible.
 */
function detectTempo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
) {
  const duration = Math.min(left.length, right.length) / sampleRate;
  if (duration < 5) {
    return { bpm: 0, confidence: 0, candidates: [] as number[] };
  }

  const windowSeconds = Math.min(18, duration);
  const lastStart = Math.max(0, duration - windowSeconds);
  const starts =
    duration <= 20
      ? [0]
      : duration <= 38
        ? [0, lastStart]
        : [0, lastStart / 2, lastStart];

  type SectionCandidate = {
    bpm: number;
    confidence: number;
    score: number;
    section: number;
  };
  const sections: SectionCandidate[][] = [];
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
    const candidates = estimate.candidates?.length
      ? estimate.candidates
      : estimate.bpm > 0
        ? [{ bpm: estimate.bpm, confidence: estimate.confidence, score: estimate.confidence }]
        : [];

    if (candidates.length) {
      sections.push(
        candidates
          .filter((candidate) => candidate.bpm >= 45 && candidate.bpm <= 220)
          .map((candidate) => ({
            bpm: candidate.bpm,
            confidence: Math.max(0, Math.min(1, candidate.confidence)),
            score: Math.max(0, Math.min(1, candidate.score)),
            section: sections.length,
          })),
      );
    }
  }

  if (!sections.length) {
    return { bpm: 0, confidence: 0, candidates: [] as number[] };
  }

  const clusters: { items: SectionCandidate[] }[] = [];

  for (const section of sections) {
    for (const candidate of section) {
      let bestCluster: { items: SectionCandidate[] } | undefined;
      let bestDistance = Infinity;

      for (const cluster of clusters) {
        if (cluster.items.some((item) => item.section === candidate.section)) {
          continue;
        }

        const reference = cluster.items.reduce(
          (sum, item) => sum + item.bpm * Math.max(0.05, item.score),
          0,
        ) / cluster.items.reduce(
          (sum, item) => sum + Math.max(0.05, item.score),
          0,
        );
        const distance = Math.abs(candidate.bpm - reference) / reference;
        if (distance <= 0.035 && distance < bestDistance) {
          bestDistance = distance;
          bestCluster = cluster;
        }
      }

      if (bestCluster) bestCluster.items.push(candidate);
      else clusters.push({ items: [candidate] });
    }
  }

  const ranked = clusters.map((cluster) => {
    const support = cluster.items.length / sections.length;
    const weightedScore = cluster.items.reduce(
      (sum, item) => sum + item.score,
      0,
    ) / sections.length;
    const totalWeight = cluster.items.reduce(
      (sum, item) => sum + Math.max(0.05, item.score),
      0,
    );
    const bpm = cluster.items.reduce(
      (sum, item) => sum + item.bpm * Math.max(0.05, item.score),
      0,
    ) / totalWeight;
    const confidence = cluster.items.reduce(
      (sum, item) => sum + item.confidence,
      0,
    ) / cluster.items.length;

    return {
      bpm,
      confidence,
      score: 0.65 * weightedScore + 0.35 * support,
      support,
    };
  }).sort((a, b) => b.score - a.score);

  const winner = ranked[0];
  return {
    bpm: winner.bpm,
    confidence: Math.max(0, Math.min(1, winner.score)),
    candidates: ranked.slice(0, 5).map((candidate) => candidate.bpm),
  };
}
function transposeKey(key: string, semitones: number) {
  if (!key) return "";
  const [note, mode] = key.split(" ");
  const root = NOTE_TO_PITCH_CLASS[note];
  if (root === undefined || (mode !== "major" && mode !== "minor")) return key;
  const shifted = ((root + Math.round(semitones)) % 12 + 12) % 12;
  const names = mode === "major" ? MAJOR_NOTE_NAMES : MINOR_NOTE_NAMES;
  return names[shifted] + " " + mode;
}

function camelotFor(key: string) {
  const [note, mode] = key.split(" ");
  const root = NOTE_TO_PITCH_CLASS[note];
  if (root === undefined || (mode !== "major" && mode !== "minor")) return "";
  const major = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
  const minor = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
  return mode === "major" ? major[root] + "B" : minor[root] + "A";
}

function fmt(value: number, suffix = "") {
  return Number.isFinite(value)
    ? (Math.round(value * 10) / 10) + suffix
    : "—";
}

self.onmessage = async ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    const {
      left,
      right,
      sampleRate,
      speed = 1,
      semitones = 0,
    } = data;

    if (
      !Number.isFinite(sampleRate) ||
      sampleRate < 8000 ||
      sampleRate > 192000
    ) {
      throw new Error("Unsupported analysis sample rate.");
    }
    if (
      !left.length ||
      left.length !== right.length ||
      left.length < sampleRate * 5
    ) {
      throw new Error("Audio is empty, too short, or has mismatched channels.");
    }

    // Yield once so the browser can paint the analysis state first.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const tempo = detectTempo(left, right, sampleRate);
    const keyResult = detectKey(left, right, sampleRate);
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
        "Key confidence": key
          ? fmt(keyResult.confidence * 100, "%")
          : "—",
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
