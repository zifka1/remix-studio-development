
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
  if (o.rate * b.duration > 55e6) {
    throw Error(
      "Render exceeds the memory budget. Choose a lower rate or shorter range.",
    );
  }

  signal.throwIfAborted();
  progress("Rendering effects…");

  let rendered: AudioBuffer | undefined;
  let worker: Worker | undefined;

  try {
    rendered = await render(b, p.chain, o.rate);

    signal.throwIfAborted();

    const expectedDuration = rendered.duration;

    // Create only the two transferable PCM arrays required by the encoder.
    const samples = [
      rendered.getChannelData(0).slice(),
      rendered.getChannelData(1).slice(),
    ];

    // Release the AudioBuffer reference before encoding starts.
    rendered = undefined;

    progress("Encoding…");

    worker = new Worker(
      new URL("./encode.worker.ts", import.meta.url),
      { type: "module" },
    );

    const file = await new Promise<Blob>((resolve, reject) => {
      const onAbort = () => {
        reject(Error("Canceled"));
      };

      const cleanup = () => {
        signal.removeEventListener("abort", onAbort);
      };

      signal.addEventListener("abort", onAbort, { once: true });

      if (signal.aborted) {
        cleanup();
        reject(Error("Canceled"));
        return;
      }

      worker!.onerror = (event) => {
        cleanup();
        reject(Error(event.message));
      };

      worker!.onmessage = ({ data }) => {
        if (typeof data === "number") {
          progress(`Encoding ${Math.round(data * 100)}%`);
          return;
        }

        cleanup();

        if (typeof data === "string") {
          reject(Error(data));
        } else {
          resolve(data as Blob);
        }
      };

      try {
        // Transfer ownership instead of cloning the PCM arrays.
        worker!.postMessage(
          { samples, o, t: p.tags, art: p.art },
          samples.map((channel) => channel.buffer),
        );
      } catch (error) {
        cleanup();
        reject(
          error instanceof Error ? error : Error(String(error)),
        );
      }
    });

    signal.throwIfAborted();
    progress("Verifying audio…");

    // Check container metadata instead of decoding the entire export
    // into another large AudioBuffer.
    const { parseBlob } = await import("music-metadata");
    const metadata = await parseBlob(file, { duration: true });

    const channels = metadata.format.numberOfChannels;
    const duration = metadata.format.duration;

    if (
      channels !== 2 ||
      typeof duration !== "number" ||
      !Number.isFinite(duration) ||
      Math.abs(duration - expectedDuration) > 0.15
    ) {
      throw Error("Output verification failed");
    }

    signal.throwIfAborted();

    return file;
  } finally {
    rendered = undefined;
    worker?.terminate();
  }
}
