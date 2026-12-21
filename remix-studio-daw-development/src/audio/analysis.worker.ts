import { num } from "./model";
import { measureLoudness } from "./loudness";

const mean = (a: number[]) =>
  a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;

self.onmessage = ({
  data: { l, r, sr },
}: {
  data: { l: Float32Array; r: Float32Array; sr: number };
}) => {
  let peak = 0,
    total = 0,
    last = 0;
  const hop = Math.round(sr / 100),
    onsets: number[] = [],
    chroma = new Float64Array(12);

  // Raw sample peak and RMS are collected before K-weighting modifies PCM.
  for (let i = 0; i < l.length; i += hop) {
    let v = 0;
    for (let j = i; j < Math.min(i + hop, l.length); j++) {
      peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
      v += l[j] ** 2 + r[j] ** 2;
    }
    total += v;
    onsets.push(Math.max(0, Math.sqrt(v) - last));
    last = Math.sqrt(v);
  }

  let bpm = 0,
    confidence = 0;
  for (let lag = 30; lag <= 100; lag++) {
    let cross = 0,
      sum = 0;
    for (let i = lag; i < Math.min(24000, onsets.length); i++) {
      cross += onsets[i] * onsets[i - lag];
      sum += onsets[i] ** 2 + onsets[i - lag] ** 2;
    }
    const score = sum > 0 ? (2 * cross) / sum : 0;
    if (score > confidence && onsets.length >= lag * 4) {
      confidence = score;
      bpm = 6000 / lag;
    }
  }

  if (
    confidence < 0.14 ||
    mean(onsets.slice(1)) < Math.sqrt((total / Math.max(1, l.length)) * hop) * 0.004
  ) {
    bpm = 0;
    confidence = 0;
  }

  const size = Math.min(8192, l.length);
  if (size > 0) {
    for (
      let i = 0;
      i + size <= l.length;
      i += Math.max((sr / 2) | 0, Math.ceil(l.length / 160))
    ) {
      for (let note = 36; note < 85; note++) {
        const coeff =
          2 * Math.cos((2 * Math.PI * 440 * 2 ** ((note - 69) / 12)) / sr);
        let a = 0,
          b = 0;
        for (let j = i; j < i + size; j++) {
          const x = l[j] + r[j] + coeff * a - b;
          b = a;
          a = x;
        }
        chroma[note % 12] += Math.sqrt(
          Math.max(0, a * a + b * b - coeff * a * b),
        );
      }
    }
  }

  let best = -1,
    key = "";
  const center = mean([...chroma]);
  for (const [mode, template] of [
    [
      "major",
      [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    ],
    [
      "minor",
      [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    ],
  ] as const) {
    for (let i = 0; i < 12; i++) {
      let dot = 0,
        a = 0,
        b = 0;
      template.forEach((v, j) => {
        const x = chroma[(i + j) % 12] - center,
          y = v - mean([...template]);
        dot += x * y;
        a += x * x;
        b += y * y;
      });
      const score = a * b > 0 ? dot / Math.sqrt(a * b) : 0;
      if (score > best) {
        best = score;
        key = "C C♯ D E♭ E F F♯ G A♭ A B♭ B".split(" ")[i] + " " + mode;
      }
    }
  }

  // The loudness module performs K-weighting, 400 ms / 3 s windows,
  // BS.1770 integrated gating, EBU LRA gating and 4x true-peak estimation.
  const loudness = measureLoudness(l, r, sr);
  const fmt = (v: number, u = " LUFS") =>
    Number.isFinite(v) ? num(v, 1) + u : "—";

  postMessage({
    "Estimated BPM": bpm ? num(bpm, 1) + " BPM" : "—",
    "Pulse confidence": bpm ? fmt(confidence * 100, "%") : "—",
    "Half / double": bpm ? `${num(bpm / 2, 1)} / ${num(bpm * 2, 1)}` : "—",
    "Estimated key": key || "—",
    "Chroma confidence": best > 0 ? fmt(best * 100, "%") : "—",
    "Sample peak": fmt(peak > 0 ? 20 * Math.log10(peak) : Number.NEGATIVE_INFINITY, " dBFS"),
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
