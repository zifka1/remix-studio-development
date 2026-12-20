import { useState, CSSProperties, useEffect } from "react";
import {
  Plus,
  Power,
  ChevronRight,
  Timer,
  AudioWaveform,
  Waves,
  Radio,
  SlidersHorizontal,
  ChartNoAxesColumn,
  Activity,
  RotateCcw,
  Save,
  Trash2,
  Spline,
  Settings2,
} from "lucide-react";
import { Project, modules, fx, Fx, Values, flat } from "@/audio/model";
import { Engine } from "@/audio/engine";
import { Update } from "./Editor";
import { Dial, Icon, Numeric } from "./Controls";
import EQ from "./EQ";
export type Group = "rack" | "master";
export type Target = { group: Group; index: number };
const icons = [Timer, AudioWaveform, Waves, Radio],
  colors = ["#bc99ff", "#62d5f4", "#ffad70", "#f88cb8", "#82dfb1"];
function Switch({
  on,
  toggle,
  disabled,
  name,
}: {
  on: boolean;
  toggle: () => void;
  disabled: boolean;
  name: string;
}) {
  return (
    <button
      className={"switch " + (on ? "on" : "")}
      role="switch"
      aria-label={name}
      aria-checked={on}
      title={on ? "Bypass" : "Enable"}
      disabled={disabled}
      onClick={toggle}
    />
  );
}
export function changeFx(
  p: Project,
  update: Update,
  t: Target,
  f: Fx,
  label = f.name,
) {
  const chain = p.chain;
  const list = chain[t.group].slice();
  list[t.index] = f;
  update(
    {
      chain: {
        ...chain,
        [t.group]: list,
        [t.group === "master" ? "ab" : "bypass"]: false,
      },
    },
    label,
  );
}
export default function Rack({
  p,
  e,
  update,
  disabled,
  tab,
  setTab,
  open,
  detail,
  advanced,
}: {
  p: Project;
  e: Engine;
  update: Update;
  disabled: boolean;
  tab: string;
  setTab: (s: string) => void;
  open: (s: string) => void;
  detail: (t: Target) => void;
  advanced: boolean;
}) {
  const c = p.chain,
    master = tab === "Mastering",
    group = master ? "master" : "rack",
    list = c[group],
    off = master ? "ab" : "bypass";
  const [drag, setDrag] = useState(-1);
  return (
    <section className="panel processing">
      <div className="tabs">
        {[
          ["Effects Rack", SlidersHorizontal],
          ["Equalizer", Spline],
          ["Mastering", ChartNoAxesColumn],
        ].map(([name, I]) => (
          <button
            key={String(name)}
            className={name === tab ? "current" : ""}
            onClick={() => setTab(String(name))}
          >
            <I />
            {String(name)}
          </button>
        ))}
        <div className="push" />
        {tab === "Equalizer" ? (
          <Icon
            title="Reset EQ"
            disabled={disabled}
            onClick={() =>
              update({ chain: { ...c, bands: flat() } }, "Reset EQ")
            }
          >
            <RotateCcw />
          </Icon>
        ) : (
          <>
            <button
              className={"plain " + (c[off] ? "active" : "")}
              disabled={disabled}
              title="Bypass processing"
              onClick={() =>
                update({ chain: { ...c, [off]: !c[off] } }, "Bypass")
              }
            >
              <Power />
              <span>{master ? "A/B" : "Bypass"}</span>
            </button>
            {!master && (
              <button className="btn add" onClick={() => open("Add Effect")}>
                <Plus />
                <span>Add Effect</span>
              </button>
            )}
          </>
        )}
      </div>
      {tab === "Equalizer" ? (
        <EQ
          ctx={e.ctx}
          bands={c.bands}
          disabled={disabled}
          change={(bands) =>
            update({ chain: { ...c, bypass: false, bands } }, "Equalizer")
          }
        />
      ) : (
        <>
          {master && (
            <div className="line profiles wrap">
              <span>
                Master bus · {c.ab ? "B · Bypassed" : "A · Processed"}
              </span>
              {["Streaming", "Loud", "Balanced", "Dynamic"].map((name, i) => (
                <button
                  disabled={disabled}
                  className="btn"
                  key={name}
                  title="Sets compressor threshold and limiter input"
                  onClick={() =>
                    update(
                      {
                        chain: {
                          ...c,
                          ab: false,
                          master: list.map((f) =>
                            f.name === "Limiter"
                              ? fx(f.name, {
                                  Input: [2, 6, 3, 0][i],
                                  Ceiling: -1,
                                })
                              : f.name === "Compressor"
                                ? fx(f.name, {
                                    Threshold: [-16, -22, -17, -9][i],
                                    Ratio: [2, 4, 2, 1.5][i],
                                    Makeup: [2, 4, 2, 0][i],
                                  })
                                : f,
                          ),
                        },
                      },
                      name,
                    )
                  }
                >
                  {name}
                </button>
              ))}
              <button className="btn" onClick={() => open("Audio Analyzer")}>
                Measure
              </button>
            </div>
          )}
          <div className="cards">
            {list.map((f, index) => {
              const type = Object.keys(modules).indexOf(f.name),
                I = icons[type] || Activity,
                t: Target = { group, index },
                patch = (next: Partial<Fx>) =>
                  changeFx(p, update, t, { ...f, ...next });
              return (
                <article
                  className="module"
                  key={f.name}
                  onDragOver={(ev) => ev.preventDefault()}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    if (type === 0 || drag < 0 || master) return;
                    const a = list.slice();
                    a.splice(index, 0, a.splice(drag, 1)[0]);
                    update({ chain: { ...c, rack: a } }, "Reorder effects");
                    setDrag(-1);
                  }}
                  style={{ "--color": colors[type % 5] } as CSSProperties}
                >
                  <div
                    className="moduleHead"
                    draggable={!disabled && type !== 0 && !master}
                    onDragStart={(ev) => {
                      ev.dataTransfer.setData("text/plain", f.name);
                      setDrag(index);
                    }}
                    onDragEnd={() => setDrag(-1)}
                  >
                    <button onClick={() => detail(t)}>
                      <I />
                      {f.name}
                    </button>
                    <Switch
                      name={f.name}
                      disabled={disabled}
                      on={f.on}
                      toggle={() => patch({ on: !f.on })}
                    />
                  </div>
                  <div className="dials">
                    {Object.entries(modules[f.name])
                      .slice(0, 2)
                      .map(([k, r]) => (
                        <Dial
                          key={k}
                          label={k}
                          range={r}
                          value={f.p[k]}
                          change={(v) =>
                            patch({ on: true, p: { ...f.p, [k]: v } })
                          }
                          disabled={disabled}
                        />
                      ))}
                  </div>
                  <button className="details" onClick={() => detail(t)}>
                    {advanced ? (
                      <>
                        <Settings2 /> Parameters
                      </>
                    ) : (
                      "Edit effect"
                    )}
                    <ChevronRight />
                  </button>
                </article>
              );
            })}
            {!list.length && (
              <button className="btn" onClick={() => open("Add Effect")}>
                Add an effect
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
export function Parameters({
  p,
  t,
  e,
  update,
  disabled,
  close,
  save,
  advanced,
}: {
  p: Project;
  t: Target;
  e: Engine;
  update: Update;
  disabled: boolean;
  close: () => void;
  save: () => void;
  advanced: boolean;
}) {
  const f = p.chain[t.group][t.index],
    patch = (next: Partial<Fx>) => changeFx(p, update, t, { ...f, ...next }),
    [more, setMore] = useState(advanced),
    [gr, setGr] = useState(0);
  useEffect(() => {
    const id = setInterval(
      () => setGr(e.graph?.reductions[t.group + f.name]?.() || 0),
      100,
    );
    return () => clearInterval(id);
  }, [e, t, f.name]);
  const params = Object.entries(modules[f.name]);
  const set = (v: Values) => patch({ on: true, p: { ...f.p, ...v } });
  return (
    <fieldset disabled={disabled} className="form">
      <div className="line">
        <Switch
          name="Enable processor"
          on={f.on}
          disabled={disabled}
          toggle={() => patch({ on: !f.on })}
        />
        {f.on ? "Enabled" : "Bypassed"}
        <div className="push" />
        <Icon title="Reset" onClick={() => patch(fx(f.name, {}, false))}>
          <RotateCcw />
        </Icon>
        <Icon title="Save chain preset" onClick={save}>
          <Save />
        </Icon>
        {t.group === "rack" && (
          <Icon
            title="Remove effect"
            onClick={() => {
              close();
              update(
                {
                  chain: {
                    ...p.chain,
                    rack: p.chain.rack.filter((x) => x !== f),
                  },
                },
                "Remove effect",
              );
            }}
          >
            <Trash2 />
          </Icon>
        )}
      </div>
      {f.name === "Reverb" && (
        <div className="line wrap">
          {[
            "Small Room",
            "Medium Room",
            "Large Hall",
            "Cathedral",
            "Plate",
            "Ambient Space",
          ].map((n, i) => (
            <button
              key={n}
              className="btn"
              onClick={() =>
                set({
                  Decay: [0.4, 0.9, 2.5, 6, 1.8, 7][i],
                  Size: [30, 50, 80, 95, 100, 65][i],
                  PreDelay: [5, 10, 25, 40, 0, 75][i],
                })
              }
            >
              {n}
            </button>
          ))}
        </div>
      )}
      {["Compressor", "Limiter", "Multiband"].includes(f.name) && (
        <p>
          Gain reduction · {gr.toFixed(1)} dB{" "}
          {f.name === "Limiter" ? " · sample peak" : ""}
        </p>
      )}
      {params
        .slice(0, more ? undefined : Math.max(3, params.length - 3))
        .map(([k, [def, min, max, unit, step = 1]]) => (
          <label
            className="param"
            key={k}
            onContextMenu={(ev) => {
              ev.preventDefault();
              set({ [k]: def });
            }}
          >
            {k}
            {unit ? " · " + unit : ""}
            {max === 1 && step === 1 ? (
              <input
                type="checkbox"
                checked={!!f.p[k]}
                onChange={() => set({ [k]: +!f.p[k] })}
              />
            ) : ["Character", "Oversample"].includes(k) ? (
              <select
                value={f.p[k]}
                onChange={(ev) => set({ [k]: +ev.target.value })}
              >
                {(k === "Character"
                  ? ["Soft", "Tape", "Tube"]
                  : ["Off", "2×", "4×"]
                ).map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  type="range"
                  aria-label={k}
                  min={min}
                  max={max}
                  step={step}
                  value={f.p[k]}
                  onChange={(ev) => set({ [k]: +ev.target.value })}
                />
                <Numeric
                  label={k}
                  min={min}
                  max={max}
                  step={step}
                  value={f.p[k]}
                  change={(v) => set({ [k]: v })}
                />
              </>
            )}
          </label>
        ))}
      {params.length > 3 && (
        <button className="btn" onClick={() => setMore(!more)}>
          {more ? "Fewer" : "Advanced"} controls
        </button>
      )}
      {f.name === "Delay" && (
        <button
          className="btn"
          onClick={() => {
            const bpm = Number(prompt("Tempo in BPM (quarter note delay)"));
            if (bpm >= 40 && bpm <= 300) set({ Time: Math.round(60000 / bpm) });
          }}
        >
          Set from tempo
        </button>
      )}
      {disabled && <p>Import audio to enable processing.</p>}
    </fieldset>
  );
}
