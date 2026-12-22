"use client";
import { useEffect, useState, useRef, useCallback, CSSProperties } from "react";
import {
  AudioLines,
  SlidersHorizontal,
  Layers3,
  Disc3,
  Tags,
  History,
  ChartNoAxesColumn,
  Timer,
  Music2,
  AudioWaveform,
  FolderOutput,
  Library,
  Bookmark,
  FolderClock,
  ChevronDown,
  Undo2,
  Redo2,
  Keyboard,
  Settings2,
  Download,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  X,
  ShieldCheck,
  HardDrive,
  Trash2,
  Check,
  Folder,
  Menu,
  Save,
  Plus,
  Settings,
  ChevronRight,
  CloudOff,
  FileAudio,
  Headphones,
  LucideIcon,
} from "lucide-react";
import Editor from "@/ui/Editor";
import Rack, { Parameters, Target } from "@/ui/Rack";
import { Inspector, Rows, Spectrum, Results } from "@/ui/Meters";
import { Icon } from "@/ui/Controls";
import {
  defaults,
  Export,
  Metadata,
  Preferences,
  Presets,
  Tools,
} from "@/ui/Dialogs";
import { Chain, fx, modules, clamp, timing } from "@/audio/model";
import { Preset } from "@/audio/projects";
import { useProject } from "@/ui/useProject";
const nav: Record<string, [string, LucideIcon][]> = {
  Workspace: [
    ["Studio", AudioLines],
    ["Effects", SlidersHorizontal],
    ["Presets", Layers3],
    ["Mastering", Disc3],
    ["Metadata", Tags],
    ["Project History", History],
  ],
  Tools: [
    ["Audio Analyzer", ChartNoAxesColumn],
    ["BPM Detector", Timer],
    ["Key Detector", Music2],
    ["Waveform Tools", AudioWaveform],
    ["Export Manager", FolderOutput],
  ],
  Library: [
    ["Factory Presets", Library],
    ["My Presets", Bookmark],
    ["Recent Projects", FolderClock],
  ],
};
const shortcuts = {
  "Play / pause": "Space",
  Stop: "Enter",
  Undo: "Ctrl Z",
  Redo: "Ctrl Shift Z",
  Save: "Ctrl S",
  Export: "Ctrl E",
  Import: "Ctrl O",
  "Beginning / end": "Home / End",
  Seek: "← / →",
  "Fine seek": "Shift ← / →",
  Zoom: "+ / −",
  Close: "Esc",
};
const analysis = ["Audio Analyzer", "BPM Detector", "Key Detector"];
export default function Home() {
  const [prefs, pref] = useState(defaults),
    [custom, customSet] = useState<Preset[]>([]),
    [notice, notify] = useState(""),
    [modal, show] = useState(""),
    [target, detail] = useState<Target>({ group: "rack", index: 0 }),
    [tab, setTab] = useState("Effects Rack"),
    [active, select] = useState("Studio"),
    [advanced, mode] = useState(false),
    [collapsed, collapse] = useState(false),
    [inspecting, inspect] = useState(true),
    [width, resize] = useState(248),
    [mobile, menu] = useState(false),
    [zoom, setZoom] = useState(1),
    [results, report] = useState<Results>({}),
    [analyzing, analyze] = useState(""),
    [, draw] = useState(0),
    input = useRef<HTMLInputElement>(null),
    dialog = useRef<HTMLDialogElement>(null),
    worker = useRef<Worker | null>(null),
    workerReady = useRef<Promise<void> | null>(null),
    workerBusy = useRef(false),
    workerTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    ticket = useRef(0);
  const {
    p,
    e,
    raw,
    busy,
    saved,
    update,
    undo,
    redo,
    past,
    future,
    persist,
    load,
    recent,
    erase,
  } = useProject(prefs.autosave, notify);
  useEffect(() => e.subscribe(() => draw((x) => x + 1)), [e]);
  const prepareWorker = useCallback(() => {
    if (worker.current && workerReady.current) return workerReady.current;

    const instance = new Worker(
      new URL("../audio/analysis.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.current = instance;

    const ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        instance.terminate();
        if (worker.current === instance) {
          worker.current = null;
          workerReady.current = null;
        }
        reject(new Error("Analyzer worker startup timed out."));
      }, 15_000);

      instance.onmessage = (event: MessageEvent) => {
        if (event.data?.type !== "ready" || settled) return;
        settled = true;
        clearTimeout(timeout);
        instance.onmessage = null;
        instance.onerror = null;
        resolve();
      };

      instance.onerror = (event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        instance.terminate();
        if (worker.current === instance) {
          worker.current = null;
          workerReady.current = null;
        }
        reject(new Error(event.message || "Analyzer worker failed to initialize."));
      };
    });

    workerReady.current = ready;
    return ready;
  }, []);

  // Start parsing and compiling the worker bundle before the user presses Analyze.
  useEffect(() => {
    void prepareWorker().catch((error) => {
      console.warn("Analyzer warm-up failed; it will retry on first use.", error);
    });
  }, [prepareWorker]);

  useEffect(
    () => () => {
      if (workerTimer.current) clearTimeout(workerTimer.current);
      worker.current?.terminate();
      worker.current = null;
      workerReady.current = null;
      workerBusy.current = false;
    },
    [],
  );
  const redraw = useCallback(() => draw((x) => x + 1), []),
    browse = () => input.current?.click(),
    close = () => show(""),
    open = (name: string) => {
      show(name);
      menu(false);
    };
  useEffect(() => {
    function fit() {
      collapse(innerWidth <= 1120);
      inspect(innerWidth > 960);
      resize(innerWidth < 1350 ? 224 : 252);
    }
    window.addEventListener("resize", fit);
    const id = requestAnimationFrame(() => {
      fit();
      try {
        pref({
          ...defaults,
          ...JSON.parse(localStorage.getItem("preferences") || "{}"),
        });
        customSet(JSON.parse(localStorage.getItem("patches") || "[]"));
        mode(localStorage.getItem("mode") === "true");
      } catch {
        notify("Local preferences unavailable");
      }
    });
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", fit);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => notify(""), 6000);
    return () => clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    const id = requestAnimationFrame(() => setZoom(1));
    return () => cancelAnimationFrame(id);
  }, [raw]);
  useEffect(() => {
    ticket.current++;
    if (workerBusy.current) {
      worker.current?.terminate();
      worker.current = null;
      workerReady.current = null;
      workerBusy.current = false;
      void prepareWorker().catch((error) => {
        console.warn("Analyzer worker restart failed.", error);
      });
    }
    const id = requestAnimationFrame(() => {
      report({});
      analyze("");
    });
    return () => cancelAnimationFrame(id);
  }, [raw, p.chain, prepareWorker]);
  useEffect(() => {
    if (modal) dialog.current?.showModal();
    else dialog.current?.close();
  }, [modal]);
  const store = (key: string, value: unknown) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      notify("Local storage unavailable");
    }
  };
  function savePreset(chain = p.chain, initial = "") {
    const name = prompt("Preset name", initial)?.trim();
    if (!name) return;
    if (
      custom.some((x) => x.name === name) &&
      !confirm("Overwrite " + name + "?")
    )
      return;
    storeCustom([
      ...custom.filter((x) => x.name !== name),
      { name, category: "Custom", chain },
    ]);
  }
  function storeCustom(list: Preset[]) {
    store("patches", list);
    customSet(list);
  }
  function navigate(name: string) {
    menu(false);
    if (["Studio", "Effects", "Mastering"].includes(name)) {
      select(name);
      setTab(name === "Mastering" ? name : "Effects Rack");
      if (name === "Effects") open("Add Effect");
      else close();
    } else open(name);
  }
  function measure() {
    if (!raw || analyzing) return;
    const id = ++ticket.current;
    let initialResultReceived = false;

    // The worker is prepared on app load, so this is already warm for normal use.
    analyze("Analyzing BPM and key…");
    void prepareWorker()
      .then(() => {
        if (id !== ticket.current) return;
        const w = worker.current;
        if (!w) throw new Error("Analyzer worker is not available.");

        workerBusy.current = true;
        const clearTimer = () => {
          if (workerTimer.current) clearTimeout(workerTimer.current);
          workerTimer.current = null;
        };
        const armTimeout = (milliseconds: number) => {
          clearTimer();
          workerTimer.current = setTimeout(() => {
            if (id !== ticket.current) return;
            w.terminate();
            worker.current = null;
            workerReady.current = null;
            workerBusy.current = false;
            workerTimer.current = null;
            if (initialResultReceived) {
              report((current) => ({
                ...current,
                "True peak": "Skipped: final measurement timed out",
              }));
            } else {
              notify("Analysis timed out. Please try importing the audio again.");
            }
            analyze("");
            void prepareWorker().catch(() => {});
          }, milliseconds);
        };

        w.onmessage = (ev) => {
          if (id !== ticket.current) return;
          const message = ev.data as {
            type?: "progress" | "result" | "update" | "error";
            message?: string;
            done?: boolean;
            result?: Results;
          };

          if (message.type === "progress") {
            analyze(message.message || "Analyzing audio…");
            return;
          }

          if (message.type === "error") {
            clearTimer();
            workerBusy.current = false;
            analyze("");
            if (initialResultReceived) {
              report((current) => ({
                ...current,
                "Loudness analysis": "Unavailable",
                "True peak": "Unavailable",
              }));
              notify("BPM and key are ready, but a level measurement failed.");
            } else {
              notify("Analysis failed: " + (message.message || "Unknown worker error"));
            }
            return;
          }

          if (message.type === "result" && message.result) {
            initialResultReceived = true;
            report(message.result);
            analyze("Finishing loudness measurements…");
            armTimeout(120_000);
            return;
          }

          if (message.type === "update" && message.result) {
            report((current) => ({ ...current, ...message.result }));
            if (message.done) {
              clearTimer();
              workerBusy.current = false;
              analyze("");
            }
          }
        };

        w.onerror = () => {
          clearTimer();
          workerBusy.current = false;
          analyze("");
          if (initialResultReceived) {
            report((current) => ({
              ...current,
              "Loudness analysis": "Unavailable",
              "True peak": "Unavailable",
            }));
            notify("BPM and key are ready, but the final measurement worker stopped.");
          } else {
            notify("Analysis worker failed. Reload the page and try again.");
          }
          w.terminate();
          worker.current = null;
          workerReady.current = null;
          void prepareWorker().catch(() => {});
        };

        try {
          const channelCount = raw.numberOfChannels > 1 ? 2 : 1;
          const l = raw.getChannelData(0).slice();
          // Mono PCM is duplicated for the stereo DSP APIs, but loudness still
          // counts it as one channel.
          const r = channelCount === 2
            ? raw.getChannelData(1).slice()
            : l.slice();
          const pitch = timing(p.chain);
          const speed = Number.isFinite(pitch.Speed) ? pitch.Speed : 1;
          const semitones = (Number.isFinite(pitch.Pitch) ? pitch.Pitch : 0) +
            (Number.isFinite(pitch.Cents) ? pitch.Cents / 100 : 0);

          armTimeout(30_000);
          w.postMessage(
            {
              l,
              r,
              sr: raw.sampleRate,
              channelCount,
              speed,
              semitones,
            },
            [l.buffer, r.buffer],
          );
        } catch (err) {
          clearTimer();
          workerBusy.current = false;
          analyze("");
          notify(String(err));
        }
      })
      .catch((error) => {
        if (id !== ticket.current) return;
        analyze("");
        notify("Analyzer could not start: " + String(error));
      });
  }
  useEffect(() => {
    const handle = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        menu(false);
        close();
        return;
      }
      if (
        !prefs.shortcuts ||
        modal ||
        /INPUT|TEXTAREA|SELECT/.test((ev.target as HTMLElement)?.tagName)
      )
        return;
      const ctrl = ev.ctrlKey || ev.metaKey,
        key = ev.key.toLowerCase();
      if (ctrl && ["s", "o", "e", "z"].includes(key)) {
        ev.preventDefault();
        if (key === "s") void persist();
        if (key === "o") browse();
        if (key === "e" && raw) show("Export");
        if (key === "z") {
          if (ev.shiftKey) redo();
          else undo();
        }
        return;
      }
      if (!e.ready || ctrl || ev.altKey) return;
      switch (key) {
        case " ":
          if (e.playing) e.pause();
          else e.play();
          break;
        case "enter":
          e.pause();
          e.seek(0);
          break;
        case "home":
          e.seek(0);
          break;
        case "end":
          e.pause();
          e.seek(raw?.duration || 0);
          break;
        case "arrowleft":
        case "arrowright":
          if ((ev.target as HTMLElement).getAttribute("role") === "slider")
            return;
          e.seek(
            e.position() +
              (key === "arrowleft" ? -1 : 1) * (ev.shiftKey ? 0.05 : 2),
          );
          break;
        case "+":
        case "=":
        case "-":
          setZoom(clamp(zoom * (key === "-" ? 0.5 : 2), 1, 128));
          break;
        default:
          return;
      }
      redraw();
      ev.preventDefault();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  const drop = (f: File) => {
    if (raw && !confirm("Open this recording as a new project?")) return;
    close();
    void load(undefined, f);
  };
  const effect = p.chain[target.group][target.index];
  const disabled = !raw;
  return (
    <main
      style={
        {
          "--lime": prefs.accent,
          "--right": width + "px",
          zoom: prefs.scale / 100,
        } as CSSProperties
      }
      className={prefs.motion ? "" : "still"}
    >
      <input
        type="file"
        aria-label="Audio file"
        ref={input}
        hidden
        accept=".mp3,.wav,.flac,.ogg,.opus,.aac,.m4a"
        onChange={(ev) => {
          if (ev.target.files?.[0]) drop(ev.target.files[0]);
          ev.target.value = "";
        }}
      />
      <header>
        <button
          className="mobile"
          aria-label="Navigation"
          onClick={() => menu(!mobile)}
        >
          <Menu />
        </button>
        <div className="brand">
          <svg width="34" height="34" viewBox="0 0 36 36" fill="currentColor">
            <path d="M1 21 6 10h6L4 28H1zm6 8L18 4h6L13 29zm9 0L26 7h6L22 29zm9 0 8-18h3v7l-5 11z" />
          </svg>
          <b>
            REMIX<span> STUDIO</span>
          </b>
        </div>
        <div className="projectline">
          <button className="project" onClick={() => open("Project")}>
            <Folder />
            <strong>{p.name}</strong>
            <ChevronDown />
          </button>
          <button
            className="saveState"
            title="Save project"
            onClick={() => void persist()}
          >
            {saved === "Saved" ? (
              <Check />
            ) : saved === "Not saved" ? (
              <CloudOff />
            ) : (
              <Save />
            )}
            {saved}
          </button>
        </div>
        <div className="undo line">
          <Icon title="Undo" disabled={!past.length} onClick={() => undo()}>
            <Undo2 />
          </Icon>
          <Icon title="Redo" disabled={!future.length} onClick={redo}>
            <Redo2 />
          </Icon>
        </div>
        <div className="push" />
        <div className="modes">
          {["Basic", "Advanced"].map((n, i) => (
            <button
              key={n}
              className={advanced === !!i ? "selected" : ""}
              onClick={() => {
                mode(!!i);
                store("mode", !!i);
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="settings line">
          <Icon
            title="Keyboard shortcuts"
            onClick={() => open("Keyboard shortcuts")}
          >
            <Keyboard />
          </Icon>
          <Icon title="Preferences" onClick={() => open("Preferences")}>
            <Settings />
          </Icon>
        </div>
        <button
          className="export primary"
          disabled={!raw || !!busy}
          onClick={() => open("Export")}
        >
          <Download />
          Export
        </button>
      </header>
      <div className="workspace">
        {mobile && (
          <button
            aria-label="Dismiss navigation"
            className="shade"
            onClick={() => menu(false)}
          />
        )}
        <nav
          className={(collapsed ? "collapsed " : "") + (mobile ? "shown" : "")}
        >
          {Object.entries(nav).map(([heading, links]) => (
            <div key={heading}>
              <h4>{heading}</h4>
              {links.map(([name, I]) => (
                <button
                  title={name}
                  key={name}
                  className={(modal || active) === name ? "navActive" : ""}
                  onClick={() => navigate(name)}
                >
                  <I />
                  <span>{name}</span>
                </button>
              ))}
            </div>
          ))}
          <div className="mobile">
            <button onClick={() => open("Preferences")}>
              <Settings />
              Preferences
            </button>
            <button onClick={() => open("Keyboard shortcuts")}>
              <Keyboard />
              Shortcuts
            </button>
            <button
              onClick={() => {
                menu(false);
                inspect(true);
              }}
            >
              <PanelRightOpen />
              Inspector
            </button>
          </div>
          <button
            className="collapse"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => collapse(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            <span>Collapse sidebar</span>
          </button>
        </nav>
        <div className="center">
          <Editor
            p={p}
            e={e}
            b={raw}
            update={update}
            browse={browse}
            busy={busy}
            zoom={zoom}
            setZoom={setZoom}
            color={prefs.wave}
            drop={drop}
            tools={() => open("Waveform Tools")}
            redraw={redraw}
          />
          <Rack
            p={p}
            e={e}
            update={update}
            disabled={disabled}
            tab={tab}
            setTab={(n) => {
              setTab(n);
              select(n === "Mastering" ? n : "Studio");
            }}
            open={open}
            detail={(t) => {
              detail(t);
              open("Parameters");
            }}
            advanced={advanced}
          />
        </div>
        {inspecting ? (
          <Inspector
            p={p}
            e={e}
            b={raw}
            results={results}
            update={update}
            resize={resize}
            close={() => inspect(false)}
          />
        ) : (
          <button
            className="showInspector"
            title="Show inspector"
            onClick={() => inspect(true)}
          >
            <PanelRightOpen />
          </button>
        )}
      </div>
      <footer>
        <span>
          <i className="dot" />
          {busy || analyzing || (e.playing ? "Playing" : "Ready")}
        </span>
        <i className="sep" />
        <span>
          <ShieldCheck />
          Local processing
        </span>
        <div className="push" />
        <span>
          <Headphones />
          {e.ctx ? e.ctx.sampleRate + " Hz" : "Audio engine idle"}
        </span>
        <i className="sep" />
        <span>
          <HardDrive />
          On device
        </span>
      </footer>
      <dialog
        ref={dialog}
        onCancel={close}
        onClick={(ev) => {
          if (ev.target === ev.currentTarget) close();
        }}
      >
        <div className="modal">
          <div className="panelhead">
            <strong>{modal === "Parameters" ? effect?.name : modal}</strong>
            <div className="push" />
            <Icon title="Close" onClick={close}>
              <X />
            </Icon>
          </div>
          <div className="body">
            {modal === "Preferences" && (
              <Preferences
                v={prefs}
                set={(v) => {
                  pref(v);
                  store("preferences", v);
                }}
              />
            )}
            {modal === "Keyboard shortcuts" && <Rows values={shortcuts} />}
            {modal === "Project" && (
              <div className="form">
                <label className="row">
                  Project name
                  <input
                    value={p.name}
                    maxLength={80}
                    onChange={(ev) =>
                      update({ name: ev.target.value }, "Rename project")
                    }
                  />
                </label>
                <button
                  className="btn"
                  onClick={() => {
                    close();
                    void load();
                  }}
                >
                  <Plus />
                  New Project
                </button>
                <button className="btn" onClick={browse}>
                  <FileAudio />
                  Import Audio
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    void persist();
                    close();
                  }}
                >
                  <Save />
                  Save Project
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    const name = prompt("Save a copy as", p.name + " copy");
                    if (name) {
                      void persist(name);
                      close();
                    }
                  }}
                >
                  Save As / Duplicate
                </button>
                <button className="btn" onClick={() => open("Recent Projects")}>
                  <FolderClock />
                  Recent Projects
                </button>
                <button className="btn" onClick={() => open("Preferences")}>
                  <Settings2 />
                  Preferences
                </button>
                <p>{saved} · Stored locally in this browser only.</p>
              </div>
            )}
            {modal === "Recent Projects" && (
              <>
                {!recent.length && <p>No projects saved on this device yet.</p>}
                {recent.map((v) => (
                  <div className="row" key={v.id}>
                    <button
                      onClick={() => {
                        close();
                        void load(v);
                      }}
                    >
                      {v.name}
                    </button>
                    <small>{new Date(v.modified).toLocaleString()}</small>
                    <Icon title="Delete project" onClick={() => void erase(v)}>
                      <Trash2 />
                    </Icon>
                  </div>
                ))}
              </>
            )}
            {modal === "Project History" && (
              <div className="form">
                <div className="line">
                  <button
                    disabled={!past.length}
                    className="btn"
                    onClick={() => undo()}
                  >
                    Undo
                  </button>
                  <button
                    disabled={!future.length}
                    className="btn"
                    onClick={redo}
                  >
                    Redo
                  </button>
                </div>
                <p>
                  Current session · Select a change to return to the state
                  before it.
                </p>
                {!past.length && <p>No edits yet.</p>}
                {past
                  .map((x, i) => (
                    <button key={i} className="row" onClick={() => undo(i)}>
                      {x.label}
                      <small>{new Date(x.at).toLocaleTimeString()}</small>
                    </button>
                  ))
                  .reverse()}
              </div>
            )}
            {modal.includes("Presets") && (
              <Presets
                tab={modal}
                disabled={disabled}
                custom={custom}
                store={storeCustom}
                save={savePreset}
                apply={(chain) => {
                  update({ chain }, "Apply preset");
                  close();
                }}
              />
            )}
            {modal === "Add Effect" && (
              <div className="choices">
                {Object.keys(modules).map((name) => {
                  const i = p.chain.rack.findIndex((f) => f.name === name);
                  return (
                    <button
                      className="btn"
                      key={name}
                      disabled={disabled && i < 0}
                      onClick={() => {
                        if (i < 0) {
                          const list = [...p.chain.rack];
                          if (name === "Speed & Pitch") list.unshift(fx(name));
                          else list.push(fx(name));
                          update(
                            {
                              chain: { ...p.chain, bypass: false, rack: list },
                            },
                            "Add effect",
                          );
                        }
                        detail({
                          group: "rack",
                          index:
                            i >= 0
                              ? i
                              : name === "Speed & Pitch"
                                ? 0
                                : p.chain.rack.length,
                        });
                        open("Parameters");
                      }}
                    >
                      {name}
                      {i < 0 ? <Plus /> : <ChevronRight />}
                    </button>
                  );
                })}
              </div>
            )}
            {modal === "Parameters" && effect && (
              <Parameters
                p={p}
                t={target}
                e={e}
                update={update}
                disabled={disabled}
                close={close}
                save={() => savePreset()}
                advanced={advanced}
              />
            )}
            {modal === "Metadata" && <Metadata p={p} update={update} />}
            {[
              "Waveform Tools",
              "Export",
              "Export Manager",
              ...analysis,
            ].includes(modal) &&
              !raw && (
                <div className="form">
                  <p>Import a recording to use {modal}.</p>
                  <button className="primary" onClick={browse}>
                    Import Audio
                  </button>
                </div>
              )}
            {modal === "Waveform Tools" && raw && (
              <Tools p={p} b={raw} e={e} update={update} close={close} />
            )}
            {analysis.includes(modal) && raw && (
              <div className="form">
                {modal === "Audio Analyzer" && (
                  <>
                    <Spectrum e={e} />
                    <button
                      className="btn"
                      onClick={() => {
                        if (e.playing) e.pause();
                        else e.play();
                        redraw();
                      }}
                    >
                      {e.playing ? "Pause" : "Play"}
                    </button>
                  </>
                )}
                <p>
                  Fast analysis reads the original audio directly instead of
                  rendering every effect. Speed and pitch changes are applied
                  mathematically to BPM and key. Loudness is measured from the source.
                </p>
                <button
                  className="primary"
                  disabled={!!analyzing}
                  onClick={measure}
                >
                  {analyzing || "Analyze audio"}
                </button>
                <Rows values={results} />
              </div>
            )}
            {modal.startsWith("Export") && raw && (
              <Export p={p} b={raw} prefs={prefs} />
            )}
          </div>
        </div>
      </dialog>
      {notice && (
        <button role="alert" className="notice" onClick={() => notify("")}>
          {notice} ×
        </button>
      )}
    </main>
  );
}
