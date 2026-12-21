
import { useState, useEffect, useRef, useCallback } from "react";
import { blank, Project, edit } from "@/audio/model";
import { Engine, decode } from "@/audio/engine";
import { save, projects, source, remove } from "@/audio/projects";

type Entry = { p: Project; label: string; at: number };

export function useProject(interval: number, notify: (s: string) => void) {
  const [e] = useState(() => new Engine()),
    [p, set] = useState(blank),
    current = useRef(p),
    [raw, setRaw] = useState<AudioBuffer>(),
    [busy, status] = useState(""),
    [saved, state] = useState("Not saved"),
    [recent, list] = useState<Project[]>([]),
    [past, history] = useState<Entry[]>([]),
    [future, ahead] = useState<Entry[]>([]),
    original = useRef<AudioBuffer | undefined>(undefined),
    last = useRef({ label: "", time: 0 }),
    pending = useRef<File | undefined>(undefined),
    writing = useRef(false),
    reading = useRef(false);

  const reload = useCallback(() => {
    projects()
      .then(list)
      .catch(() => notify("Local storage unavailable"));
  }, [notify]);

  useEffect(() => {
    reload();

    const exit = (ev: PageTransitionEvent) => {
      if (!ev.persisted) {
        e.clear();
        void e.ctx?.close();
      } else {
        e.pause();
      }
    };

    window.addEventListener("pagehide", exit);

    return () => {
      window.removeEventListener("pagehide", exit);
      e.clear();
      void e.ctx?.close();
    };
  }, [reload, e]);

  const sync = (v: Project, b?: AudioBuffer) => {
    current.current = v;
    set(v);

    if (b) {
      e.setRegion(v.selection);

      try {
        e.sync(b, v.chain, status, notify);
      } catch (err) {
        notify(String(err));
      }
    }
  };

  function restore(v: Project) {
    const prev = current.current;
    let b = raw;

    if (v.edits !== prev.edits && original.current) {
      e.reset();

      b =
        raw &&
        v.edits.length === prev.edits.length + 1 &&
        prev.edits.every((x, i) => v.edits[i] === x)
          ? edit(raw, v.edits[v.edits.length - 1])
          : v.edits.reduce(edit, original.current);

      setRaw(b);
    }

    if (e.loop && v.selection !== prev.selection) {
      e.setRegion(v.selection);
      e.seek(e.position());
    }

    sync(v, b);
    state("Unsaved changes");
  }

  function update(patch: Partial<Project>, label: string) {
    const now = Date.now();
    const prev = current.current;

    if (
      last.current.label !== label ||
      now - last.current.time > 600 ||
      [
        "Delete",
        "Crop",
        "Reverse",
        "Fade in",
        "Fade out",
        "Apply preset",
        "Add effect",
        "Reorder effects",
      ].includes(label)
    ) {
      history((h) => [...h.slice(-79), { label, p: prev, at: now }]);
    }

    last.current = { label, time: now };
    ahead([]);

    restore({
      ...prev,
      ...patch,
      id: prev.id || crypto.randomUUID(),
    });
  }

  function undo(index = past.length - 1) {
    if (!past[index]) return;

    const segment = past.slice(index);

    ahead([
      ...segment.map((x, j) => ({
        ...x,
        p: segment[j + 1]?.p || p,
      })),
      ...future,
    ]);

    history(past.slice(0, index));
    last.current.time = 0;

    restore(past[index].p);
  }

  function redo() {
    if (!future.length) return;

    history([...past, { ...future[0], p }]);
    ahead(future.slice(1));
    last.current.time = 0;

    restore(future[0].p);
  }

  const persist = useCallback(
    async (name?: string) => {
      if (writing.current) return false;

      writing.current = true;

      const prev = current.current;

      const v =
        name || !prev.id
          ? {
              ...prev,
              id: crypto.randomUUID(),
              name: name || prev.name,
            }
          : prev;

      state("Saving…");

      try {
        await save(v, pending.current);

        if (current.current === prev) {
          current.current = v;
          set(v);
          state("Saved");
        }

        if (current.current.audio === v.audio) {
          pending.current = undefined;
        }

        reload();
        return true;
      } catch (err) {
        state("Save failed");
        notify("Could not save locally. Check available storage. " + err);
        return false;
      } finally {
        writing.current = false;
      }
    },
    [reload, notify],
  );

  useEffect(() => {
    if (saved === "Unsaved changes" && interval) {
      const id = setTimeout(() => void persist(), interval * 1000);
      return () => clearTimeout(id);
    }
  }, [p, interval, saved, persist]);

  useEffect(() => {
    const warn = (ev: BeforeUnloadEvent) => {
      if (!["Saved", "Not saved"].includes(saved)) {
        ev.preventDefault();
        ev.returnValue = true;
      }
    };

    window.addEventListener("beforeunload", warn);

    return () => window.removeEventListener("beforeunload", warn);
  }, [saved]);

  async function load(v = blank(), file?: File, force = false) {
    if (reading.current || writing.current) return;

    if (
      !force &&
      saved === "Unsaved changes" &&
      !(await persist())
    ) {
      return;
    }

    if (
      saved === "Save failed" &&
      !confirm("Discard unsaved changes?")
    ) {
      return;
    }

    reading.current = true;
    e.pause();
    status("Decoding audio…");

    try {
      let b: AudioBuffer | undefined;

      const f = file || (v.audio ? await source(v) : undefined);

      if (v.audio && !f) {
        throw Error("Missing original audio");
      }

      if (f) {
        await e.start();

        // Decode directly at the Audio Engine's sample rate.
        // This avoids creating another full-size PCM buffer later.
        const targetRate = e.ctx?.sampleRate;
        const result = await decode(f, targetRate);

        b = result.b;

        if (file) {
          v = {
            ...blank(),
            id: crypto.randomUUID(),
            name: p.audio ? "Untitled Project" : p.name,
            audio: crypto.randomUUID(),
            file: file.name,
            tags: result.tags,
            art: result.art,
          };
        }

        if (!result.rateKnown) {
          notify(
            "Source rate unknown. Decoded at the audio engine sample rate.",
          );
        }
      }

      e.clear();

      original.current = b;
      pending.current = file;

      if (b) {
        b = v.edits.reduce(edit, b);
      }

      setRaw(b);
      history([]);
      ahead([]);
      last.current.time = 0;

      status("");
      sync(v, b);

      state(file ? "Unsaved changes" : v.id ? "Saved" : "Not saved");
    } catch (err) {
      status("");
      notify("Could not open audio. " + err);
    } finally {
      reading.current = false;
    }
  }

  async function erase(v: Project) {
    if (!confirm("Permanently delete " + v.name + "?")) return;

    try {
      await remove(v);

      if (v.id === p.id) {
        await load(blank(), undefined, true);
      }

      reload();
    } catch (err) {
      notify(String(err));
    }
  }

  return {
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
  };
}
