import { num } from "./model";
import { measureLoudness } from "./loudness";
import { detectBpm as detectLegacyBpm } from "./bpm";
import { detectKey as detectLegacyKey } from "./key";
import {
  analyzeBpm,
  analyzeRhythm,
  detectChords,
  detectKeyCandidates,
  init as initSonare,
} from "@libraz/libsonare/analysis";
import moduleFactory from "@libraz/libsonare/module/analysis";

type ProfileName =
  | "krumhanslSchmuckler"
  | "temperley"
  | "shaath"
  | "faraldoEdmt"
  | "faraldoEdma"
  | "faraldoEdmm"
  | "bellmanBudge";

type KeyCandidateResult = ReturnType<typeof detectKeyCandidates>[number];
type ChordResult = ReturnType<typeof detectChords>["chords"][number];

type ProfileModel = {
  name: string;
  profile?: ProfileName;
  genreHint?: "edm";
};

type RankedKey = {
  root: number;
  mode: "major" | "minor";
  name: string;
  shortName: string;
  score: number;
  topVotes: number;
  profileCount: number;
  harmonyScore: number;
};

const KEY_MODELS: ProfileModel[] = [
  { name: "Automatic EDM profile", genreHint: "edm" },
  { name: "Krumhansl-Schmuckler", profile: "krumhanslSchmuckler" },
  { name: "Temperley", profile: "temperley" },
  { name: "Shaath", profile: "shaath" },
  { name: "Faraldo EDMT", profile: "faraldoEdmt" },
  { name: "Faraldo EDMA", profile: "faraldoEdma" },
  { name: "Faraldo EDMM", profile: "faraldoEdmm" },
  { name: "Bellman-Budge", profile: "bellmanBudge" },
];

const LOCAL_MODELS = [
  KEY_MODELS[1],
  KEY_MODELS[2],
  KEY_MODELS[3],
  KEY_MODELS[6],
];

const NOTE_NAMES = [
  "C", "C♯", "D", "E♭", "E", "F",
  "F♯", "G", "A♭", "A", "B♭", "B",
];

const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

let sonareInit: Promise<void> | undefined;

function initializeSonare() {
  if (!sonareInit) {
    sonareInit = (async () => {
      const wasmUrl = new URL("/sonare-analysis.wasm", self.location.origin);
      const response = await fetch(wasmUrl, { cache: "force-cache" });
      if (!response.ok) {
        throw new Error(
          `Could not load libsonare WASM (${response.status} ${response.statusText}).`,
        );
      }
      const wasmBinary = await response.arrayBuffer();
      if (wasmBinary.byteLength < 100_000) {
        throw new Error("The libsonare WASM asset is incomplete.");
      }
      await initSonare({ moduleFactory, wasmBinary });
    })().catch((error) => {
      sonareInit = undefined;
      throw error;
    });
  }

  return sonareInit;
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value));
}

function makeAnalysisMono(left: Float32Array, right: Float32Array) {
  const length = Math.min(left.length, right.length);
  const mono = new Float32Array(length);
  let cross = 0;
  let leftEnergy = 0;
  let rightEnergy = 0;

  // Measure stereo correlation first. A normal L+R fold can erase an
  // anti-phase master, so use the stronger channel when the mix is strongly
  // negative-correlated instead of inventing silence.
  const probeHop = Math.max(1, Math.floor(length / 24_000));
  for (let i = 0; i < length; i += probeHop) {
    cross += left[i] * right[i];
    leftEnergy += left[i] * left[i];
    rightEnergy += right[i] * right[i];
  }

  const correlation =
    leftEnergy > 0 && rightEnergy > 0
      ? cross / Math.sqrt(leftEnergy * rightEnergy)
      : 1;

  if (correlation < -0.25) {
    let leftPower = 0;
    let rightPower = 0;
    for (let i = 0; i < length; i += probeHop) {
      leftPower += left[i] * left[i];
      rightPower += right[i] * right[i];
    }
    const selected = leftPower >= rightPower ? left : right;
    mono.set(selected.subarray(0, length));
  } else {
    for (let i = 0; i < length; i++) {
      mono[i] = 0.5 * (left[i] + right[i]);
    }
  }

  return { mono, correlation };
}

function candidateId(candidate: KeyCandidateResult) {
  return candidate.key.root + ":" + candidate.key.mode;
}

function rankKeyCandidates(runs: Array<{ candidates: KeyCandidateResult[] }>) {
  const stats = new Map<string, RankedKey>();

  for (const run of runs) {
    run.candidates.forEach((candidate, rank) => {
      const key = candidate.key;
      if (key.mode !== "major" && key.mode !== "minor") return;

      const id = candidateId(candidate);
      const current = stats.get(id) ?? {
        root: key.root,
        mode: key.mode,
        name: key.name,
        shortName: key.shortName,
        score: 0,
        topVotes: 0,
        profileCount: 0,
        harmonyScore: 0.5,
      };

      // Borda-style rank aggregation is used instead of averaging raw
      // correlations, which are not calibrated to the same scale across
      // different key-profile families.
      const rankWeight = 1 / Math.log2(rank + 2);
      const confidenceWeight = 0.85 + 0.15 * clamp(key.confidence, 0, 1);
      current.score += rankWeight * confidenceWeight;
      current.profileCount++;
      if (rank === 0) current.topVotes++;
      stats.set(id, current);
    });
  }

  const values = [...stats.values()];
  values.sort((a, b) => b.score - a.score || b.topVotes - a.topVotes);
  return values;
}

function harmonyScore(
  chords: ChordResult[],
  key: { root: number; mode: "major" | "minor" },
) {
  if (!chords.length) return 0.5;

  const expectedQuality = key.mode === "major"
    ? new Map([
        [0, "major"], [2, "minor"], [4, "minor"], [5, "major"],
        [7, "major"], [9, "minor"], [11, "diminished"],
      ])
    : new Map([
        [0, "minor"], [2, "diminished"], [3, "major"], [5, "minor"],
        [7, "major"], [8, "major"], [10, "major"], [11, "diminished"],
      ]);

  const majorQualities = new Set([
    "major", "major7", "major6", "major9", "add9",
    "dominant7", "dominant9", "dominant11", "dominant13",
    "dominant7Sus4", "dominant7Flat9", "dominant7Sharp9",
  ]);
  const minorQualities = new Set([
    "minor", "minor7", "minor6", "minorAdd9", "minorMajor7",
  ]);
  const diminishedQualities = new Set(["diminished", "dim7", "halfDim7"]);

  const qualityMatches = (quality: string, expected: string) => {
    if (expected === "major") return majorQualities.has(quality);
    if (expected === "minor") return minorQualities.has(quality);
    if (expected === "diminished") return diminishedQualities.has(quality);
    return false;
  };

  let total = 0;
  let diatonic = 0;
  let qualityFit = 0;
  let tonic = 0;
  let dominant = 0;
  let subdominant = 0;
  let cadence = 0;
  let previousInterval = -1;

  for (const chord of chords) {
    const weight =
      Math.max(0.1, chord.durationSec) * clamp(chord.confidence, 0, 1);
    if (weight <= 0 || chord.quality === "unknown") continue;

    total += weight;
    const interval = (chord.root - key.root + 12) % 12;
    const expected = expectedQuality.get(interval);

    if (expected) {
      diatonic += weight;
      if (qualityMatches(chord.quality, expected)) qualityFit += weight;
    }

    if (interval === 0) {
      tonic += qualityMatches(chord.quality, key.mode) ? weight : weight * 0.35;
    }
    if (interval === 7 && majorQualities.has(chord.quality)) dominant += weight;
    if (interval === 2 || interval === 5) subdominant += weight;

    if (previousInterval === 7 && interval === 0) cadence += weight;
    previousInterval = interval;
  }

  if (total <= 0) return 0.5;

  return clamp(
    0.42 * (diatonic / total) +
      0.20 * (qualityFit / total) +
      0.18 * (tonic / total) +
      0.10 * (dominant / total) +
      0.06 * (subdominant / total) +
      0.04 * clamp(cadence / Math.max(1, total * 0.25), 0, 1),
    0,
    1,
  );
}

function addHarmonicEvidence(ranked: RankedKey[], chords: ChordResult[]) {
  for (const key of ranked) {
    try {
      key.harmonyScore = harmonyScore(chords, key);
      const profileScore = key.score / Math.max(1, key.profileCount);
      key.score = 0.88 * profileScore + 0.12 * key.harmonyScore;
    } catch {
      // Chord evidence is deliberately auxiliary. A chord-analysis failure
      // must never invalidate the independent profile ensemble.
      key.harmonyScore = 0.5;
      key.score /= Math.max(1, key.profileCount);
    }
  }
  ranked.sort((a, b) => b.score - a.score || b.topVotes - a.topVotes);
}

function camelotFor(key: { root: number; mode: "major" | "minor" }) {
  const index = key.mode === "major" ? CAMELOT_MAJOR[key.root] : CAMELOT_MINOR[key.root];
  return String(index) + (key.mode === "major" ? "B" : "A");
}

function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return String(minutes).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
}

function reportProgress(message: string) {
  self.postMessage({ type: "progress", message });
}

function yieldToWorker(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function runKeyModels(
  samples: Float32Array,
  sampleRate: number,
  models: ProfileModel[],
  useHpss: boolean,
  options: { nFft?: number; hopLength?: number; stage?: string } = {},
) {
  const runs: Array<{ name: string; candidates: KeyCandidateResult[] }> = [];

  for (let index = 0; index < models.length; index++) {
    const model = models[index];
    if (options.stage) {
      reportProgress(`${options.stage} · ${index + 1}/${models.length}`);
      await yieldToWorker();
    }

    try {
      const candidates = detectKeyCandidates(samples, sampleRate, {
        ...(model.profile ? { profile: model.profile } : {}),
        ...(model.genreHint ? { genreHint: model.genreHint } : {}),
        modes: "majorMinor",
        useHpss,
        loudnessWeighted: false,
        chromaHighPassHz: 70,
        nFft: options.nFft ?? 4096,
        hopLength: options.hopLength ?? 512,
        tuningCents: "auto",
      });

      if (candidates.length) runs.push({ name: model.name, candidates });
    } catch {
      // Skip one failed profile; the remaining models still provide useful
      // independent evidence.
    }
  }

  return runs;
}

async function analyzeStableKeyChanges(
  samples: Float32Array,
  sampleRate: number,
  duration: number,
  primaryKey: string,
) {
  if (duration < 45) return "Track too short for reliable key-change tracking";

  const windowSec = 30;
  const stepSec = windowSec;
  const lastStart = Math.max(0, duration - windowSec);
  const minimumIntervals = lastStart >= windowSec ? 2 : 1;
  const intervals = Math.min(5, Math.max(minimumIntervals, Math.ceil(lastStart / windowSec)));
  const starts = Array.from({ length: intervals + 1 }, (_, index) =>
    Math.round((lastStart * index) / intervals),
  );

  const windows: Array<{ start: number; end: number; key: string; support: number }> = [];

  for (const start of starts) {
    const end = Math.min(duration, start + windowSec);
    const from = Math.floor(start * sampleRate);
    const to = Math.min(samples.length, Math.floor(end * sampleRate));
    const segment = samples.subarray(from, to);
    if (segment.length < sampleRate * 12) continue;

    const runs = await runKeyModels(segment, sampleRate, LOCAL_MODELS, false, {
      nFft: 4096,
      hopLength: 1024,
      stage: "Checking stable key changes",
    });
    if (runs.length < 2) continue;

    const ranked = rankKeyCandidates(runs);
    const winner = ranked[0];
    if (!winner) continue;

    const support = winner.topVotes / runs.length;
    if (winner.topVotes < 2) continue;

    windows.push({
      start,
      end,
      key: winner.name,
      support,
    });
  }

  if (windows.length < 3) return "No stable key changes detected";

  const groups: Array<{ key: string; start: number; end: number; count: number }> = [];
  for (const window of windows) {
    const last = groups[groups.length - 1];
    if (last && last.key === window.key && window.start - last.end <= stepSec + 1) {
      last.end = window.end;
      last.count++;
    } else {
      groups.push({
        key: window.key,
        start: window.start,
        end: window.end,
        count: 1,
      });
    }
  }

  const changes = groups.filter(
    (group) => group.count >= 2 && group.key !== primaryKey,
  );

  if (!changes.length) return "No stable key changes detected";

  return changes
    .slice(0, 4)
    .map(
      (group) =>
        `${group.key} (${clock(group.start)}–${clock(group.end)})`,
    )
    .join(" · ");
}

async function analyzeWithSonare(left: Float32Array, right: Float32Array, sampleRate: number) {
  const { mono, correlation } = makeAnalysisMono(left, right);

  reportProgress("Analyzing tempo…");
  await yieldToWorker();
  const tempo = analyzeBpm(mono, sampleRate, {
    bpmMin: 50,
    bpmMax: 220,
    nFft: 4096,
    hopLength: 512,
    maxCandidates: 7,
  });
  const rhythm = analyzeRhythm(mono, sampleRate, {
    bpmMin: 50,
    bpmMax: 220,
    startBpm: 120,
    nFft: 4096,
    hopLength: 512,
  });
  const legacyTempo = detectLegacyBpm(left, right, sampleRate);

  const estimates = [
    { bpm: tempo.bpm ?? 0, confidence: tempo.confidence, source: "tempogram" },
    {
      bpm: rhythm.bpm ?? 0,
      confidence: rhythm.tempoStability ?? rhythm.patternRegularity ?? 0.5,
      source: "beat-tracker",
    },
    {
      bpm: legacyTempo.bpm,
      confidence: legacyTempo.confidence,
      source: "onset-ensemble",
    },
  ].filter((estimate) => estimate.bpm > 0);

  const sameTempoFamily = (a: number, b: number) =>
    [0.5, 1, 2].some(
      (scale) =>
        Math.abs(a * scale - b) / Math.max(1, b) < 0.04,
    );

  const familyScores = estimates.map((candidate) => ({
    ...candidate,
    support: estimates.filter((other) =>
      sameTempoFamily(candidate.bpm, other.bpm),
    ).length,
  }));

  familyScores.sort(
    (a, b) =>
      b.support - a.support ||
      b.confidence - a.confidence,
  );

  const winningTempo = familyScores[0];
  const legacyMatches = winningTempo
    ? estimates.some(
        (estimate) =>
          estimate.source === "onset-ensemble" &&
          sameTempoFamily(estimate.bpm, winningTempo.bpm),
      )
    : false;

  // For a half/double-time tie, keep the tactus selected by the independent
  // onset ensemble; otherwise prefer the estimate supported by the most
  // independent rhythm methods.
  const selectedBpm = legacyMatches
    ? legacyTempo.bpm
    : winningTempo?.bpm ?? legacyTempo.bpm;

  const supportingEstimates = estimates.filter((estimate) =>
    sameTempoFamily(estimate.bpm, selectedBpm),
  );
  // Keep pulse confidence tied to one estimator. Beat stability and profile
  // agreement are separate evidence dimensions, not interchangeable scores.
  const confidenceEstimate =
    supportingEstimates.find((estimate) => estimate.source === "onset-ensemble") ??
    supportingEstimates.find((estimate) => estimate.source === "tempogram");
  const selectedBpmConfidence = confidenceEstimate?.confidence ?? 0;
  const tempoMethodAgreement = Math.round(
    (supportingEstimates.length / Math.max(1, estimates.length)) * 100,
  );

  const tempoCandidateMap = new Map<string, { bpm: number; confidence: number }>();
  for (const candidate of [
    ...tempo.candidates,
    ...(rhythm.bpm ? [{ bpm: rhythm.bpm, confidence: rhythm.tempoStability ?? rhythm.patternRegularity ?? 0.5 }] : []),
    { bpm: legacyTempo.bpm, confidence: legacyTempo.confidence },
  ]) {
    if (!(candidate.bpm > 0)) continue;
    const key = candidate.bpm.toFixed(1);
    const previous = tempoCandidateMap.get(key);
    if (!previous || candidate.confidence > previous.confidence) {
      tempoCandidateMap.set(key, candidate);
    }
  }
  const combinedTempoCandidates = [...tempoCandidateMap.values()]
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 7);

  reportProgress("Comparing musical key profiles…");
  const profileRuns = await runKeyModels(mono, sampleRate, KEY_MODELS, true, {
    stage: "Comparing musical key profiles",
  });
  if (profileRuns.length < 3) {
    throw new Error("Not enough independent key-profile results were produced.");
  }

  const ranked = rankKeyCandidates(profileRuns);

  let chords: ChordResult[] = [];
  try {
    reportProgress("Checking harmonic structure…");
    await yieldToWorker();
    // Chord recognition is a tie-breaker, not the primary key detector.
    // A representative central excerpt avoids running the expensive CQT/HMM
    // pass over an entire multi-minute master.
    const chordWindowSamples = Math.min(mono.length, sampleRate * 75);
    const chordStart = Math.max(0, Math.floor((mono.length - chordWindowSamples) / 2));
    const chordExcerpt = mono.subarray(chordStart, chordStart + chordWindowSamples);
    const chordResult = detectChords(chordExcerpt, sampleRate, {
      minDurationSec: 0.5,
      smoothingWindowSec: 1.5,
      threshold: 0.46,
      useTriadsOnly: false,
      useBeatSync: false,
      useHmm: true,
      hmmBeamWidth: 16,
      chromaMethod: "cqt",
      detectInversions: true,
      tuningCents: "auto",
    });
    chords = chordResult.chords;
  } catch {
    // Harmony is an extra vote, not a requirement for BPM / key analysis.
  }

  addHarmonicEvidence(ranked, chords);
  const winner = ranked[0];
  if (!winner) throw new Error("The key ensemble did not return any candidates.");

  const topThree = ranked.slice(0, 3);
  const candidateTotal = topThree.reduce((sum, key) => sum + key.score, 0) || 1;
  const keyCandidates = topThree
    .map(
      (key) =>
        `${key.shortName} ${Math.round((key.score / candidateTotal) * 100)}%`,
    )
    .join(" · ");

  const duration = mono.length / sampleRate;
  reportProgress("Tracking key changes…");
  await yieldToWorker();
  const changes = await analyzeStableKeyChanges(
    mono,
    sampleRate,
    duration,
    winner.name,
  );

  return {
    bpm: selectedBpm ?? 0,
    bpmConfidence: selectedBpmConfidence,
    bpmCandidates: combinedTempoCandidates,
    key: winner.name,
    camelot: camelotFor(winner),
    keyAgreement: Math.round((winner.topVotes / profileRuns.length) * 100),
    keyCandidates,
    keyChanges: changes,
    stereoCorrelation: correlation,
    tempoFamilyAgrees: supportingEstimates.length >= 2,
    tempoMethodAgreement,
    beatRegularity: rhythm.patternRegularity ?? 0,
    tempoStability: rhythm.tempoStability ?? 0,
    engine: "libsonare WASM 2.1.0 + three-method rhythm consensus",
  };
}

self.onmessage = async ({
  data: { l, r, sr },
}: {
  data: { l: Float32Array; r: Float32Array; sr: number };
}) => {
  try {
    let peak = 0;
    let total = 0;

    const hop = Math.max(1, Math.round(sr / 100));

    reportProgress("Preparing audio…");
    await yieldToWorker();

    // Measure raw sample peak and RMS without allocating extra buffers.
    for (let i = 0; i < l.length; i += hop) {
      let windowEnergy = 0;

      for (let j = i; j < Math.min(i + hop, l.length); j++) {
        peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
        windowEnergy += l[j] ** 2 + r[j] ** 2;
      }

      total += windowEnergy;
    }

    let analysis: Awaited<ReturnType<typeof analyzeWithSonare>> | undefined;
    let fallbackKey: ReturnType<typeof detectLegacyKey> | undefined;
    let fallbackBpm = 0;
    let fallbackBpmConfidence = 0;
    let engine = "libsonare WASM 2.1.0";

    try {
      reportProgress("Loading WASM analysis engine…");
      await initializeSonare();
      analysis = await analyzeWithSonare(l, r, sr);
    } catch (error) {
      console.warn("libsonare analysis failed; using the legacy fallback.", error);
      reportProgress("Primary analysis failed. Running fallback…");
      await yieldToWorker();
      engine = "Legacy DSP fallback";
      const legacyTempo = detectLegacyBpm(l, r, sr);
      fallbackBpm = legacyTempo.bpm;
      fallbackBpmConfidence = legacyTempo.confidence;
      fallbackKey = detectLegacyKey(l, r, sr);
    }

    reportProgress("Measuring loudness…");
    await yieldToWorker();
    const bpm =
      analysis?.bpm && analysis.bpm > 0 ? analysis.bpm : fallbackBpm;
    const bpmCandidates = analysis?.bpmCandidates ?? [];
    const keyName = analysis?.key || fallbackKey?.key || "";
    const camelot = analysis?.camelot || fallbackKey?.camelot || "";
    const keyAgreement = analysis?.keyAgreement ?? Math.round((fallbackKey?.confidence ?? 0) * 100);
    const keyCandidates = analysis?.keyCandidates || "—";
    const keyChanges = analysis?.keyChanges || fallbackKey?.changes || "—";
    const loudness = measureLoudness(l, r, sr);

    const fmt = (value: number, unit = " LUFS") =>
      Number.isFinite(value) ? num(value, 1) + unit : "—";

    const displayedBpm = bpm > 0 ? Math.round(bpm) : 0;
    const half = bpm > 0 ? Math.round(bpm / 2) : 0;
    const double = bpm > 0 ? Math.round(bpm * 2) : 0;
    const alternatives = bpmCandidates
      .slice(0, 4)
      .map((candidate) => num(candidate.bpm, 1))
      .join(" · ");

    self.postMessage({
      type: "result",
      result: {
        "Analyzer engine": engine,
        "Estimated BPM": displayedBpm ? displayedBpm + " BPM" : "—",
        "Pulse confidence": bpm
          ? fmt((analysis?.bpmConfidence ?? fallbackBpmConfidence) * 100, "%")
          : "—",
        "Half / double": displayedBpm ? half + " / " + double : "—",
        "BPM candidates": alternatives || "—",
        "Tempo method agreement": analysis
          ? fmt(analysis.tempoMethodAgreement, "%")
          : "Legacy fallback",
        "Beat regularity": analysis
          ? fmt(analysis.beatRegularity * 100, "%")
          : "—",
        "Tempo stability": analysis
          ? fmt(analysis.tempoStability * 100, "%")
          : "—",
        "Estimated key": keyName || "—",
        "Camelot key": camelot || "—",
        "Key model agreement": keyName ? keyAgreement + "%" : "—",
        "Key candidates": keyCandidates,
        "Key changes": keyChanges,
        "Stereo correlation": analysis
          ? num(analysis.stereoCorrelation, 2)
          : "—",
        "Sample peak": fmt(
          peak > 0 ? 20 * Math.log10(peak) : Number.NEGATIVE_INFINITY,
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
      },
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
