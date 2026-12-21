
import { Band, Chain, Values, db, timing, clamp } from "./model";
import type Stretch from "@alexgorbatchev/signalsmith-stretch";

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

export function init(c: BaseAudioContext) {
  if (!loaded.has(c)) loaded.set(c, c.audioWorklet.addModule("/dynamics.js"));
  return loaded.get(c)!;
}

export async function stretch(b: AudioBuffer, p: Values) {
  if (p.Speed === 1 && !p.Pitch && !p.Cents) return b;

  if (b.length / p.Speed > 55e6)
    throw Error(
      "Stretch result exceeds local memory budget. Crop the clip or increase tempo.",
    );

  const c = new OfflineAudioContext(
    b.numberOfChannels,
    Math.ceil(b.length / p.Speed),
    b.sampleRate,
  );

  const factory = (window as unknown as { SignalsmithStretch: typeof Stretch })
    .SignalsmithStretch;

  if (!factory) throw Error("Stretch engine not loaded. Reload to retry.");

  const n = await factory(c, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [b.numberOfChannels],
  });

  n.connect(c.destination);

  if (p.Economy) await n.configure({ preset: "cheaper" });

  await n.addBuffers(
    Array.from({ length: b.numberOfChannels }, (_, i) =>
      b.getChannelData(i).slice(),
    ),
  );

  await n.schedule({
    active: true,
    input: 0,
    output: 0,
    rate: p.Speed,
    semitones: p.Pitch + p.Cents / 100,
    formantCompensation: !!p.Formants,
  });

  try {
    return await c.startRendering();
  } finally {
    n.disconnect();
    n.port.close();
  }
}

export function bandValues(b: Band, sr: number) {
  return {
    frequency: clamp(b.freq, 20, sr * 0.499),
    gain: b.gain,
    Q: ["lowpass", "highpass"].includes(b.type)
      ? 20 * Math.log10(b.q)
      : b.q,
    type: b.type,
  };
}

export const structure = (s: Chain) =>
  JSON.stringify([
    s.bypass,
    s.ab,
    s.bands.map((b) => [b.on, b.type]),
    ...[s.rack, s.master].map((list) => list.map((f) => [f.name, f.on])),
  ]);

export class Graph {
  input: GainNode;
  output: GainNode;
  updates: ((s: Chain) => void)[] = [];
  cleanup: (() => void)[] = [];
  filters: BiquadFilterNode[] = [];
  reductions: Record<string, () => number> = {};
  fresh = true;
  immediate = false;

  constructor(c: BaseAudioContext, s: Chain) {
    this.input = new GainNode(c, {
      channelCount: 2,
      channelCountMode: "explicit",
    });

    let last: AudioNode = this.input;

    const set = (a: AudioParam, v: number) => {
      if (this.fresh || this.immediate || c instanceof OfflineAudioContext) {
        a.cancelScheduledValues(c.currentTime);
        a.value = v;
      } else a.setTargetAtTime(v, c.currentTime, 0.009);
    };

    const add = <T extends AudioNode>(node: T) => {
      last.connect(node);
      last = node;
      return node;
    };

    if (!s.bypass)
      s.bands.forEach((b, i) => {
        if (!b.on) return;

        const n = add(new BiquadFilterNode(c, bandValues(b, c.sampleRate)));
        this.filters[i] = n;

        this.updates.push((next) => {
          const v = bandValues(next.bands[i], c.sampleRate);
          set(n.frequency, v.frequency);
          set(n.gain, v.gain);
          set(n.Q, v.Q);
        });
      });

    for (const group of ["rack", "master"] as const) {
      if (group === "master" ? s.ab : s.bypass) continue;

      s[group].forEach(({ name, on, p }, index) => {
        if (!on || name === "Speed & Pitch") return;

        const bind = (fn: (v: Values) => void) => {
          let prev = "";

          this.updates.push((next) => {
            const v = next[group][index].p;
            const key = JSON.stringify(v);

            if (key !== prev) {
              fn(v);
              prev = key;
            }
          });
        };

        const before = last;

        const filter = (type: BiquadFilterType, frequency: number) =>
          add(
            new BiquadFilterNode(c, {
              type,
              frequency: Math.min(c.sampleRate * 0.49, frequency),
            }),
          );

        switch (name) {
          case "Bass Boost": {
            const sub = filter("lowshelf", 55),
              boost = filter("peaking", 100);

            const sum = c.createGain(),
              bass = new BiquadFilterNode(c, {
                type: "lowpass",
                frequency: 150,
              }),
              sat = c.createWaveShaper(),
              warm = c.createGain();

            sat.curve = Float32Array.from({ length: 8193 }, (_, i) => {
              const x = i / 4096 - 1;
              return Math.tanh(3 * x) - x;
            });

            sat.oversample = "2x";
            boost.connect(bass).connect(sat).connect(warm).connect(sum);
            boost.connect(sum);
            last = sum;

            bind((v) => {
              set(sub.gain, v.Sub);
              set(boost.frequency, v.Freq);
              set(boost.Q, v.Q);
              set(boost.gain, v.Boost);
              set(warm.gain, v.Warmth / 200);
            });

            break;
          }

          case "Master EQ": {
            const a = filter("lowshelf", 130),
              b = filter("peaking", 2500),
              d = filter("highshelf", 8500);

            bind((v) => {
              set(a.gain, v.Low);
              set(b.gain, v.Presence);
              set(d.gain, v.High);
            });

            break;
          }

          case "Filter": {
            const a = filter("highpass", 30),
              b = filter("lowpass", 12000);

            bind((v) => {
              set(a.frequency, v.LowCut);
              set(b.frequency, Math.min(v.HighCut, c.sampleRate * 0.49));
            });

            break;
          }

          case "Compressor":
          case "Limiter":
          case "Multiband": {
            const n = add(
              new AudioWorkletNode(c, "dynamics", {
                outputChannelCount: [2],
                processorOptions: p,
              }),
            );

            let reduction = 0;
            n.port.onmessage = (e) => (reduction = e.data);

            this.reductions[group + name] = () => reduction;
            bind((v) => n.port.postMessage(v));

            this.cleanup.push(() => {
              n.port.postMessage(null);
              n.port.close();
              n.disconnect();
            });

            break;
          }

          case "Saturation": {
            const drive = add(c.createGain()),
              n = add(c.createWaveShaper()),
              tone = filter("lowpass", 12000),
              out = add(c.createGain());

            let style = -1;

            bind((v) => {
              set(drive.gain, db(v.Drive));

              if (style !== v.Character) {
                style = v.Character;

                n.curve = Float32Array.from({ length: 8193 }, (_, i) => {
                  const x = i / 4096 - 1;

                  return style === 1
                    ? Math.sin((x * Math.PI) / 2)
                    : style === 2
                      ? Math.tanh(1.6 * x + 0.15) - Math.tanh(0.15)
                      : Math.tanh(2 * x);
                });
              }

              set(tone.frequency, Math.min(v.Tone, c.sampleRate * 0.49));

              n.oversample =
                v.Oversample === 2 ? "4x" : v.Oversample ? "2x" : "none";

              set(out.gain, db(v.Output));
            });

            break;
          }

          case "Clipper": {
            // Main clipping stage with adjustable drive and ceiling.
            const shaper = add(c.createWaveShaper());

            // Final sample-peak guard after the oversampled stage.
            const guard = add(c.createWaveShaper());

            let curveKey = "";

            bind((v) => {
              const driveDb = clamp(
                Number.isFinite(v.Drive) ? v.Drive : 6,
                0,
                30,
              );

              const ceilingDb = clamp(
                Number.isFinite(v.Ceiling) ? v.Ceiling : -1,
                -18,
                0,
              );

              const driveLinear = db(driveDb);
              const ceilingLinear = db(ceilingDb);

              const key = `${driveDb}:${ceilingDb}`;

              // Rebuild curves only when Drive or Ceiling changes.
              if (key !== curveKey) {
                const size = 8193;
                const shapeCurve = new Float32Array(size);
                const guardCurve = new Float32Array(size);

                for (let i = 0; i < size; i++) {
                  const x = (i / (size - 1)) * 2 - 1;

                  // Drive pushes the signal into the clipping threshold.
                  shapeCurve[i] = clamp(
                    x * driveLinear,
                    -ceilingLinear,
                    ceilingLinear,
                  );

                  // The final guard prevents output samples exceeding Ceiling.
                  guardCurve[i] = clamp(
                    x,
                    -ceilingLinear,
                    ceilingLinear,
                  );
                }

                shaper.curve = shapeCurve;
                guard.curve = guardCurve;

                curveKey = key;
              }

              const oversample = Math.round(
                clamp(
                  Number.isFinite(v.Oversample) ? v.Oversample : 1,
                  0,
                  2,
                ),
              );

              shaper.oversample =
                oversample === 2
                  ? "4x"
                  : oversample === 1
                    ? "2x"
                    : "none";

              // The guard works at the final output sample rate.
              guard.oversample = "none";
            });

            break;
          }

          case "Stereo": {
            const split = add(c.createChannelSplitter(2)),
              merge = c.createChannelMerger(2);

            for (let i = 0; i < 2; i++)
              for (let j = 0; j < 2; j++) {
                const g = c.createGain();

                split.connect(g, i);
                g.connect(merge, 0, j);

                bind((v) =>
                  set(
                    g.gain,
                    (db(v.Mid) +
                      (v.Mono ? 0 : v.Width / 100) * (i === j ? 1 : -1)) *
                      0.5 *
                      db(j ? v.Right : v.Left) *
                      (1 - Math.max(0, ((j ? -1 : 1) * v.Balance) / 100)),
                  ),
                );
              }

            last = merge;
            break;
          }

          case "Reverb": {
            const pre = add(c.createDelay()),
              conv = add(c.createConvolver()),
              damp = filter("lowpass", 8000);

            let key = "";
            let timer = 0;

            this.cleanup.push(() => clearTimeout(timer));

            bind((v) => {
              set(pre.delayTime, v.PreDelay / 1000);
              set(damp.frequency, Math.min(v.Damping, c.sampleRate * 0.49));

              const k = [v.Decay, v.Width, v.Size].join();
              if (k === key) return;

              key = k;

              const impulse = () => {
                let seed = 42;

                const noise = () =>
                  (seed = Math.imul(seed, 16807) >>> 0) / 2147483648 - 1;

                const ir = c.createBuffer(
                    2,
                    Math.ceil(c.sampleRate * v.Decay),
                    c.sampleRate,
                  ),
                  l = ir.getChannelData(0),
                  r = ir.getChannelData(1);

                for (let i = 0; i < ir.length; i++) {
                  const decay =
                    Math.exp((-6 * i) / ir.length) *
                    (noise() < v.Size / 50 - 1 ? 1 : 0.05);

                  l[i] = noise() * decay;

                  r[i] =
                    l[i] * (1 - v.Width / 100) +
                    (noise() * decay * v.Width) / 100;
                }

                conv.buffer = ir;
              };

              clearTimeout(timer);

              if (this.fresh) impulse();
              else timer = window.setTimeout(impulse, 100);
            });

            break;
          }

          case "Delay": {
            const delay = add(c.createDelay(2)),
              hp = filter("highpass", 80),
              lp = filter("lowpass", 10000),
              fb = c.createGain(),
              split = c.createChannelSplitter(2),
              merge = c.createChannelMerger(2);

            const lr = c.createChannelSplitter(2),
              stereo = c.createChannelMerger(2),
              offset = c.createDelay();

            lp.connect(lr);
            lr.connect(stereo, 0, 0);
            lr.connect(offset, 1);
            offset.connect(stereo, 0, 1);

            last = stereo;
            stereo.connect(fb).connect(split);

            this.cleanup.push(() => fb.disconnect());

            let ping = -1;

            bind((v) => {
              set(delay.delayTime, v.Time / 1000);
              set(offset.delayTime, v.Offset / 1000);
              set(fb.gain, v.Feedback / 100);
              set(hp.frequency, v.HighPass);
              set(lp.frequency, Math.min(v.LowPass, c.sampleRate * 0.49));

              if (ping !== v.PingPong) {
                ping = v.PingPong;

                split.disconnect();
                merge.disconnect();

                split.connect(merge, 0, ping);
                split.connect(merge, 1, 1 - ping);
                merge.connect(delay);
              }
            });

            break;
          }

          default: {
            const oscillator = c.createOscillator(),
              depth = c.createGain();

            oscillator.connect(depth);
            oscillator.start();

            this.cleanup.push(() => oscillator.stop());

            if (name === "Phaser") {
              for (let i = 0; i < 6; i++)
                depth.connect(filter("allpass", 1000 + i * 120).frequency);
            } else {
              const delay = add(c.createDelay()),
                fb = c.createGain();

              depth.connect(delay.delayTime);
              delay.connect(fb).connect(delay);

              this.cleanup.push(() => fb.disconnect());

              bind((v) => {
                set(delay.delayTime, v.Delay / 1000);
                set(fb.gain, v.Feedback / 100);
              });
            }

            bind((v) => {
              set(oscillator.frequency, v.Rate);
              set(depth.gain, v.Depth / (name === "Phaser" ? 1 : 1000));
            });
          }
        }

        if ("Mix" in p) {
          const dry = c.createGain(),
            wet = c.createGain(),
            sum = c.createGain();

          before.connect(dry).connect(sum);
          last.connect(wet).connect(sum);
          last = sum;

          bind((v) => {
            set(dry.gain, 1 - v.Mix / 100);
            set(wet.gain, v.Mix / 100);
          });
        }
      });
    }

    this.output = add(c.createGain());

    this.updates.push((next) => set(this.output.gain, db(next.level)));

    this.update(s);
    this.fresh = false;
  }

  update(s: Chain, immediate = false) {
    this.immediate = immediate;
    this.updates.forEach((fn) => fn(s));
    this.immediate = false;
  }

  dispose() {
    this.input.disconnect();
    this.output.disconnect();
    this.cleanup.forEach((f) => f());
  }
}

export async function render(buffer: AudioBuffer, s: Chain, rate: number) {
  if ((buffer.duration * rate) / timing(s).Speed > 55e6)
    throw Error(
      "This render would exceed the local memory budget. Shorten the clip or choose a lower sample rate.",
    );

  const b = await stretch(buffer, timing(s));

  let tail = 0;

  if (!s.bypass)
    for (const { name, p, on } of s.rack)
      if (on && p.Mix)
        tail +=
          name === "Reverb"
            ? p.Decay + p.PreDelay / 1000
            : name === "Delay"
              ? Math.min(
                  20,
                  ((p.Time + p.Offset) / 1000) *
                    (1 + Math.ceil(-6 / Math.log(p.Feedback / 100))),
                )
              : 0;

  const c = new OfflineAudioContext(
    2,
    Math.ceil((b.duration + tail) * rate),
    rate,
  );

  if (
    [...(s.ab ? [] : s.master), ...(s.bypass ? [] : s.rack)].some(
      (f) => f.on && ["Compressor", "Limiter", "Multiband"].includes(f.name),
    )
  )
    await init(c);

  const graph = new Graph(c, s),
    source = new AudioBufferSourceNode(c, { buffer: b });

  source.connect(graph.input);
  graph.output.connect(c.destination);
  source.start();

  try {
    return await c.startRendering();
  } finally {
    graph.dispose();
  }
}
