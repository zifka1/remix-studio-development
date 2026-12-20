import { num } from "./model";
const loud = (energy: number) => -0.691 + 10 * Math.log10(energy);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
function weight(data: Float32Array, sr: number) {
  for (const shelf of [true, false]) {
    const k = Math.tan((Math.PI * (shelf ? 1681.974 : 38.135)) / sr),
      q = shelf ? 0.707175 : 0.500327,
      v = 1.584864,
      w = 1.25872,
      a = 1 + k / q + k * k,
      b = (2 * (k * k - 1)) / a,
      c = (1 - k / q + k * k) / a,
      d = shelf ? (v + (w * k) / q + k * k) / a : 1,
      e = shelf ? (2 * (k * k - v)) / a : -2,
      f = shelf ? (v - (w * k) / q + k * k) / a : 1;
    let x = 0,
      y = 0;
    for (let i = 0; i < data.length; i++) {
      const s = data[i],
        out = d * s + x;
      x = e * s - b * out + y;
      y = f * s - c * out;
      data[i] = out;
    }
  }
}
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
    const score = (2 * cross) / sum;
    if (score > confidence && onsets.length >= lag * 4) {
      confidence = score;
      bpm = 6000 / lag;
    }
  }
  if (
    confidence < 0.14 ||
    mean(onsets.slice(1)) < Math.sqrt((total / l.length) * hop) * 0.004
  ) {
    bpm = 0;
    confidence = 0;
  }
  const size = Math.min(8192, l.length);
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
      const score = dot / Math.sqrt(a * b);
      if (score > best) {
        best = score;
        key = "C C♯ D E♭ E F F♯ G A♭ A B♭ B".split(" ")[i] + " " + mode;
      }
    }
  }
  weight(l, sr);
  weight(r, sr);
  const blocks: number[] = [],
    mom: number[] = [],
    short: number[] = [];
  const n = Math.round(sr * 0.1);
  for (let i = 0; i + n <= l.length; i += n) {
    let power = 0;
    for (let j = i; j < i + n; j++) power += l[j] ** 2 + r[j] ** 2;
    blocks.push(power / n);
    if (blocks.length >= 4) mom.push(mean(blocks.slice(-4)));
    if (blocks.length >= 30) short.push(mean(blocks.slice(-30)));
  }
  const gated = mom.filter((x) => loud(x) > -70),
    relative = mean(gated) / 10,
    integrated = loud(mean(gated.filter((x) => x > relative))),
    dist = short
      .map(loud)
      .filter((x) => x > Math.max(-70, integrated - 20))
      .sort((a, b) => a - b);
  const fmt = (v: number, u = " LUFS") =>
    Number.isFinite(v) ? num(v, 1) + u : "—";
  postMessage({
    "Estimated BPM": bpm ? num(bpm, 1) + " BPM" : "—",
    "Pulse confidence": bpm ? fmt(confidence * 100, "%") : "—",
    "Half / double": bpm ? `${num(bpm / 2, 1)} / ${num(bpm * 2, 1)}` : "—",
    "Estimated key": key || "—",
    "Chroma confidence": best > 0 ? fmt(best * 100, "%") : "—",
    "Sample peak": fmt(20 * Math.log10(peak), " dBFS"),
    RMS: fmt(10 * Math.log10(total / l.length / 2), " dBFS"),
    Integrated: fmt(integrated),
    "Short-term max": fmt(Math.max(...short)),
    "Momentary max": fmt(Math.max(...mom)),
    "Loudness range":
      dist.length > 1
        ? fmt(
            dist[Math.floor(0.95 * dist.length)] -
              dist[Math.floor(0.1 * dist.length)],
            " LU",
          )
        : "—",
  });
};
