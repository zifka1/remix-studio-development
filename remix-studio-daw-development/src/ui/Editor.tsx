
import { useState, useRef, useEffect, useMemo } from "react";
import {
  AudioLines,
  ZoomIn,
  ZoomOut,
  Maximize,
  Minimize,
  Upload,
  SkipBack,
  SkipForward,
  Square,
  Play,
  Pause,
  Repeat2,
  Volume2,
  VolumeX,
  ScanLine,
  Flag,
  MousePointer2,
  FolderOpen,
} from "lucide-react";
import { Project, time, clamp } from "@/audio/model";
import { Engine } from "@/audio/engine";
import { Icon } from "./Controls";

export type Update = (patch: Partial<Project>, label: string) => void;

export function Transport({
  engine: e,
  disabled,
  redraw,
}: {
  engine: Engine;
  disabled: boolean;
  redraw: () => void;
}) {
  const [t, set] = useState(0),
    [vol, volume] = useState(e.volume);

  useEffect(() => {
    const id = setInterval(() => set(e.elapsed()), 32);
    return () => clearInterval(id);
  }, [e]);

  const adjust = (v: number) => {
    volume(v);
    e.setVolume(v);
  };

  return (
    <div className="transport">
      <div className="clock">
        <b>{time(t)}</b>
        <span> / </span>
        {time(e.raw ? e.raw.duration / e.speed : 0)}
      </div>

      <fieldset disabled={disabled} className="line">
        <Icon title="Beginning" onClick={() => e.seek(0)}>
          <SkipBack fill="currentColor" />
        </Icon>

        <Icon
          title="Stop"
          onClick={() => {
            e.pause();
            e.seek(0);
            redraw();
          }}
        >
          <Square fill="currentColor" />
        </Icon>

        <button
          aria-label={e.playing ? "Pause" : "Play"}
          title="Play / pause (Space)"
          className="play"
          onClick={() => {
            if (e.playing) e.pause();
            else e.play();
            redraw();
          }}
        >
          {e.playing ? (
            <Pause fill="currentColor" />
          ) : (
            <Play fill="currentColor" />
          )}
        </button>

        <Icon
          title="End"
          onClick={() => {
            e.pause();
            e.seek(e.raw?.duration || 0);
            redraw();
          }}
        >
          <SkipForward fill="currentColor" />
        </Icon>

        <Icon
          title="Loop"
          active={e.loop}
          onClick={() => {
            e.setLoop(!e.loop);
            redraw();
          }}
        >
          <Repeat2 />
        </Icon>
      </fieldset>

      <div className="volume line">
        <Icon title="Mute monitor" onClick={() => adjust(vol ? 0 : 0.8)}>
          {vol ? <Volume2 /> : <VolumeX />}
        </Icon>

        <input
          type="range"
          aria-label="Monitor volume"
          min={0}
          max={1}
          step={0.01}
          value={vol}
          onChange={(ev) => adjust(+ev.target.value)}
          style={{
            background: `linear-gradient(to right,#a5abb5 ${100 * vol}%,#31343a 0)`,
          }}
        />
      </div>
    </div>
  );
}

function peaks(b: AudioBuffer) {
  return Array.from({ length: b.numberOfChannels }, (_, ch) => {
    const data = b.getChannelData(ch),
      p = new Float32Array(Math.ceil(data.length / 64) * 2);

    for (let i = 0; i < data.length; i++) {
      const j = (i >> 6) * 2;
      p[j] = Math.min(p[j], data[i]);
      p[j + 1] = Math.max(p[j + 1], data[i]);
    }

    return p;
  });
}

function Overview({
  data,
  zoom,
  scroll,
  move,
  color,
}: {
  data: Float32Array[];
  zoom: number;
  scroll: number;
  move: (v: number) => void;
  color: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext("2d")!,
      samples = data[0];

    ctx.fillStyle = color;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (let x = 0; x < canvas.width; x++) {
      let hi = 0;

      for (
        let j = Math.floor((x * samples.length) / canvas.width);
        j < ((x + 1) * samples.length) / canvas.width;
        j++
      ) {
        hi = Math.max(hi, Math.abs(samples[j]));
      }

      ctx.fillRect(x, 24 - 24 * hi, 1, 48 * hi);
    }
  }, [color, data]);

  function point(ev: React.PointerEvent) {
    const box = ev.currentTarget.getBoundingClientRect();

    move(
      clamp(
        ((ev.clientX - box.left) / box.width - 0.5 / zoom) /
          (1 - 1 / zoom),
        0,
        1,
      ),
    );
  }

  return (
    <div
      className="overview"
      onPointerDown={(ev) => {
        ev.currentTarget.setPointerCapture(ev.pointerId);
        point(ev);
      }}
      onPointerMove={(ev) => {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) point(ev);
      }}
    >
      <canvas ref={ref} width={1500} height={48} />

      <div
        style={{
          left: scroll * (1 - 1 / zoom) * 100 + "%",
          width: 100 / zoom + "%",
        }}
      />

      <input
        aria-label="Horizontal scroll"
        type="range"
        min={0}
        max={1}
        step={0.001}
        value={scroll}
        onChange={(ev) => move(+ev.target.value)}
      />
    </div>
  );
}

export function Wave({
  b,
  p,
  e,
  update,
  zoom,
  setZoom,
  color,
  tools,
}: {
  b: AudioBuffer;
  p: Project;
  e: Engine;
  update: Update;
  zoom: number;
  setZoom: (z: number) => void;
  color: string;
  tools: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    cursor = useRef<HTMLDivElement>(null),
    [scroll, setScroll] = useState(0),
    [size, setSize] = useState(0),
    start = useRef(0),
    data = useMemo(() => peaks(b), [b]);

  const d = b.duration,
    view = d / zoom,
    left = scroll * (d - view),
    [a, h] = p.selection;

  useEffect(() => {
    const el = canvas.current!,
      r = new ResizeObserver(() => setSize((x) => x + 1));

    r.observe(el);

    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();

      if (ev.shiftKey)
        setScroll((s) =>
          clamp(s + Math.sign(ev.deltaY) * 0.05, 0, 1),
        );
      else setZoom(clamp(zoom * (ev.deltaY < 0 ? 2 : 0.5), 1, 128));
    };

    el.addEventListener("wheel", wheel, { passive: false });

    let id = 0;

    function frame() {
      if (cursor.current)
        cursor.current.style.left =
          ((e.position() - left) / view) * 100 + "%";

      id = requestAnimationFrame(frame);
    }

    frame();

    return () => {
      cancelAnimationFrame(id);
      r.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [e, left, view, setZoom, zoom]);

  useEffect(() => {
    const el = canvas.current!,
      ctx = el.getContext("2d")!,
      w = (el.width = el.clientWidth * 2),
      h = (el.height = el.clientHeight * 2);

    ctx.font = "20px monospace";
    ctx.fillStyle = "#90969f";

    const n = Math.max(2, Math.floor(w / 170));

    for (let i = 0; i < n; i++) {
      ctx.fillText(
        time((left + (view * i) / n) / e.speed),
        (i * w) / n + 5,
        30,
      );
    }

    ctx.fillStyle = color;

    const step = ((view / w) * b.sampleRate) / 64,
      offset = (left * b.sampleRate) / 64;

    data.forEach((arr, j) => {
      const amp = ((h - 55) / data.length) * 0.46,
        mid = 50 + ((j + 0.5) * (h - 55)) / data.length;

      for (let x = 0; x < w; x++) {
        let lo = 0,
          hi = 0;

        for (
          let k = Math.floor(offset + x * step);
          k < offset + (x + 1) * step && k * 2 < arr.length;
          k++
        ) {
          lo = Math.min(lo, arr[k * 2]);
          hi = Math.max(hi, arr[k * 2 + 1]);
        }

        ctx.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
      }
    });
  }, [b, color, data, e, e.speed, left, size, view]);

  const at = (ev: React.PointerEvent<HTMLCanvasElement>) =>
    left +
    view *
      clamp(
        (ev.clientX - ev.currentTarget.getBoundingClientRect().left) /
          ev.currentTarget.clientWidth,
        0,
        1,
      );

  return (
    <div className="wave">
      <div className="wavebox">
        <canvas
          ref={canvas}
          onPointerDown={(ev) => {
            start.current = at(ev);
            ev.currentTarget.setPointerCapture(ev.pointerId);
            e.seek(start.current);
          }}
          onPointerMove={(ev) => {
            if (ev.currentTarget.hasPointerCapture(ev.pointerId))
              update(
                {
                  selection: [start.current, at(ev)].sort((x, y) => x - y),
                },
                "Selection",
              );
          }}
          onPointerUp={(ev) => {
            const x = at(ev);

            if (Math.abs(start.current - x) < view * 0.004) {
              update({ selection: [] }, "Selection");
              e.seek(x);
            } else {
              update(
                {
                  selection: [start.current, x].sort((x, y) => x - y),
                },
                "Selection",
              );
              e.seek(Math.min(start.current, x));
            }
          }}
        />

        {h > a && (
          <div
            className="selection"
            style={{
              left: ((a - left) / view) * 100 + "%",
              width: ((h - a) / view) * 100 + "%",
            }}
          />
        )}

        {p.marks.map((m, i) => (
          <span
            className="mark"
            key={i}
            style={{ left: ((m.at - left) / view) * 100 + "%" }}
          >
            {m.name}
          </span>
        ))}

        <div ref={cursor} className="cursor" />
      </div>

      {zoom > 1 && (
        <Overview
          data={data}
          color={color}
          zoom={zoom}
          scroll={scroll}
          move={setScroll}
        />
      )}

      <div className="line selectionText">
        <MousePointer2 />

        {h > a
          ? `${time(a / e.speed)} – ${time(h / e.speed)} · ${time((h - a) / e.speed)}`
          : "Drag to select"}

        <button className="btn" onClick={tools}>
          <Flag /> Edit
        </button>
      </div>
    </div>
  );
}

export default function Editor({
  p,
  b,
  e,
  update,
  browse,
  busy,
  zoom,
  setZoom,
  tools,
  color,
  drop,
  redraw,
}: {
  p: Project;
  b?: AudioBuffer;
  e: Engine;
  update: Update;
  browse: () => void;
  busy: string;
  zoom: number;
  setZoom: (v: number) => void;
  tools: () => void;
  color: string;
  drop: (f: File) => void;
  redraw: () => void;
}) {
  const [big, expand] = useState(false),
    [drag, setDrag] = useState(false);

  return (
    <section
      className={
        "editor panel " + (big ? "big " : "") + (drag ? "drag" : "")
      }
      onDragOver={(ev) => {
        ev.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node))
          setDrag(false);
      }}
      onDrop={(ev) => {
        ev.preventDefault();
        setDrag(false);
        if (ev.dataTransfer.files[0]) drop(ev.dataTransfer.files[0]);
      }}
    >
      <div className="panelhead">
        <AudioLines className="accent" />
        <strong>{b ? p.file : "Waveform Editor"}</strong>
        <div className="push" />

        {b && (
          <Icon title="Replace audio" onClick={browse}>
            <FolderOpen />
          </Icon>
        )}

        <Icon
          title="Zoom out"
          disabled={!b || zoom <= 1}
          onClick={() => setZoom(zoom / 2)}
        >
          <ZoomOut />
        </Icon>

        <Icon
          title="Zoom in"
          disabled={!b || zoom >= 128}
          onClick={() => setZoom(zoom * 2)}
        >
          <ZoomIn />
        </Icon>

        <Icon title="Fit track" disabled={!b} onClick={() => setZoom(1)}>
          <ScanLine />
        </Icon>

        <i className="sep" />

        <Icon
          title={big ? "Restore" : "Expand editor"}
          onClick={() => expand(!big)}
        >
          {big ? <Minimize /> : <Maximize />}
        </Icon>
      </div>

      <div className="gridarea">
        {b ? (
          <Wave
            b={b}
            e={e}
            p={p}
            zoom={zoom}
            setZoom={setZoom}
            update={update}
            color={color}
            tools={tools}
          />
        ) : (
          <div className="dropzone">
            <div className="upload">
              <Upload />
            </div>

            <h1>{drag ? "Release to import" : "Drop your audio file here"}</h1>
            <p>or browse your computer to get started</p>

            <button className="primary" disabled={!!busy} onClick={browse}>
              <FolderOpen />
              Import Audio
            </button>

            <small>
              MP3 <em>·</em> WAV <em>·</em> FLAC <em>·</em> M4A <em>·</em> AAC{" "}
              <em>·</em> OGG
            </small>
          </div>
        )}

        {busy && <div className="busy">{busy}</div>}
      </div>

      <Transport
        engine={e}
        disabled={!b || !!busy || !e.ready}
        redraw={redraw}
      />
    </section>
  );
}
