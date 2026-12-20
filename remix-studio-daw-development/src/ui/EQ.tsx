import { useRef, useState, useEffect, useMemo } from "react";
import { Band, flat, num, clamp } from "@/audio/model";
import { bandValues } from "@/audio/graph";
import { Numeric, Dial } from "./Controls";
const types = {
  peaking: "Bell",
  lowshelf: "Low Shelf",
  highshelf: "High Shelf",
  highpass: "High Pass / Low Cut",
  lowpass: "Low Pass / High Cut",
  notch: "Notch",
  bandpass: "Band Pass",
};
export default function EQ({
  bands,
  change,
  ctx,
  disabled,
}: {
  bands: Band[];
  change: (b: Band[]) => void;
  ctx?: AudioContext;
  disabled: boolean;
}) {
  const [i, select] = useState(0),
    band = bands[i],
    max = Math.min(20000, (ctx?.sampleRate || 48000) * 0.499),
    span = Math.log(max / 20),
    ref = useRef<HTMLDivElement>(null),
    end = useRef<() => void>(() => {});
  useEffect(() => () => end.current(), []);
  const curve = useMemo(() => {
    const f = Float32Array.from(
        { length: 501 },
        (_, j) => 20 * Math.exp((span * j) / 500),
      ),
      gain = new Float32Array(501),
      mag = new Float32Array(501),
      phase = new Float32Array(501);
    if (ctx)
      for (const b of bands) {
        if (!b.on) continue;
        const n = new BiquadFilterNode(ctx, bandValues(b, ctx.sampleRate));
        n.getFrequencyResponse(f, mag, phase);
        gain.forEach(
          (x, j) => (gain[j] = x + 20 * Math.log10(Math.max(1e-8, mag[j]))),
        );
      }
    return Array.from(gain, (g, j) => `${j * 2},${90 - g * 5}`).join(" ");
  }, [bands, ctx, span]);
  const patch = (p: Partial<Band>, idx = i) =>
    change(bands.map((b, j) => (j === idx ? { ...b, ...p } : b)));
  return (
    <fieldset disabled={disabled} className="eq">
      <p>
        Drag a point for Hz and gain · Hold left click + scroll ↑ / ↓ to adjust
        Q · Shift for fine control
      </p>
      <div className="plot" ref={ref}>
        <svg viewBox="0 0 1000 180" preserveAspectRatio="none">
          <polyline
            fill="none"
            stroke="var(--lime)"
            strokeWidth="2"
            points={curve}
          />
        </svg>
        {[20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
          .filter((f) => f <= max)
          .map((f) => (
            <small
              key={f}
              style={{ left: (Math.log(f / 20) / span) * 100 + "%" }}
            >
              {f >= 1000 ? f / 1000 + "k" : f}
            </small>
          ))}
        {bands.map((b, j) => (
          <button
            key={j}
            data-band={j}
            className={(i === j ? "chosen " : "") + (b.on ? "" : "off")}
            style={{
              left: clamp((Math.log(b.freq / 20) / span) * 100, 0, 100) + "%",
              top: ((18 - b.gain) / 36) * 100 + "%",
            }}
            title={`Band ${j + 1} · ${num(b.freq)} Hz · ${b.gain} dB · Q ${b.q}`}
            onDoubleClick={() => patch(flat()[j], j)}
            onPointerDown={(e) => {
              if (disabled || e.button !== 0) return;
              end.current();
              select(j);
              const el = e.currentTarget,
                id = e.pointerId,
                rect = ref.current!.getBoundingClientRect();
              el.setPointerCapture(id);
              let current = b,
                locked = false;
              const x = e.clientX,
                y = e.clientY;
              function apply(next: Band) {
                current = next;
                patch(next, j);
              }
              function move(ev: PointerEvent) {
                if (ev.pointerId !== id || locked || !(ev.buttons & 1)) return;
                const fine = ev.shiftKey ? 0.1 : 1;
                apply({
                  ...current,
                  freq: clamp(
                    num(
                      b.freq *
                        Math.exp(((ev.clientX - x) / rect.width) * span * fine),
                      1,
                    ),
                    20,
                    max,
                  ),
                  gain: clamp(
                    num(
                      b.gain + ((y - ev.clientY) / rect.height) * 36 * fine,
                      1,
                    ),
                    -18,
                    18,
                  ),
                });
              }
              function wheel(ev: WheelEvent) {
                if (!ev.deltaY) return;
                ev.preventDefault();
                ev.stopPropagation();
                locked = true;
                apply({
                  ...current,
                  q: clamp(
                    num(
                      current.q *
                        Math.exp(
                          -Math.sign(ev.deltaY) * (ev.shiftKey ? 0.02 : 0.12),
                        ),
                      3,
                    ),
                    0.1,
                    20,
                  ),
                });
              }
              function release() {
                window.removeEventListener("wheel", wheel, true);
                window.removeEventListener("blur", release);
                el.removeEventListener("pointermove", move);
                for (const type of [
                  "lostpointercapture",
                  "pointerup",
                  "pointercancel",
                ])
                  el.removeEventListener(type, release);
                if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
                end.current = () => {};
              }
              end.current = release;
              el.addEventListener("pointermove", move);
              for (const type of [
                "lostpointercapture",
                "pointerup",
                "pointercancel",
              ])
                el.addEventListener(type, release);
              window.addEventListener("blur", release);
              window.addEventListener("wheel", wheel, {
                passive: false,
                capture: true,
              });
            }}
          >
            {j + 1}
          </button>
        ))}
      </div>
      <div className="line wrap">
        <select
          aria-label="Selected band"
          value={i}
          onChange={(e) => select(+e.target.value)}
        >
          {bands.map((_, j) => (
            <option key={j} value={j}>
              Band {j + 1}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => patch({ on: !band.on })}>
          {band.on ? "Bypass" : "Enable"}
        </button>
        <select
          value={band.type}
          aria-label="Filter type"
          onChange={(e) => patch({ type: e.target.value as BiquadFilterType })}
        >
          {Object.entries(types).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {(["freq", "gain", "q"] as const).map((key, k) => (
          <label key={key}>
            {["Hz", "dB", "Q"][k]}{" "}
            <Numeric
              label={key}
              value={band[key]}
              change={(v) => patch({ [key]: v })}
              min={[20, -18, 0.1][k]}
              max={[max, 18, 20][k]}
              step={[1, 0.1, 0.001][k]}
            />
          </label>
        ))}
        <Dial
          label="Q"
          value={band.q}
          range={[1, 0.1, 20, "", 0.001]}
          log
          change={(q) => patch({ q })}
          disabled={disabled}
        />
        <button className="btn" onClick={() => patch(flat()[i])}>
          Reset
        </button>
      </div>
    </fieldset>
  );
}
