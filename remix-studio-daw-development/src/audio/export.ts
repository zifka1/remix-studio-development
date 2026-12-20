import { render } from "./graph";
import { Project } from "./model";
import type { Output } from "./encode.worker";
export async function encode(
  b: AudioBuffer,
  p: Project,
  o: Output,
  progress: (msg: string) => void,
  signal: AbortSignal,
) {
  if (o.rate * b.duration > 55e6)
    throw Error(
      "Render exceeds the memory budget. Choose a lower rate or shorter range.",
    );
  progress("Rendering effects…");
  const out = await render(b, p.chain, o.rate);
  signal.throwIfAborted();
  progress("Encoding…");
  const worker = new Worker(new URL("./encode.worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    const file = await new Promise<Blob>((resolve, reject) => {
      signal.onabort = () => reject(Error("Canceled"));
      worker.onerror = (e) => reject(Error(e.message));
      worker.onmessage = ({ data }) =>
        typeof data === "number"
          ? progress(`Encoding ${Math.round(data * 100)}%`)
          : typeof data === "string"
            ? reject(Error(data))
            : resolve(data);
      const samples = [
        out.getChannelData(0).slice(),
        out.getChannelData(1).slice(),
      ];
      worker.postMessage(
        { samples, o, t: p.tags, art: p.art },
        samples.map((x) => x.buffer),
      );
    });
    progress("Verifying audio…");
    const check = await new OfflineAudioContext(2, 1, o.rate).decodeAudioData(
      await file.arrayBuffer(),
    );
    if (
      check.numberOfChannels !== 2 ||
      Math.abs(check.duration - out.duration) > 0.15
    )
      throw Error("Output verification failed");
    signal.throwIfAborted();
    return file;
  } finally {
    worker.terminate();
  }
}
