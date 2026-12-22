import { num } from "./model";
import { measureLoudness } from "./loudness";
import { detectBpm } from "./bpm";
import { detectKey } from "./key";

self.onmessage = ({
  data: { l, r, sr },
}: {
  data: { l: Float32Array; r: Float32Array; sr: number };
}) => {
  let peak = 0;
  let total = 0;

  const hop = Math.max(1, Math.round(sr / 100));

  // Measure the raw sample peak and RMS without allocating extra buffers.
  for (let i = 0; i < l.length; i += hop) {
    let windowEnergy = 0;

    for (let j = i; j < Math.min(i + hop, l.length); j++) {
      peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
      windowEnergy += l[j] ** 2 + r[j] ** 2;
    }

    total += windowEnergy;
  }

  const { bpm, confidence: pulseConfidence } = detectBpm(l, r, sr);
  const keyResult = detectKey(l, r, sr);
  const loudness = measureLoudness(l, r, sr);

  const fmt = (value: number, unit = " LUFS") =>
    Number.isFinite(value) ? num(value, 1) + unit : "—";

  // Round only the displayed tempo. The detector's raw BPM and confidence
  // remain unchanged, so this is a presentation-only adjustment.
  const displayedBpm = bpm > 0 ? Math.round(bpm) : 0;

  postMessage({
    "Estimated BPM": displayedBpm ? displayedBpm + " BPM" : "—",

    "Pulse confidence": bpm
      ? fmt(pulseConfidence * 100, "%")
      : "—",

    "Half / double": displayedBpm
      ? Math.round(displayedBpm / 2) + " / " + displayedBpm * 2
      : "—",

    "Estimated key": keyResult.key || "—",

    "Camelot key": keyResult.camelot || "—",

    "Key confidence": keyResult.key
      ? fmt(keyResult.confidence * 100, "%")
      : "—",

    "Key changes": keyResult.changes || "—",

    "Sample peak": fmt(
      peak > 0
        ? 20 * Math.log10(peak)
        : Number.NEGATIVE_INFINITY,
      " dBFS",
    ),

    RMS: fmt(
      total > 0
        ? 10 * Math.log10(total / Math.max(1, l.length) / 2)
        : Number.NEGATIVE_INFINITY,
      " dBFS",
    ),

    Integrated: fmt(loudness.integrated),

    "Momentary max": fmt(loudness.momentaryMax),

    "Short-term max": fmt(loudness.shortTermMax),

    "Loudness range": fmt(loudness.lra, " LU"),

    "True peak": fmt(loudness.truePeak, " dBTP"),
  });
};
