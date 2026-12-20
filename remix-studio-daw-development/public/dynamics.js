/* global AudioWorkletProcessor, registerProcessor, sampleRate */
class Dynamics extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.p = options.processorOptions;
    this.gain = [1, 1, 1];
    this.frames = 0;
    this.memory = [
      [0, 0],
      [0, 0],
    ];
    this.port.onmessage = (e) => {
      this.p = e.data;
    };
  }
  process([input], [output]) {
    const p = this.p;
    if (!p) return false;
    if (!input.length) return true;
    const db = (x) => 10 ** (x / 20),
      ceil = db(p.Ceiling),
      factor = db(p.Input - p.Threshold + p.Ceiling),
      rel = Math.exp(-1000 / (p.Release * sampleRate));
    let reduction = 1;
    for (let i = 0; i < output[0].length; i++) {
      const l = input[0][i],
        r = (input[1] || input[0])[i];
      if (p.Ceiling !== undefined) {
        const goal = Math.min(
          1,
          ceil / (factor * Math.max(Math.abs(l), Math.abs(r)) || 1e-10),
        );
        this.gain[0] = Math.min(goal, 1 + (this.gain[0] - 1) * rel);
        output[0][i] = l * factor * this.gain[0];
        output[1][i] = r * factor * this.gain[0];
        reduction = Math.min(reduction, this.gain[0]);
      } else if (p.Threshold !== undefined) {
        const over =
          20 * Math.log10(Math.max(1e-10, Math.abs(l), Math.abs(r))) -
          p.Threshold;
        const compressed =
          Math.abs(over) < p.Knee / 2
            ? (over + p.Knee / 2) ** 2 / (2 * p.Knee)
            : Math.max(0, over);
        const goal = db(-compressed * (1 - 1 / p.Ratio));
        this.gain[0] =
          goal +
          (this.gain[0] - goal) *
            Math.exp(
              -1000 /
                (Math.max(0.01, goal < this.gain[0] ? p.Attack : p.Release) *
                  sampleRate),
            );
        const g =
          this.gain[0] *
          db(
            p.Makeup +
              (p.Auto
                ? Math.min(12, -p.Threshold * (1 - 1 / p.Ratio) * 0.5)
                : 0),
          );
        output[0][i] = l * g;
        output[1][i] = r * g;
        reduction = Math.min(reduction, this.gain[0]);
      } else {
        // Complementary residual bands: low + (upper lowpass - low) + residual = input.
        let prevL = 0,
          prevR = 0,
          sumL = 0,
          sumR = 0;
        for (let j = 0; j < 3; j++) {
          const k =
              1 -
              Math.exp((-2 * Math.PI * (j === 0 ? 180 : 3200)) / sampleRate),
            m = this.memory[j];
          const a = j === 2 ? l : (m[0] += k * (l - m[0])),
            b = j === 2 ? r : (m[1] += k * (r - m[1]));
          const x = a - prevL,
            y = b - prevR;
          prevL = a;
          prevR = b;
          const key = ["Low", "Mid", "High"][j];
          const peak = Math.max(Math.abs(x), Math.abs(y), 1e-9),
            goal = Math.min(
              1,
              (db(p[key + " Threshold"]) / peak) ** (1 - 1 / p[key + " Ratio"]),
            );
          this.gain[j] =
            goal +
            (this.gain[j] - goal) *
              Math.exp(
                -1000 /
                  (p[key + (goal < this.gain[j] ? " Attack" : " Release")] *
                    sampleRate),
              );
          const g = this.gain[j] * db(p[key + " Gain"]);
          sumL += x * g;
          sumR += y * g;
          reduction = Math.min(reduction, this.gain[j]);
        }
        output[0][i] = sumL;
        output[1][i] = sumR;
      }
    }
    if (++this.frames % 20 === 0)
      this.port.postMessage(-20 * Math.log10(reduction));
    return true;
  }
}
registerProcessor("dynamics", Dynamics);
