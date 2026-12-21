
export const clamp = (x: number, a: number, b: number) =>
  Math.min(b, Math.max(a, x));

export const num = (x: number, d = 2) => Number(x.toFixed(d));

export function time(x: number) {
  const n = Math.round(x * 1000);

  return (
    [Math.floor(n / 60000), Math.floor(n / 1000) % 60]
      .map((i) => String(i).padStart(2, "0"))
      .join(":") +
    "." +
    String(n % 1000).padStart(3, "0")
  );
}

export type Band = {
  freq: number;
  gain: number;
  q: number;
  type: BiquadFilterType;
  on: boolean;
};

export const flat = (): Band[] =>
  [40, 100, 250, 630, 1600, 4000, 8000, 16000].map((freq) => ({
    freq,
    gain: 0,
    q: 1,
    type: "peaking",
    on: true,
  }));

type Range = [number, number, number, string?, number?];

const mix: Range = [25, 0, 100, "%"],
  gain: Range = [0, -18, 12, "dB", 0.1],
  drive: Range = [6, 0, 30, "dB", 0.1],
  tone: Range = [12000, 500, 20000, "Hz"],
  feedback: Range = [30, 0, 85, "%"],
  rate: Range = [0.5, 0.05, 8, "Hz", 0.05];

export const modules: Record<string, Record<string, Range>> = {
  "Speed & Pitch": {
    Speed: [1, 0.5, 2, "×", 0.01],
    Pitch: [0, -12, 12, "st", 0.1],
    Cents: [0, -100, 100, "ct"],
    Formants: [0, 0, 1],
    Economy: [0, 0, 1],
  },

  "Bass Boost": {
    Boost: [0, -9, 12, "dB", 0.1],
    Freq: [100, 30, 250, "Hz"],
    Sub: [0, -9, 9, "dB", 0.1],
    Warmth: [0, 0, 100, "%"],
    Q: [0.8, 0.2, 5, "", 0.05],
    Mix: [100, 0, 100, "%"],
  },

  Reverb: {
    Mix: mix,
    Decay: [2, 0.15, 8, "s", 0.05],
    PreDelay: [15, 0, 250, "ms"],
    Damping: tone,
    Size: [70, 10, 100, "%"],
    Width: [100, 0, 100, "%"],
  },

  Delay: {
    Time: [250, 25, 1500, "ms"],
    Mix: mix,
    Feedback: feedback,
    LowPass: tone,
    HighPass: [100, 20, 2000, "Hz"],
    PingPong: [0, 0, 1],
    Offset: [0, 0, 250, "ms"],
  },

  Compressor: {
    Threshold: [-20, -60, 0, "dB"],
    Ratio: [4, 1, 20, ":1", 0.1],
    Attack: [10, 0, 300, "ms"],
    Release: [200, 10, 1000, "ms"],
    Knee: [10, 0, 40, "dB"],
    Makeup: gain,
    Auto: [0, 0, 1],
    Mix: [100, 0, 100, "%"],
  },

  Saturation: {
    Drive: drive,
    Mix: [65, 0, 100, "%"],
    Tone: tone,
    Output: gain,
    Character: [0, 0, 2],
    Oversample: [1, 0, 2],
  },

  Stereo: {
    Width: [100, 0, 180, "%"],
    Balance: [0, -100, 100, "%"],
    Left: gain,
    Right: gain,
    Mid: gain,
    Mono: [0, 0, 1],
  },

  Chorus: {
    Rate: rate,
    Depth: [4, 0.1, 10, "ms", 0.1],
    Delay: [18, 11, 40, "ms"],
    Feedback: feedback,
    Mix: mix,
  },

  Flanger: {
    Rate: rate,
    Depth: [1, 0.1, 2, "ms", 0.1],
    Delay: [3, 2, 8, "ms", 0.1],
    Feedback: feedback,
    Mix: mix,
  },

  Phaser: {
    Rate: rate,
    Depth: [600, 10, 950, "Hz"],
    Mix: [50, 0, 100, "%"],
  },

  Filter: {
    LowCut: [30, 20, 2000, "Hz"],
    HighCut: tone,
    Mix: [100, 0, 100, "%"],
  },

  Clipper: {
    Drive: drive,
    Ceiling: [-1, -18, 0, "dB", 0.1],
    Oversample: [1, 0, 2],
  },

  Limiter: {
    Threshold: [-1, -20, 0, "dB", 0.1],
    Ceiling: [-1, -12, 0, "dB", 0.1],
    Release: [100, 10, 1000, "ms"],
    Input: gain,
  },

  "Master EQ": {
    Low: [0, -9, 9, "dB", 0.1],
    High: [0, -9, 9, "dB", 0.1],
    Presence: [0, -9, 9, "dB", 0.1],
  },
};

modules.Multiband = Object.fromEntries(
  ["Low", "Mid", "High"].flatMap((b) =>
    ["Threshold", "Ratio", "Attack", "Release", "Gain"].map((k) => [
      b + " " + k,
      k === "Gain"
        ? gain
        : k === "Attack"
          ? [10, 1, 300, "ms"]
          : modules.Compressor[k],
    ]),
  ),
);

export type Values = Record<string, number>;

export type Fx = {
  name: string;
  on: boolean;
  p: Values;
};

export function fx(name: string, p: Values = {}, on = true): Fx {
  return {
    name,
    on,
    p: Object.fromEntries(
      Object.entries(modules[name]).map(([k, [v, l, h]]) => [
        k,
        Number.isFinite(p[k]) ? clamp(p[k], l, h) : v,
      ]),
    ),
  };
}

export type Chain = {
  rack: Fx[];
  bands: Band[];
  master: Fx[];
  bypass: boolean;
  ab: boolean;
  level: number;
};

export function clean(): Chain {
  return {
    rack: Object.keys(modules)
      .slice(0, 4)
      .map((n) => fx(n, {}, false)),
    bands: flat(),
    master: [
      "Master EQ",
      "Compressor",
      "Multiband",
      "Saturation",
      "Stereo",
      "Limiter",
    ].map((n) => fx(n, {}, false)),
    bypass: false,
    ab: false,
    level: 0,
  };
}

export type Edit = {
  op: string;
  a: number;
  b: number;
  // Optional fade length in source-audio seconds.
  // Missing values preserve the legacy full-selection fade behavior.
  duration?: number;
};

export type Project = {
  version: 1;
  id: string;
  name: string;
  audio: string;
  file: string;
  chain: Chain;
  edits: Edit[];
  selection: number[];
  marks: { at: number; name: string }[];
  tags: Record<string, string>;
  art?: Blob;
  modified: number;
};

export const blank = (): Project => ({
  version: 1,
  id: "",
  name: "Untitled Project",
  audio: "",
  file: "",
  chain: clean(),
  edits: [],
  selection: [],
  marks: [],
  tags: {},
  modified: 0,
});

export function timing(c: Chain) {
  const f = c.rack.find((x) => x.name === "Speed & Pitch");
  return !c.bypass && f?.on ? f.p : fx("Speed & Pitch").p;
}

export function edit(input: AudioBuffer, { op, a, b, duration }: Edit) {
  const start = Math.max(0, Math.min(input.length, Math.round(a * input.sampleRate))),
    end = Math.max(start, Math.min(input.length, Math.round(b * input.sampleRate))),
    len = end - start;

  const out = new AudioBuffer({
    length:
      op === "Crop" ? len : op === "Delete" ? input.length - len : input.length,
    numberOfChannels: input.numberOfChannels,
    sampleRate: input.sampleRate,
  });

  for (let ch = 0; ch < input.numberOfChannels; ch++) {
    const original = input.getChannelData(ch),
      data = out.getChannelData(ch);

    if (op === "Crop") data.set(original.subarray(start, end));
    else if (op === "Delete") {
      data.set(original.subarray(0, start));
      data.set(original.subarray(end), start);
    } else {
      data.set(original);
      const region = data.subarray(start, end);

      if (op === "Reverse") {
        region.reverse();
      } else {
        // Old projects without a duration continue to fade across the full selection.
        const fadeSamples =
          duration === undefined || !Number.isFinite(duration)
            ? len
            : clamp(Math.round(duration * input.sampleRate), 1, Math.max(1, len));

        if (op === "Fade in") {
          for (let i = 0; i < fadeSamples; i++)
            region[i] *= i / Math.max(1, fadeSamples - 1);
        } else {
          const fadeStart = len - fadeSamples;
          for (let i = fadeStart; i < len; i++)
            region[i] *= (len - 1 - i) / Math.max(1, fadeSamples - 1);
        }
      }
    }
  }

  return out;
}

export const db = (n: number) => 10 ** (n / 20);

export const fields = [
  "Title",
  "Artist",
  "Album",
  "Album Artist",
  "Genre",
  "Year",
  "Track Number",
  "Disc Number",
  "Composer",
  "Comment",
  "Copyright",
];
