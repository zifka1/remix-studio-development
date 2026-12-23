import { detectBpm } from "./bpm";
import { detectKey } from "./key";

type AnalysisRequest = {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  speed?: number;
};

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
    // Key detection describes the original imported audio. Do not apply the
    // Speed & Pitch effect a second time to the displayed key: the analyzer
    // measures the unprocessed source buffer above.
    const key = keyResult.key;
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
        "Camelot key": keyResult.camelot || "—",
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
