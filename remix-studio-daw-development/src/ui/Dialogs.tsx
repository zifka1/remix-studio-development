import { useState, useEffect, useRef } from "react";
import {
  Download,
  Copy,
  Trash2,
  Pencil,
  Flag,
  Plus,
  Music2,
} from "lucide-react";
import {
  Project,
  fields,
  time,
  clean,
  Chain,
  clamp,
  timing,
} from "@/audio/model";
import { Preset, validated, factory } from "@/audio/projects";
import { Engine } from "@/audio/engine";
import { encode } from "@/audio/export";
import { Update } from "./Editor";
import { Icon, Numeric } from "./Controls";
export const defaults = {
  accent: "#adf855",
  wave: "#b1f862",
  scale: 100,
  autosave: 5,
  format: "MP3",
  bitrate: 320,
  shortcuts: true,
  motion: true,
};
export type Prefs = typeof defaults;
const download = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
function Select({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: (string | number)[];
  value: string | number;
  change: (s: string) => void;
}) {
  return (
    <label className="row">
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {options.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </label>
  );
}
export function Preferences({ v, set }: { v: Prefs; set: (p: Prefs) => void }) {
  const [usage, show] = useState("");
  useEffect(() => {
    navigator.storage
      ?.estimate()
      .then((x) =>
        show(
          `${Math.round((x.usage || 0) / 1e6)} MB used of ${Math.round((x.quota || 0) / 1e6)} MB`,
        ),
      );
  }, []);
  return (
    <div className="form">
      <Select
        label="UI scale (%)"
        options={[90, 100, 110, 120]}
        value={v.scale}
        change={(x) => set({ ...v, scale: +x })}
      />
      {(["accent", "wave"] as const).map((k) => (
        <label className="row" key={k}>
          {k === "accent" ? "Accent" : "Waveform"} color
          <input
            type="color"
            value={v[k]}
            onChange={(e) => set({ ...v, [k]: e.target.value })}
          />
        </label>
      ))}
      <Select
        label="Autosave (seconds, 0 = off)"
        options={[0, 2, 5, 15, 30, 60]}
        value={v.autosave}
        change={(x) => set({ ...v, autosave: +x })}
      />
      <Select
        label="Default format"
        options={["MP3", "WAV"]}
        value={v.format}
        change={(format) => set({ ...v, format })}
      />
      <Select
        label="MP3 bitrate"
        options={[128, 160, 192, 256, 320]}
        value={v.bitrate}
        change={(x) => set({ ...v, bitrate: +x })}
      />
      {(["shortcuts", "motion"] as const).map((k) => (
        <label key={k} className="row">
          Enable {k}
          <input
            type="checkbox"
            checked={v[k]}
            onChange={() => set({ ...v, [k]: !v[k] })}
          />
        </label>
      ))}
      <p>
        Local browser storage · {usage}
        <br />
        Audio never leaves this device. Clearing site data removes projects and
        presets.
      </p>
      <button className="btn" onClick={() => set(defaults)}>
        Reset preferences
      </button>
    </div>
  );
}
export function Export({
  p,
  b,
  prefs,
}: {
  p: Project;
  b: AudioBuffer;
  prefs: Prefs;
}) {
  const [format, formatSet] = useState(prefs.format),
    [name, setName] = useState(p.file.replace(/\.[^.]+$/, "") + " - Remix"),
    [rate, setRate] = useState(
      prefs.format === "MP3" && ![44100, 48000].includes(b.sampleRate)
        ? 48000
        : b.sampleRate,
    ),
    [depth, setDepth] = useState(24),
    [bitrate, setBit] = useState(prefs.bitrate),
    [normalize, norm] = useState(false),
    [vbr, mode] = useState(false),
    [job, status] = useState(""),
    [error, fail] = useState(""),
    [file, ready] = useState<Blob>();
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const mp3 = format === "MP3",
    filename = name + "." + format.toLowerCase();
  async function run() {
    if (job) return;
    fail("");
    const ctrl = (abort.current = new AbortController());
    try {
      ready(
        await encode(
          b,
          p,
          { format, rate, depth, bitrate, normalize, vbr },
          status,
          ctrl.signal,
        ),
      );
    } catch (e) {
      if (!ctrl.signal.aborted) fail(String(e));
    } finally {
      status("");
    }
  }
  return (
    <div className="form">
      <strong>{p.name}</strong>
      {file ? (
        <>
          <p>Export verified · {(file.size / 1e6).toFixed(2)} MB</p>
          <button className="primary" onClick={() => download(file, filename)}>
            <Download />
            Download {filename}
          </button>
          <button className="btn" onClick={() => ready(undefined)}>
            Back to settings
          </button>
        </>
      ) : (
        <>
          <fieldset disabled={!!job} className="form">
            <label className="row">
              Output filename
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <Select
              label="Format"
              options={["MP3", "WAV"]}
              value={format}
              change={(v) => {
                formatSet(v);
                if (v === "MP3" && ![44100, 48000].includes(rate))
                  setRate(48000);
              }}
            />
            <Select
              label={`Rate (Hz) · source buffer ${b.sampleRate}`}
              value={rate}
              options={
                mp3
                  ? [44100, 48000]
                  : [...new Set([b.sampleRate, 44100, 48000, 88200, 96000])]
              }
              change={(v) => setRate(+v)}
            />
            {mp3 ? (
              <>
                <Select
                  label="Encoding"
                  value={vbr ? "VBR Q2" : "CBR"}
                  options={["CBR", "VBR Q2"]}
                  change={(v) => mode(v !== "CBR")}
                />
                {!vbr && (
                  <Select
                    label="Bitrate (kbps)"
                    value={bitrate}
                    options={[128, 160, 192, 256, 320]}
                    change={(v) => setBit(+v)}
                  />
                )}
              </>
            ) : (
              <Select
                label="Bit depth (32 = float)"
                value={depth}
                options={[16, 24, 32]}
                change={(v) => setDepth(+v)}
              />
            )}
            <label className="row">
              Peak normalize to −1 dBFS
              <input
                type="checkbox"
                checked={normalize}
                onChange={() => norm(!normalize)}
              />
            </label>
            <p>
              Stereo ·{" "}
              {(!mp3 || !vbr) &&
                `≈ ${(((b.duration / timing(p.chain).Speed) * (mp3 ? bitrate * 125 : (rate * depth) / 4)) / 1e6).toFixed(2)} MB before tails · `}
              {mp3
                ? "ID3 tags and artwork included when provided."
                : "PCM audio only."}{" "}
              The full edit, including effect tails, will be rendered locally.
            </p>
          </fieldset>
          {error && <p className="clip">{error}</p>}
          {job ? (
            <div className="row">
              {job}
              <button
                className="btn"
                onClick={() => {
                  abort.current?.abort();
                  status("Canceling…");
                }}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button className="primary" disabled={!name.trim()} onClick={run}>
              Render {format}
            </button>
          )}
        </>
      )}
    </div>
  );
}
export function Metadata({ p, update }: { p: Project; update: Update }) {
  const [src, set] = useState("");
  useEffect(() => {
    const u = p.art ? URL.createObjectURL(p.art) : "";
    const id = requestAnimationFrame(() => set(u));
    return () => {
      cancelAnimationFrame(id);
      URL.revokeObjectURL(u);
    };
  }, [p.art]);
  return (
    <div className="form">
      <div className="line wrap">
        <div
          className="cover"
          style={{ backgroundImage: src ? `url(${src})` : "" }}
        >
          {!src && <Music2 />}
        </div>
        <label className="btn">
          Choose artwork
          <input
            type="file"
            hidden
            accept="image/png,image/jpeg"
            onChange={(ev) => {
              const art = ev.target.files?.[0];
              if (
                art &&
                art.size <= 6e6 &&
                /^image\/(png|jpeg)$/.test(art.type)
              )
                update({ art }, "Cover art");
              else alert("Select a JPEG or PNG up to 6 MB.");
            }}
          />
        </label>
        {src && (
          <button
            className="btn"
            onClick={() => update({ art: undefined }, "Cover art")}
          >
            Remove
          </button>
        )}
      </div>
      <p>Tags are embedded in MP3 exports.</p>
      {fields.map((k) => (
        <label className="row" key={k}>
          {k}
          <input
            value={p.tags[k] || ""}
            maxLength={1000}
            type={k === "Year" ? "number" : "text"}
            onChange={(ev) =>
              update(
                { tags: { ...p.tags, [k]: ev.target.value } },
                "Metadata " + k,
              )
            }
          />
        </label>
      ))}
    </div>
  );
}
export function Tools({
  p,
  e,
  b,
  update,
  close,
}: {
  p: Project;
  e: Engine;
  b: AudioBuffer;
  update: Update;
  close: () => void;
}) {
  const [a, h] = p.selection.length ? p.selection : [0, b.duration];
  const [fadeIn, setFadeIn] = useState(1);
  const [fadeOut, setFadeOut] = useState(1);
  const minFade = 1 / b.sampleRate;
  const maxFade = Math.max(minFade, h - a);
  const fadeInValue = clamp(fadeIn, minFade, maxFade);
  const fadeOutValue = clamp(fadeOut, minFade, maxFade);

  function apply(op: string, duration?: number) {
    if (h - a < 1 / b.sampleRate) return;
    const marks = p.marks.flatMap((m) => {
      if (op === "Crop")
        return m.at < a || m.at > h ? [] : [{ ...m, at: m.at - a }];
      if (op === "Delete")
        return m.at < a ? [m] : m.at < h ? [] : [{ ...m, at: m.at - (h - a) }];
      return [
        {
          ...m,
          at: op === "Reverse" && m.at >= a && m.at <= h ? h + a - m.at : m.at,
        },
      ];
    });
    e.reset();
    update({
      edits: [
        ...p.edits,
        { op, a, b: h, ...(duration === undefined ? {} : { duration }) },
      ],
      selection: [],
      marks,
    }, op);
    close();
  }
  return (
    <div className="form">
      <p>Selection in source seconds · {time((h - a) / e.speed)} processed</p>
      <div className="line wrap">
        Start{" "}
        <Numeric
          label="Start"
          min={0}
          max={h - 0.001}
          step={0.001}
          value={a}
          change={(v) => update({ selection: [v, h] }, "Selection")}
        />
        End{" "}
        <Numeric
          label="End"
          min={a + 0.001}
          max={b.duration}
          step={0.001}
          value={h}
          change={(v) => update({ selection: [a, v] }, "Selection")}
        />
      </div>
      <div className="line wrap">
        <button
          className="btn"
          disabled={h - a >= b.duration - 0.00001}
          onClick={() => apply("Crop")}
          title="Keep only the selected section"
        >
          Trim to Selection
        </button>
        {["Delete", "Reverse"].map((op) => (
          <button className="btn" key={op} onClick={() => apply(op)}>
            {op}
          </button>
        ))}
        <button
          className="btn"
          onClick={() => {
            e.setLoop(true);
            e.seek(a);
            e.play();
            close();
          }}
        >
          Loop selection
        </button>
      </div>
      <div className="form">
        <strong>Fade duration · seconds</strong>
        <div className="line wrap">
          <label className="row">
            Fade In (s)
            <Numeric
              label="Fade In duration in seconds"
              min={minFade}
              max={maxFade}
              step={0.001}
              value={fadeInValue}
              change={setFadeIn}
            />
          </label>
          <label className="row">
            Fade Out (s)
            <Numeric
              label="Fade Out duration in seconds"
              min={minFade}
              max={maxFade}
              step={0.001}
              value={fadeOutValue}
              change={setFadeOut}
            />
          </label>
        </div>
        <div className="line wrap">
          <button
            className="btn"
            disabled={h - a < minFade}
            onClick={() => apply("Fade in", fadeInValue)}
          >
            Apply Fade In
          </button>
          <button
            className="btn"
            disabled={h - a < minFade}
            onClick={() => apply("Fade out", fadeOutValue)}
          >
            Apply Fade Out
          </button>
        </div>
        <p>
          Fade In starts at the selection start. Fade Out ends at the selection
          end. Without a selection, both apply to the full track.
        </p>
      </div>
      <button
        className="btn"
        onClick={() =>
          update({ selection: [], edits: [], marks: [] }, "Restore source")
        }
      >
        Restore original audio
      </button>
      <button
        className="btn"
        onClick={() =>
          update(
            {
              marks: [
                ...p.marks,
                {
                  at: clamp(e.position(), 0, b.duration),
                  name: "Marker " + (p.marks.length + 1),
                },
              ],
            },
            "Add marker",
          )
        }
      >
        <Flag />
        Add marker at playhead
      </button>
      {p.marks.map((m, i) => (
        <div key={i} className="line">
          <button className="btn" onClick={() => e.seek(m.at)}>
            {time(m.at / e.speed)}
          </button>
          <input
            value={m.name}
            onChange={(ev) =>
              update(
                {
                  marks: p.marks.map((x, j) =>
                    i === j ? { ...m, name: ev.target.value } : x,
                  ),
                },
                "Rename marker",
              )
            }
          />
          <Icon
            title="Delete marker"
            onClick={() =>
              update({ marks: p.marks.filter((x) => x !== m) }, "Delete marker")
            }
          >
            <Trash2 />
          </Icon>
        </div>
      ))}
    </div>
  );
}
export function Presets({
  custom,
  save,
  store,
  tab,
  disabled,
  apply,
}: {
  custom: Preset[];
  save: (chain?: Chain, name?: string) => void;
  store: (list: Preset[]) => void;
  tab: string;
  disabled: boolean;
  apply: (chain: Chain) => void;
}) {
  const [query, search] = useState(""),
    [cat, category] = useState("All");
  const list =
    tab === "My Presets"
      ? custom
      : tab === "Factory Presets"
        ? factory
        : [...custom, ...factory];
  return (
    <div className="form">
      <div className="line wrap">
        <input
          placeholder="Search presets"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          aria-label="Category"
          value={cat}
          onChange={(e) => category(e.target.value)}
        >
          {["All", ...new Set(list.map((x) => x.category))].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      <div className="line wrap">
        <button className="btn" disabled={disabled} onClick={() => save()}>
          <Plus />
          Save current
        </button>
        <label className="btn">
          Import JSON
          <input
            hidden
            type="file"
            accept=".json"
            onChange={async (ev) => {
              try {
                const f = ev.target.files?.[0];
                if (!f) return;
                if (f.size > 1e5) throw Error("Preset too large");
                const v = validated(JSON.parse(await f.text()));
                save(v.chain, v.name);
              } catch (e) {
                alert(e);
              }
            }}
          />
        </label>
        <button
          disabled={disabled}
          className="btn"
          onClick={() => apply(clean())}
        >
          Reset chain
        </button>
      </div>
      {disabled && <p>Import audio to apply a preset.</p>}
      {list
        .filter(
          (x) =>
            (cat === "All" || x.category === cat) &&
            x.name.toLowerCase().includes(query.toLowerCase()),
        )
        .map((x) => (
          <div key={x.category + x.name} className="row">
            <button
              disabled={disabled}
              title={x.chain.rack
                .filter((f) => f.on)
                .map((f) => f.name)
                .join(" → ")}
              onClick={() => apply(x.chain)}
            >
              {x.name}
            </button>
            <small>{x.category}</small>
            <div className="line">
              <Icon
                title="Duplicate"
                onClick={() => save(x.chain, x.name + " copy")}
              >
                <Copy />
              </Icon>
              <Icon
                title="Export preset"
                onClick={() =>
                  download(new Blob([JSON.stringify(x)]), x.name + ".json")
                }
              >
                <Download />
              </Icon>
              {custom.includes(x) && (
                <>
                  <Icon
                    title="Rename"
                    onClick={() => {
                      const name = prompt("Rename", x.name)?.trim();
                      if (name && !custom.some((v) => v.name === name))
                        store(
                          custom.map((y) => (y === x ? { ...x, name } : y)),
                        );
                    }}
                  >
                    <Pencil />
                  </Icon>
                  <Icon
                    title="Delete preset"
                    onClick={() => {
                      if (confirm("Delete preset?"))
                        store(custom.filter((y) => y !== x));
                    }}
                  >
                    <Trash2 />
                  </Icon>
                </>
              )}
            </div>
          </div>
        ))}
      {!list.length && <p>No saved presets on this device.</p>}
    </div>
  );
}
