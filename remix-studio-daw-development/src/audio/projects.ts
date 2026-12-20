import { get, set, entries, del, setMany } from "idb-keyval";
import {
  Chain,
  Project,
  clean,
  fx,
  Values,
  modules,
  flat,
  clamp,
} from "./model";
export async function projects() {
  return (await entries<string, Project>())
    .filter(([key]) => key.startsWith("project:"))
    .map(([, v]) => v)
    .sort((a, b) => b.modified - a.modified);
}
export const save = (p: Project, file?: File) =>
  file
    ? setMany([
        ["source:" + p.audio, file],
        ["project:" + p.id, { ...p, modified: Date.now() }],
      ] as [string, File | Project][])
    : set("project:" + p.id, { ...p, modified: Date.now() });
export const source = (p: Project) => get<File>("source:" + p.audio);
export async function remove(p: Project) {
  await del("project:" + p.id);
  if (!(await projects()).some((x) => x.audio === p.audio))
    await del("source:" + p.audio);
}
export type Preset = { name: string; category: string; chain: Chain };
const speed = "Speed & Pitch",
  bass = "Bass Boost",
  sat = "Saturation",
  reverb = "Reverb";
function preset(
  name: string,
  category: string,
  ...list: [string, Values][]
): Preset {
  const c = clean();
  c.rack = list.map(([k, v]) => fx(k, v));
  c.master[c.master.length - 1] = fx("Limiter");
  return { name, category, chain: c };
}
const time = (name: string, Speed: number, Pitch: number) =>
  preset(name, "Tempo", [speed, { Speed, Pitch }]);
const low = (name: string, Boost: number, Drive: number, Freq: number) =>
  preset(
    name,
    "Bass",
    [bass, { Boost, Freq, Sub: 2 }],
    [sat, { Drive, Mix: 35 }],
  );
const air = (name: string, Decay: number, Mix: number, Pitch = 0) =>
  preset(
    name,
    "Space",
    [speed, { Pitch }],
    [reverb, { Decay, Mix }],
    ["Stereo", { Width: 125 }],
  );
const tone = (name: string, HighCut: number, Drive: number) =>
  preset(
    name,
    "Color",
    ["Filter", { HighCut, LowCut: 95 }],
    [sat, { Drive, Character: 1 }],
    ["Chorus", { Mix: 10 }],
  );
export const factory = [
  time("Nightcore", 1.25, 4),
  time("Hyper Nightcore", 1.4, 6),
  time("Sped Up", 1.15, 2),
  time("Slowed", 0.85, -3),
  preset(
    "Slowed + Reverb",
    "Tempo",
    [speed, { Speed: 0.8, Pitch: -4 }],
    [reverb, { Decay: 3.4, Mix: 28 }],
  ),
  low("Brazilian Phonk", 6, 12, 90),
  low("Deep Phonk", 7, 10, 62),
  low("Hard Bass", 8, 6, 110),
  low("Deep Bass", 5, 2, 65),
  air("Atmospheric", 4, 25),
  air("Dreamy", 5, 40, 2),
  air("Dark Ambient", 7, 48, -5),
  air("Cinematic", 4, 22, -2),
  tone("Vinyl", 11000, 4),
  tone("Lo-Fi", 4800, 8),
  tone("Tape", 13000, 6),
  low("Club", 4, 4, 120),
  preset("Wide Stereo", "Space", ["Stereo", { Width: 140 }]),
  preset("Clean Studio", "Master", ["Filter", { HighCut: 20000, LowCut: 35 }]),
  preset("Vocal-Friendly", "Master", ["Master EQ", { Presence: 3, Low: -2 }]),
  preset("Heavy Compression", "Master", [
    "Compressor",
    { Threshold: -28, Ratio: 8, Makeup: 6 },
  ]),
  preset(
    "Warm Master",
    "Master",
    [sat, { Drive: 3, Mix: 20 }],
    ["Master EQ", { Low: 2 }],
  ),
  preset("Transparent Master", "Master", [
    "Compressor",
    { Ratio: 1.5, Threshold: -10 },
  ]),
];
export function validated(x: Preset): Preset {
  if (typeof x.name !== "string" || !x.name.trim())
    throw Error("Invalid preset");
  const c = clean();
  for (const key of ["rack", "master"] as const) {
    const list = x.chain[key];
    if (!Array.isArray(list) || list.length > 20)
      throw Error("Invalid effects");
    c[key] = list.map((f) => {
      if (!Object.hasOwn(modules, f.name)) throw Error("Unknown processor");
      const v = fx(f.name, f.p, !!f.on);
      for (const [k, r] of Object.entries(modules[f.name]))
        if (!r[4]) v.p[k] = Math.round(v.p[k]);
      return v;
    });
  }
  c.bands = flat().map((b, i) => {
    const a = x.chain.bands[i];
    if (
      ![
        "peaking",
        "lowshelf",
        "highshelf",
        "highpass",
        "lowpass",
        "notch",
        "bandpass",
      ].includes(a.type) ||
      ![a.freq, a.q, a.gain].every(Number.isFinite)
    )
      throw Error("Invalid EQ");
    return {
      type: a.type,
      freq: clamp(a.freq, 20, 20000),
      q: clamp(a.q, 0.1, 20),
      gain: clamp(a.gain, -18, 18),
      on: !!a.on,
    };
  });
  return {
    category: "Custom",
    name: x.name.slice(0, 80),
    chain: {
      ...c,
      bypass: !!x.chain.bypass,
      ab: !!x.chain.ab,
      level: Number.isFinite(x.chain.level) ? clamp(x.chain.level, -60, 6) : 0,
    },
  };
}
