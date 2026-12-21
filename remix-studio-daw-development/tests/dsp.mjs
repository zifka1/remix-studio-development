
import http from "node:http";
import { open } from "./browser.mjs";
import { build } from "esbuild";
import fs from "node:fs";
import assert from "node:assert/strict";

const { browser, page } = await open();

try {
  const server = http
    .createServer((req, res) => {
      res.setHeader(
        "Content-Type",
        req.url.endsWith(".js") ? "application/javascript" : "text/html",
      );
      res.end(
        req.url.endsWith(".js") ? fs.readFileSync("public/dynamics.js") : "ok",
      );
    })
    .listen(0);

  server.unref();

  await page.goto(`http://localhost:${server.address().port}/`);

  await page.addScriptTag({
    content: fs.readFileSync("public/stretch.js", "utf8"),
  });

  const src = await build({
    stdin: {
      contents: `export * from './src/audio/graph';export * from './src/audio/model'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    globalName: "api",
    write: false,
  });

  await page.addScriptTag({ content: src.outputFiles[0].text });

  const results = await page.evaluate(async () => {
    const { render, clean, fx, edit } = window.api;

    const b = new AudioBuffer({
        length: 48000,
        sampleRate: 48000,
        numberOfChannels: 2,
      }),
      l = b.getChannelData(0),
      r = b.getChannelData(1);

    const peak = (buffer, i = 0, j = buffer.length, ch = 0) =>
      buffer
        .getChannelData(ch)
        .subarray(i, j)
        .reduce((m, x) => Math.max(m, Math.abs(x)), 0);

    const run = (...rack) => render(b, { ...clean(), rack }, 48000);

    const tests = {};

    tests.silence = peak(await run()) === 0;

    for (let i = 0; i < l.length; i++)
      l[i] = r[i] = 0.4 * Math.sin((2 * Math.PI * 100 * i) / 48000);

    tests.neutral = Math.abs(peak(await run()) - 0.4) < 0.001;
    tests.bass = peak(await run(fx("Bass Boost", { Boost: 6 }))) > 0.76;

    const eq = clean();
    eq.bands[1].gain = -12;
    tests.eq = peak(await render(b, eq, 48000), 20000) < 0.12;

    tests.limiter =
      peak(await run(fx("Limiter", { Input: 18, Ceiling: -6 }))) < 0.502;

    tests.compressor = peak(await run(fx("Compressor")), 24000) < 0.3;
    tests.stereo = peak(await run(fx("Stereo", { Balance: 100 }))) === 0;

    tests.fade = peak(edit(b, { op: "Fade out", a: 0, b: 1 }), 46000) < 0.02;

    const pitch = await run(fx("Speed & Pitch", { Pitch: 12 }));

    const cycles = pitch
      .getChannelData(0)
      .reduce((m, x, i, a) => m + +(a[i - 1] < 0 && x >= 0), 0);

    tests.pitch = pitch.length === 48000 && Math.abs(cycles - 200) < 10;

    tests.speed =
      (await run(fx("Speed & Pitch", { Speed: 1.5 }))).length === 32000;

    const gain = fx("Bass Boost", { Boost: 10 });
    const clip = fx("Clipper", { Ceiling: -9 });

    tests.order =
      peak(await run(clip, gain)) > peak(await run(gain, clip)) + 0.1;

    // Clipper Drive test with a moderate input signal.
    for (let i = 0; i < l.length; i++)
      l[i] = r[i] = 0.2 * Math.sin((2 * Math.PI * 997 * i) / 48000);

    const lowDrive = await run(
      fx("Clipper", {
        Drive: 0,
        Ceiling: -1,
        Oversample: 0,
      }),
    );

    const highDrive = await run(
      fx("Clipper", {
        Drive: 24,
        Ceiling: -1,
        Oversample: 0,
      }),
    );

    tests.clipperDrive = peak(highDrive) > peak(lowDrive) + 0.4;

    // Test the final output ceiling with several oversampling modes.
    for (let i = 0; i < l.length; i++)
      l[i] = r[i] = 1.5 * Math.sin((2 * Math.PI * 997 * i) / 48000);

    for (const ceilingDb of [-1, -6, -12, -18]) {
      for (const oversample of [0, 1, 2]) {
        const output = await run(
          fx("Clipper", {
            Drive: 30,
            Ceiling: ceilingDb,
            Oversample: oversample,
          }),
        );

        const target = 10 ** (ceilingDb / 20);
        const outputPeak = peak(output);

        tests[`clipperCeiling_${ceilingDb}_${oversample}`] =
          Number.isFinite(outputPeak) &&
          outputPeak <= target + 0.001 &&
          outputPeak > target * 0.5;
      }
    }

    // Restore the signal for the remaining DSP tests.
    l.fill(0);
    r.fill(0);
    l[100] = 1;

    tests.delay = peak(await run(fx("Delay")), 12090, 12110) > 0.01;
    tests.reverb = peak(await run(fx("Reverb")), 5000) > 0.0001;
    tests.bypass = peak(await run(fx("Delay", {}, false)), 11000) === 0;

    let seed = 17;

    for (let i = 0; i < l.length; i++) {
      seed = Math.imul(seed, 16807) >>> 0;
      l[i] = seed / 4294967296 - 0.5;
      r[i] = -l[i];
    }

    const normalized = await run(
      fx("Multiband", {
        "Low Ratio": 1,
        "Mid Ratio": 1,
        "High Ratio": 1,
      }),
    );

    tests.multibandNull = normalized
      .getChannelData(0)
      .every((x, i) => Math.abs(x - l[i]) < 1e-5);

    tests.monoNull = peak(await run(fx("Stereo", { Mono: 1 }))) < 1e-6;

    tests.fadeIn =
      peak(edit(b, { op: "Fade in", a: 0, b: 1 }), 0, 100) < 0.01;

    // A short fade must affect only its configured duration.
    const constant = new AudioBuffer({
      numberOfChannels: 1,
      sampleRate: 48000,
      length: 48000,
    });
    constant.getChannelData(0).fill(1);

    const fadeInShort = edit(constant, {
      op: "Fade in",
      a: 0,
      b: 1,
      duration: 0.25,
    }).getChannelData(0);
    const fadeOutShort = edit(constant, {
      op: "Fade out",
      a: 0,
      b: 1,
      duration: 0.25,
    }).getChannelData(0);

    tests.fadeInDuration =
      Math.abs(fadeInShort[6000] - 0.5) < 0.002 &&
      Math.abs(fadeInShort[24000] - 1) < 0.0001 &&
      Math.abs(fadeInShort[47999] - 1) < 0.0001;

    tests.fadeOutDuration =
      Math.abs(fadeOutShort[24000] - 1) < 0.0001 &&
      Math.abs(fadeOutShort[42000] - 0.5) < 0.002 &&
      Math.abs(fadeOutShort[47999]) < 0.0001;

    tests.fadeLegacy =
      Math.abs(
        edit(constant, { op: "Fade in", a: 0, b: 1 }).getChannelData(0)[24000] -
          0.5,
      ) < 0.002;

    tests.crop = edit(b, { op: "Crop", a: 0.5, b: 1 }).length === 24000;
    tests.remove = edit(b, { op: "Delete", a: 0.1, b: 0.2 }).length === 43200;

    tests.reverse =
      edit(b, { op: "Reverse", a: 0, b: 1 }).getChannelData(0)[0] ===
      l[47999];

    const long = new AudioBuffer({
      numberOfChannels: 1,
      sampleRate: 44100,
      length: 44100 * 120,
    });

    long.getChannelData(0)[long.length - 40] = 0.25;

    const last = await render(long, clean(), 44100);

    tests.longSignal =
      last.length === long.length && peak(last, last.length - 50) > 0.24;

    return tests;
  });

  console.log(results);

  assert.ok(Object.values(results).every(Boolean));
} finally {
  await browser.close();
}
