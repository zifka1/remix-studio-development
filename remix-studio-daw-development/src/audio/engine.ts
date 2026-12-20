
import { Graph, init, stretch, structure } from "./graph";
import { Chain, clamp, timing, clean } from "./model";

function timingKey(chain: Chain) {
  const p = timing(chain);

  if (p.Speed === 1 && !p.Pitch && !p.Cents) {
    return "identity";
  }

  return JSON.stringify([
    p.Speed,
    p.Pitch,
    p.Cents,
    !!p.Formants,
    !!p.Economy,
  ]);
}

export class Engine {
  ctx?: AudioContext;
  graph?: Graph;
  source?: AudioBufferSourceNode;
  buffer?: AudioBuffer;
  meters: AnalyserNode[] = [];
  monitor?: GainNode;
  split?: ChannelSplitterNode;
  state = clean();
  offset = 0;
  started = 0;
  speed = 1;
  loop = false;
  region: number[] = [];
  revision = 0;
  raw?: AudioBuffer;
  timer = 0;
  volume = 0.8;
  private running = false;
  ready = false;
  private onTransport = () => {};
  private resumePending = false;

  subscribe(onChange: () => void) {
    this.onTransport = onChange;
    return () => {
      this.onTransport = () => {};
    };
  }

  get playing() {
    return this.running;
  }

  private set playing(v: boolean) {
    if (this.running !== v) {
      this.running = v;
      this.onTransport();
    }
  }

  setRegion(region: number[]) {
    this.region = region;
  }

  setLoop(enabled: boolean) {
    this.loop = enabled;
    this.seek(this.position());
  }

  reset() {
    this.pause();
    this.offset = 0;
  }

  async start() {
    if (!this.ctx) {
      const c = (this.ctx = new AudioContext());

      this.monitor = c.createGain();
      this.monitor.gain.value = this.volume;
      this.monitor.connect(c.destination);

      const split = c.createChannelSplitter(2);

      this.meters = [0, 1].map((i) => {
        const n = c.createAnalyser();
        n.fftSize = 4096;
        split.connect(n, i);
        return n;
      });

      this.split = split;
    }

    await this.ctx.resume();
    await init(this.ctx);
  }

  setVolume(v: number) {
    this.volume = v;

    if (this.monitor) {
      this.monitor.gain.setTargetAtTime(
        v,
        this.monitor.context.currentTime,
        0.008,
      );
    }
  }

  position() {
    let t = this.offset;

    if (this.playing && this.ctx) {
      t += (this.ctx.currentTime - this.started) * this.speed;
    }

    const [a, b] = this.region.length
      ? this.region
      : [0, this.raw?.duration || 0];

    if (this.loop && b > a && t >= b) {
      t = a + ((t - b) % (b - a));
    }

    return clamp(t, 0, this.raw?.duration || 0);
  }

  pause() {
    this.offset = this.position();
    this.playing = false;

    if (this.source) {
      this.source.onended = null;
      this.source.stop();
      this.source.disconnect();
      this.source = undefined;
    }
  }

  seek(t: number) {
    const play = this.playing;

    this.pause();
    this.offset = clamp(t, 0, this.raw?.duration || 0);

    if (play) this.play();
  }

  play() {
    if (
      !this.ready ||
      !this.buffer ||
      !this.ctx ||
      !this.graph ||
      !this.raw
    ) {
      return;
    }

    this.pause();
    void this.ctx.resume();

    const [a, b] = this.region.length
      ? this.region
      : [0, this.raw.duration];

    if (
      this.offset >= this.raw.duration ||
      (this.loop && (this.offset < a || this.offset >= b))
    ) {
      this.offset = this.loop ? a : 0;
    }

    const n = (this.source = new AudioBufferSourceNode(this.ctx, {
      buffer: this.buffer,
      loop: this.loop,
      loopStart: a / this.speed,
      loopEnd: b / this.speed,
    }));

    n.connect(this.graph.input);

    n.onended = () => {
      n.disconnect();
      this.playing = false;
      this.offset = 0;
      this.source = undefined;
    };

    this.started = this.ctx.currentTime;
    n.start(this.started, this.offset / this.speed);
    this.playing = true;
  }

  sync(
    raw: AudioBuffer,
    s: Chain,
    status: (msg: string) => void,
    error: (msg: string) => void,
  ) {
    if (!this.ctx || !this.monitor) return;

    const changed =
      raw !== this.raw ||
      timingKey(this.state) !== timingKey(s);

    const rebuild =
      !this.graph ||
      structure(s) !== structure(this.state);

    const resume = this.playing || this.resumePending;

    this.state = s;

    if (rebuild || changed) {
      this.pause();
    }

    if (rebuild) {
      this.graph?.dispose();

      this.graph = new Graph(this.ctx, s);
      this.graph.output.connect(this.monitor);
      this.graph.output.connect(this.split!);
    } else {
      this.graph?.update(s, !this.playing);
    }

    // Effects that do not change timing never need audio preparation.
    if (!changed) {
      if (rebuild && resume) {
        this.play();
      }
      return;
    }

    this.resumePending = resume;
    this.raw = raw;
    this.offset = Math.min(this.offset, raw.duration);

    const p = timing(s);
    const id = ++this.revision;

    clearTimeout(this.timer);

    // Use the original audio when no time or pitch processing is needed.
    if (p.Speed === 1 && !p.Pitch && !p.Cents) {
      this.buffer = raw;
      this.ready = true;
      this.speed = 1;
      this.resumePending = false;

      status("");

      if (resume) {
        this.play();
      }

      return;
    }

    this.ready = false;
    status("Preparing audio…");

    // Debounce changes so dragging a control does not start
    // a new render for every tiny movement.
    this.timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await stretch(raw, p);

          // Ignore results from outdated settings.
          if (id !== this.revision) return;

          this.buffer = result;
          this.ready = true;
          this.speed = p.Speed;
          this.resumePending = false;

          status("");

          if (resume) {
            this.play();
          }
        } catch (e) {
          if (id === this.revision) {
            this.resumePending = false;
            this.raw = undefined;
            this.ready = false;

            status("");
            error(String(e));
          }
        }
      })();
    }, 220);
  }

  clear() {
    this.resumePending = false;
    this.pause();
    this.offset = 0;

    this.raw = this.buffer = undefined;

    this.graph?.dispose();
    this.graph = undefined;

    this.revision++;
    clearTimeout(this.timer);

    this.ready = false;
    this.loop = false;
    this.region = [];
  }
}

export async function decode(file: File) {
  if (!/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i.test(file.name)) {
    throw Error("Unsupported file format. Choose an audio file.");
  }

  if (file.size > 300e6) {
    throw Error("File exceeds the 300 MB local import limit.");
  }

  const { parseBlob } = await import("music-metadata");

  let metadata;

  try {
    metadata = await parseBlob(file);
  } catch (e) {
    console.warn("Cannot read embedded tags", e);
  }

  const rate = metadata?.format.sampleRate || 48000;

  if ((metadata?.format.duration || 0) * rate > 55000000) {
    throw Error(
      "Recording exceeds the local PCM memory budget. Choose a shorter recording.",
    );
  }

  const b = await new OfflineAudioContext(2, 1, rate).decodeAudioData(
    await file.arrayBuffer(),
  );

  if (!b.length || b.numberOfChannels > 2) {
    throw Error("Only mono and stereo files are supported.");
  }

  const m = metadata?.common;
  const pic = m?.picture?.[0];

  const tags = {
    Title: m?.title || "",
    Artist: m?.artist || "",
    Album: m?.album || "",
    "Album Artist": m?.albumArtist || "",
    Genre: m?.genres?.join(", ") || "",
    Year: String(m?.year || ""),
    "Track Number": String(m?.trackNumber || ""),
    "Disc Number": String(m?.discNumber || ""),
    Composer: m?.composers?.join(", ") || "",
    Comment: m?.comments?.[0]?.text || "",
    Copyright: m?.copyright || "",
  };

  return {
    b,
    tags,
    art:
      pic &&
      /^image\/(png|jpeg)$/.test(pic.format) &&
      pic.data.length < 6e6
        ? new Blob([new Uint8Array(pic.data)], {
            type: pic.format,
          })
        : undefined,
    rateKnown: !!metadata?.format.sampleRate,
  };
}
