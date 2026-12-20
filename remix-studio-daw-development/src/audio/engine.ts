import { Graph, init, structure } from "./graph";
import { Chain, clamp, timing, clean, Values } from "./model";

type StretchSchedule = {
  active?: boolean;
  input?: number;
  output?: number;
  rate?: number;
  semitones?: number;
  formantCompensation?: boolean;
  loopStart?: number;
  loopEnd?: number;
};

type RealtimeStretchNode = AudioWorkletNode & {
  inputTime: number;
  addBuffers(
    buffers: Float32Array[],
    transfer?: Transferable[],
  ): Promise<number>;
  schedule(
    options: StretchSchedule,
    adjustPrevious?: boolean,
  ): Promise<unknown>;
  stop(when?: number): Promise<unknown>;
  latency(): Promise<number>;
  setUpdateInterval(
    seconds: number,
    callback?: (time: number) => void,
  ): Promise<unknown>;
};

type StretchFactory = (
  context: AudioContext,
  options: AudioWorkletNodeOptions,
) => Promise<RealtimeStretchNode>;

function timingKey(chain: Chain) {
  const p = timing(chain);
  return JSON.stringify([
    p.Speed,
    p.Pitch,
    p.Cents,
    !!p.Formants,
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
  private stretchNode?: RealtimeStretchNode;
  private connectedGraph?: Graph;
  private stretchLatency = 0.05;
  private liveInputTime = 0;
  private lastPositionUpdate = 0;
  private elapsedOffset = 0;
  private bufferQueue: Promise<void> = Promise.resolve();
  private reportError: (message: string) => void = (message) =>
    console.error(message);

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

  private connectStretch(node = this.stretchNode) {
    if (!node || !this.graph || this.connectedGraph === this.graph) return;

    if (this.connectedGraph) {
      try {
        node.disconnect(this.connectedGraph.input);
      } catch {
        // The previous graph may already have been disposed.
      }
    }

    node.connect(this.graph.input);
    this.connectedGraph = this.graph;
  }

  private releaseStretchNode() {
    const node = this.stretchNode;
    if (!node) return;

    if (this.connectedGraph) {
      try {
        node.disconnect(this.connectedGraph.input);
      } catch {
        // Ignore an already disconnected graph edge.
      }
    }

    try {
      node.disconnect();
      node.port.close();
    } catch {
      // Ignore cleanup errors while replacing a worklet.
    }

    this.stretchNode = undefined;
    this.connectedGraph = undefined;
  }

  private async resampleForContext(
    input: AudioBuffer,
    targetRate: number,
  ): Promise<AudioBuffer> {
    if (input.sampleRate === targetRate) return input;

    const length = Math.ceil(input.duration * targetRate);
    if (!Number.isSafeInteger(length) || length < 1 || length > 55_000_000) {
      throw Error(
        "Audio is too large to prepare for this device's audio sample rate.",
      );
    }

    const offline = new OfflineAudioContext(
      input.numberOfChannels,
      length,
      targetRate,
    );
    const source = offline.createBufferSource();
    source.buffer = input;
    source.connect(offline.destination);
    source.start(0);
    return offline.startRendering();
  }

  private onStretchTime = (time: number) => {
    if (!Number.isFinite(time)) return;

    this.liveInputTime = time;
    this.lastPositionUpdate = this.ctx?.currentTime ?? 0;

    if (
      this.playing &&
      !this.loop &&
      this.raw &&
      time >= this.raw.duration
    ) {
      this.finishPlayback();
    }
  };

  private finishPlayback() {
    if (!this.playing) return;

    this.offset = 0;
    this.liveInputTime = 0;
    this.elapsedOffset = 0;

    if (this.stretchNode) {
      void this.stretchNode.stop().catch(() => {});
    }

    this.playing = false;
  }

  private applyTiming(p: Values) {
    if (!this.ctx || !this.stretchNode || !this.playing) return;

    const currentPosition = this.position();
    const elapsed = this.elapsed();

    this.offset = currentPosition;
    this.liveInputTime = currentPosition;
    this.lastPositionUpdate = this.ctx.currentTime;
    this.elapsedOffset = elapsed;
    this.started = this.ctx.currentTime;
    this.speed = p.Speed;

    // Signalsmith's scheduler continues from the current input position.
    // Omitting "input" prevents a seek or restart when the rate changes.
    void this.stretchNode
      .schedule({
        rate: p.Speed,
        semitones: p.Pitch + p.Cents / 100,
        formantCompensation: !!p.Formants,
      })
      .catch((e) => {
        this.reportError("Could not update real-time audio: " + String(e));
      });
  }

  get playingTime() {
    return this.elapsed();
  }

  elapsed() {
    if (!this.playing || !this.ctx) return this.elapsedOffset;
    return (
      this.elapsedOffset + Math.max(0, this.ctx.currentTime - this.started)
    );
  }

  setRegion(region: number[]) {
    this.region = region;
  }

  setLoop(enabled: boolean) {
    const wasPlaying = this.playing;
    const position = this.position();
    const elapsed = this.elapsed();

    if (wasPlaying) this.pause();

    this.loop = enabled;
    this.offset = position;
    this.liveInputTime = position;
    this.elapsedOffset = elapsed;

    if (wasPlaying) this.play();
  }

  reset() {
    this.pause();
    this.offset = 0;
    this.liveInputTime = 0;
    this.elapsedOffset = 0;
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
      const updateAge = this.ctx.currentTime - this.lastPositionUpdate;
      if (updateAge <= 0.12) {
        t = this.liveInputTime;
      } else {
        t =
          this.offset +
          Math.max(0, this.ctx.currentTime - this.started) * this.speed;
      }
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
    const elapsed = this.elapsed();
    const position = this.position();

    this.offset = position;
    this.liveInputTime = position;
    this.lastPositionUpdate = this.ctx?.currentTime ?? 0;
    this.elapsedOffset = elapsed;
    this.playing = false;

    if (this.stretchNode) {
      void this.stretchNode.stop().catch((e) => {
        console.warn("Could not stop real-time audio", e);
      });
    }
  }

  seek(t: number) {
    const wasPlaying = this.playing;
    this.pause();

    this.offset = clamp(t, 0, this.raw?.duration || 0);
    this.liveInputTime = this.offset;
    this.elapsedOffset = this.offset / Math.max(0.01, this.speed);

    if (wasPlaying) this.play();
  }

  play() {
    if (
      !this.ready ||
      !this.stretchNode ||
      !this.ctx ||
      !this.graph ||
      !this.raw
    ) {
      return;
    }

    if (this.playing) this.pause();
    void this.ctx.resume();

    const [a, b] = this.region.length
      ? this.region
      : [0, this.raw.duration];

    if (
      this.offset >= this.raw.duration ||
      (this.loop && (this.offset < a || this.offset >= b))
    ) {
      this.offset = this.loop ? a : 0;
      this.liveInputTime = this.offset;
      this.elapsedOffset = this.offset / Math.max(0.01, this.speed);
    }

    const p = timing(this.state);
    this.speed = p.Speed;
    this.liveInputTime = this.offset;
    this.lastPositionUpdate = this.ctx.currentTime;

    const output = this.ctx.currentTime + Math.max(0.025, this.stretchLatency);
    this.started = output;
    this.playing = true;

    void this.stretchNode
      .schedule({
        active: true,
        input: this.offset,
        output,
        rate: p.Speed,
        semitones: p.Pitch + p.Cents / 100,
        formantCompensation: !!p.Formants,
        loopStart: this.loop && b > a ? a : 0,
        loopEnd: this.loop && b > a ? b : 0,
      })
      .catch((e) => {
        this.playing = false;
        this.reportError("Could not start real-time audio: " + String(e));
      });
  }

  sync(
    raw: AudioBuffer,
    s: Chain,
    status: (msg: string) => void,
    error: (msg: string) => void,
  ) {
    if (!this.ctx || !this.monitor) return;

    this.reportError = error;

    const rawChanged = raw !== this.raw;
    const timeChanged = timingKey(this.state) !== timingKey(s);
    const rebuild = !this.graph || structure(s) !== structure(this.state);
    const resume = this.playing || this.resumePending;

    this.state = s;

    // A parameter change must not stop playback. Only a new source buffer or
    // an actual effect-topology change needs the graph to be rebuilt.
    if ((rawChanged || rebuild) && this.playing) {
      this.pause();
    }

    if (rebuild) {
      if (this.stretchNode && this.connectedGraph) {
        try {
          this.stretchNode.disconnect(this.connectedGraph.input);
        } catch {
          // The graph may already be disposed.
        }
        this.connectedGraph = undefined;
      }

      this.graph?.dispose();
      this.graph = new Graph(this.ctx, s);
      this.graph.output.connect(this.monitor);
      this.graph.output.connect(this.split!);
      this.connectStretch();
    } else {
      this.graph?.update(s, !this.playing);
    }

    this.speed = timing(s).Speed;

    if (!rawChanged) {
      if (timeChanged && this.ready && this.stretchNode && this.playing) {
        this.applyTiming(timing(s));
      } else if (rebuild && resume && this.ready) {
        this.play();
      }
      return;
    }

    // Preparing audio is now needed only when a new/edited source buffer is
    // loaded. Speed and pitch changes are applied to the live worklet.
    this.resumePending = resume;
    this.raw = raw;
    this.buffer = raw;
    this.ready = false;
    this.offset = Math.min(this.offset, raw.duration);
    this.liveInputTime = this.offset;

    const id = ++this.revision;
    clearTimeout(this.timer);
    status("Preparing audio…");

    this.releaseStretchNode();

    const task = this.bufferQueue.then(async () => {
      if (id !== this.revision || !this.ctx) return;

      const prepared = await this.resampleForContext(raw, this.ctx.sampleRate);
      if (id !== this.revision || !this.ctx) return;

      const factory = (
        window as unknown as { SignalsmithStretch?: StretchFactory }
      ).SignalsmithStretch;

      if (!factory) {
        throw Error("Real-time stretch engine did not load. Reload and retry.");
      }

      const node = await factory(this.ctx, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [prepared.numberOfChannels],
      });

      if (id !== this.revision || !this.ctx) {
        node.disconnect();
        node.port.close();
        return;
      }

      this.stretchNode = node;
      this.connectedGraph = undefined;
      this.connectStretch(node);

      await node.setUpdateInterval(0.025, this.onStretchTime);
      this.stretchLatency = await node.latency();

      if (id !== this.revision || node !== this.stretchNode) {
        if (node === this.stretchNode) this.releaseStretchNode();
        else {
          node.disconnect();
          node.port.close();
        }
        return;
      }

      const channels = Array.from(
        { length: prepared.numberOfChannels },
        (_, i) => prepared.getChannelData(i).slice(),
      );
      const transfer = channels.map(
        (channel) => channel.buffer as ArrayBuffer,
      );

      await node.addBuffers(channels, transfer);

      if (id !== this.revision || node !== this.stretchNode) {
        if (node === this.stretchNode) this.releaseStretchNode();
        else {
          node.disconnect();
          node.port.close();
        }
        return;
      }

      this.offset = Math.min(this.offset, raw.duration);
      this.liveInputTime = this.offset;
      this.lastPositionUpdate = this.ctx.currentTime;
      this.ready = true;
      this.speed = timing(this.state).Speed;
      this.resumePending = false;
      status("");

      if (resume) this.play();
    });

    this.bufferQueue = task.catch(() => {});

    void task.catch((e) => {
      if (id !== this.revision) return;

      this.releaseStretchNode();
      this.raw = undefined;
      this.buffer = undefined;
      this.ready = false;
      this.resumePending = false;
      status("");
      error("Could not prepare real-time audio: " + String(e));
    });
  }

  clear() {
    this.resumePending = false;
    this.pause();
    this.offset = 0;
    this.liveInputTime = 0;
    this.elapsedOffset = 0;

    this.releaseStretchNode();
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
  if (!/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i.test(file.name))
    throw Error("Unsupported file format. Choose an audio file.");
  if (file.size > 300e6)
    throw Error("File exceeds the 300 MB local import limit.");
  const { parseBlob } = await import("music-metadata");
  let metadata;
  try {
    metadata = await parseBlob(file);
  } catch (e) {
    console.warn("Cannot read embedded tags", e);
  }
  const rate = metadata?.format.sampleRate || 48000;
  if ((metadata?.format.duration || 0) * rate > 55000000)
    throw Error(
      "Recording exceeds the local PCM memory budget. Choose a shorter recording.",
    );
  const b = await new OfflineAudioContext(2, 1, rate).decodeAudioData(
    await file.arrayBuffer(),
  );
  if (!b.length || b.numberOfChannels > 2)
    throw Error("Only mono and stereo files are supported.");
  const m = metadata?.common,
    pic = m?.picture?.[0];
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
      pic && /^image\/(png|jpeg)$/.test(pic.format) && pic.data.length < 6e6
        ? new Blob([new Uint8Array(pic.data)], { type: pic.format })
        : undefined,
    rateKnown: !!metadata?.format.sampleRate,
  };
}
