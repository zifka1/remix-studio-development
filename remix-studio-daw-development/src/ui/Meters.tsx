import { useEffect, useRef, useState } from "react";
import {
  PanelRightClose,
  AudioLines,
  ChartNoAxesColumn,
  FileAudio,
  Info,
} from "lucide-react";
import { Engine } from "@/audio/engine";
import { Project, clamp, time } from "@/audio/model";
import { Icon, Numeric } from "./Controls";
import { Update } from "./Editor";
export type Results = Record<string, string>;
export function Rows({ values }: { values: Results }) {
  return Object.entries(values).map(([name, value]) => (
    <div className="row" key={name}>
      <span>{name}</span>
      <b>{value || "—"}</b>
    </div>
  ));
}
export function Inspector({
  e,
  b,
  p,
  results,
  update,
  close,
  resize,
}: {
  e: Engine;
  b?: AudioBuffer;
  p: Project;
  results: Results;
  update: Update;
  close: () => void;
  resize: (x: number) => void;
}) {
  const [meters, set] = useState([-Infinity, -Infinity]),
    level = p.chain.level;
  useEffect(() => {
    if (!b) return;
    const a = new Float32Array(4096);
    const id = setInterval(() => {
      set(
        e.meters.map((n) => {
          n.getFloatTimeDomainData(a);
          return (
            20 * Math.log10(a.reduce((max, x) => Math.max(max, Math.abs(x)), 0))
          );
        }),
      );
    }, 70);
    return () => clearInterval(id);
  }, [b, e]);
  const gain = (v: number) =>
    update({ chain: { ...p.chain, level: v } }, "Master output");
  return (
    <aside className="inspector">
      <div
        className="resizer"
        onPointerDown={(ev) => ev.currentTarget.setPointerCapture(ev.pointerId)}
        onPointerMove={(ev) => {
          if (ev.currentTarget.hasPointerCapture(ev.pointerId))
            resize(clamp(window.innerWidth - ev.clientX, 215, 400));
        }}
      />
      <div className="panelhead">
        <Info />
        <strong>Inspector</strong>
        <div className="push" />
        <Icon title="Hide inspector" onClick={close}>
          <PanelRightClose />
        </Icon>
      </div>
      <div className="track">
        <h4>Track information</h4>
        <div className="file">
          <FileAudio />
          {p.file || "No audio loaded"}
        </div>
        <Rows
          values={{
            Format: p.file.split(".").pop()?.toUpperCase() || "",
            Duration: b ? time(b.duration / e.speed) : "",
            "Sample rate": b
              ? b.sampleRate.toLocaleString("en-US") + " Hz"
              : "",
            Channels: b ? (b.numberOfChannels === 1 ? "Mono" : "Stereo") : "",
            Tempo: results["Estimated BPM"],
            Key: results["Estimated key"],
          }}
        />
      </div>
      <div className="output">
        <div className="line">
          <ChartNoAxesColumn />
          <strong>Master Output</strong>
          <div className="push" />
          <span>dB</span>
        </div>
        <div className="meter">
          <div className="scale">
            {[0, -6, -12, -18, -24, -30, -36, -42, -48, -54, -60].map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
          {["L", "R"].map((x, i) => (
            <div className="channel" key={x}>
              <div className="led">
                <i
                  style={{
                    clipPath: `inset(${b ? clamp((-meters[i] * 100) / 60, 0, 100) : 100}% 0 0)`,
                    height: "100%",
                  }}
                />
              </div>
              <small>{x}</small>
            </div>
          ))}
          <div className="fader">
            <input
              aria-label="Master gain"
              disabled={!b}
              type="range"
              min={-60}
              max={6}
              step={0.1}
              value={level}
              onChange={(ev) => gain(+ev.target.value)}
              onDoubleClick={() => gain(0)}
            />
          </div>
        </div>
        <fieldset disabled={!b} className="line readout">
          <span>
            Peak{" "}
            <b className={Math.max(...meters) >= 0 ? "clip" : ""}>
              {b && Number.isFinite(Math.max(...meters))
                ? Math.max(...meters).toFixed(1)
                : "−∞"}
            </b>
          </span>
          <label>
            <Numeric
              label="Gain dB"
              min={-60}
              max={6}
              step={0.1}
              value={level}
              change={gain}
            />{" "}
            dB
          </label>
        </fieldset>
      </div>
      {b && (
        <div className="track">
          <h4>Signal chain</h4>
          <AudioLines /> {e.speed}× ·{" "}
          {[
            ...(p.chain.bypass ? [] : p.chain.rack),
            ...(p.chain.ab ? [] : p.chain.master),
          ]
            .filter((f) => f.on)
            .map((f) => f.name)
            .join(" → ") || "Dry"}
        </div>
      )}
    </aside>
  );
}
export function Spectrum({ e }: { e: Engine }) {
  const canvas = useRef<HTMLCanvasElement>(null),
    [freeze, set] = useState(false),
    [smooth, smoothing] = useState(0.8),
    [corr, phase] = useState("—");
  useEffect(() => {
    if (freeze || !e.ctx) return;
    const c = canvas.current!.getContext("2d")!,
      data = new Uint8Array(2048),
      right = new Uint8Array(2048),
      hold = new Float32Array(160),
      l = new Float32Array(4096),
      r = l.slice(),
      sr = e.ctx.sampleRate;
    const id = setInterval(() => {
      const [a, b] = e.meters;
      if (!a) return;
      a.smoothingTimeConstant = b.smoothingTimeConstant = smooth;
      a.getByteFrequencyData(data);
      b.getByteFrequencyData(right);
      a.getFloatTimeDomainData(l);
      b.getFloatTimeDomainData(r);
      let x = 0,
        y = 0,
        z = 0;
      for (let j = 0; j < 4096; j++) {
        x += l[j] * r[j];
        y += l[j] * l[j];
        z += r[j] * r[j];
      }
      phase(y * z ? (x / Math.sqrt(y * z)).toFixed(2) : "—");
      c.clearRect(0, 0, 800, 180);
      for (let i = 0; i < 160; i++) {
        const k = Math.round((20 * 1000 ** (i / 160) * 4096) / sr),
          v = (Math.max(data[k], right[k]) || 0) * 0.68;
        hold[i] = Math.max(hold[i] - 0.45, v);
        c.fillStyle = "#b0f55c";
        c.fillRect(i * 5, 180 - v, 4, v);
        c.fillStyle = "#ab93ff";
        if (hold[i] > 0) c.fillRect(i * 5, 180 - hold[i], 4, 2);
      }
    }, 48);
    return () => clearInterval(id);
  }, [freeze, smooth, e]);
  return (
    <>
      <canvas width={800} height={180} ref={canvas} className="spectrum" />
      <div className="line between">
        {["20 Hz", "100", "500", "2k", "10k", "20k"].map((x) => (
          <small key={x}>{x}</small>
        ))}
      </div>
      <div className="line wrap">
        <button className="btn" onClick={() => set(!freeze)}>
          {freeze ? "Resume" : "Freeze"}
        </button>
        Smoothing
        <input
          aria-label="Smoothing"
          type="range"
          value={smooth}
          min={0}
          max={0.99}
          step={0.01}
          onChange={(ev) => smoothing(+ev.target.value)}
        />{" "}
        Phase correlation {corr}
      </div>
    </>
  );
}
