import { createMp3Encoder } from "wasm-media-encoders";
import { ID3Writer } from "browser-id3-writer";
import { clamp, Project } from "./model";
export type Output = {
  format: string;
  rate: number;
  depth: number;
  bitrate: number;
  normalize: boolean;
  vbr: boolean;
};
function wav(samples: Float32Array[], rate: number, bits: number) {
  const bytes = bits / 8,
    size = samples[0].length * bytes * 2,
    buf = new ArrayBuffer(size + 44),
    v = new DataView(buf);
  const text = (i: number, t: string) =>
    new Uint8Array(buf, i, t.length).set(new TextEncoder().encode(t));
  text(0, "RIFF");
  v.setUint32(4, size + 36, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true);
  v.setUint16(22, 2, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * bytes * 2, true);
  v.setUint16(32, bytes * 2, true);
  v.setUint16(34, bits, true);
  text(36, "data");
  v.setUint32(40, size, true);
  let pos = 44;
  for (let i = 0; i < samples[0].length; i++) {
    for (const ch of samples) {
      const x = ch[i];
      if (bits === 32) v.setFloat32(pos, x, true);
      else {
        const n = Math.round(clamp(x, -1, 1) * (2 ** (bits - 1) - 1));
        v.setInt16(pos, n, true);
        if (bits === 24) v.setInt8(pos + 2, n >> 16);
      }
      pos += bytes;
    }
    if (i % 65536 === 0) postMessage(i / samples[0].length);
  }
  return new Blob([buf], { type: "audio/wav" });
}
async function mp3(
  samples: Float32Array[],
  o: Output,
  t: Project["tags"],
  art?: Blob,
) {
  const enc = await createMp3Encoder();
  enc.configure({
    channels: 2,
    sampleRate: o.rate,
    outputSampleRate: o.rate as 44100 | 48000,
    ...(o.vbr
      ? { vbrQuality: 2 }
      : { bitrate: o.bitrate as 128 | 160 | 192 | 256 | 320 }),
  });
  const parts: BlobPart[] = [];
  for (let i = 0; i < samples[0].length; i += 11520) {
    parts.push(
      new Uint8Array(enc.encode(samples.map((a) => a.subarray(i, i + 11520)))),
    );
    if (i % 115200 === 0) postMessage(i / samples[0].length);
  }
  parts.push(new Uint8Array(enc.finalize()));
  const w = new ID3Writer(await new Blob(parts).arrayBuffer());
  if (t.Title) w.setFrame("TIT2", t.Title);
  if (t.Artist) w.setFrame("TPE1", [t.Artist]);
  if (t.Album) w.setFrame("TALB", t.Album);
  if (t["Album Artist"]) w.setFrame("TPE2", t["Album Artist"]);
  if (t.Genre) w.setFrame("TCON", [t.Genre]);
  if (+t.Year) w.setFrame("TYER", +t.Year);
  if (t["Track Number"]) w.setFrame("TRCK", t["Track Number"]);
  if (t["Disc Number"]) w.setFrame("TPOS", t["Disc Number"]);
  if (t.Composer) w.setFrame("TCOM", [t.Composer]);
  if (t.Comment) w.setFrame("COMM", { description: "", text: t.Comment });
  if (t.Copyright) w.setFrame("TCOP", t.Copyright);
  if (art)
    w.setFrame("APIC", {
      type: 3,
      data: await art.arrayBuffer(),
      description: "Front cover",
    });
  w.addTag();
  return w.getBlob();
}
self.onmessage = async ({
  data,
}: {
  data: { samples: Float32Array[]; o: Output; t: Project["tags"]; art?: Blob };
}) => {
  try {
    const { samples, o, t, art } = data;
    let peak = 0;
    for (const ch of samples)
      for (const x of ch) peak = Math.max(peak, Math.abs(x));
    if (!Number.isFinite(peak)) throw Error("Non-finite signal");
    if (o.normalize && peak)
      for (const ch of samples)
        for (let i = 0; i < ch.length; i++) ch[i] *= 0.89125 / peak;
    else if (peak > 1.00001 && !(o.format === "WAV" && o.depth === 32))
      throw Error(
        "Output clips. Lower the master level, enable the limiter or normalize.",
      );
    postMessage(
      o.format === "WAV"
        ? wav(samples, o.rate, o.depth)
        : await mp3(samples, o, t, art),
    );
  } catch (e) {
    postMessage(String(e));
  }
};
