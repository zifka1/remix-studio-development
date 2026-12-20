import assert from "node:assert/strict";
import { open } from "./browser.mjs";
import { parseBuffer } from "music-metadata";
import fs from "node:fs/promises";
const { page, browser } = await open();
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const sr = 44100,
  n = sr * 5,
  wav = Buffer.alloc(n * 4 + 44);
wav.write("RIFF");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(n * 4, 40);
for (let i = 0; i < n; i++) {
  const x = Math.round(Math.sin((i * 2 * Math.PI * 630) / sr) * 4000);
  wav.writeInt16LE(x, 44 + i * 4);
  wav.writeInt16LE(-x / 2, 46 + i * 4);
}
const btn = (name) => page.getByRole("button", { name, exact: true }).first(),
  click = async (name) => btn(name).click(),
  wait = (ms) => page.waitForTimeout(ms),
  band = (i) => page.locator(`[data-band="${i}"]`),
  q = page.locator("input[aria-label=q]"),
  value = async () => Number(await q.inputValue()),
  coord = async (loc) => {
    const box = await loc.boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  },
  filter = async (i) => page.evaluate((i) => window.nodes[i].Q.value, i);
try {
  await page.addInitScript(() => {
    window.nodes = [];
    const Native = window.BiquadFilterNode;
    window.BiquadFilterNode = class extends Native {
      constructor(c, o) {
        super(c, o);
        if (c instanceof AudioContext) window.nodes.push(this);
      }
    };
  });
  await page.goto(process.env.URL || "http://localhost:3000");
  await wait(400);
  assert.equal(await page.locator("canvas").count(), 0);
  assert.ok(await btn("Play").isDisabled());
  assert.ok(await btn("Export").isDisabled());
  await page
    .locator('input[aria-label="Audio file"]')
    .setInputFiles({ name: "signal.wav", mimeType: "audio/wav", buffer: wav });
  await page.locator(".wave canvas").waitFor();
  await click("Play");
  await wait(500);
  assert.notEqual(await page.locator(".clock b").innerText(), "00:00.000");
  await click("Pause");
  console.log("Empty, import, play, pause OK");
  await click("Zoom in");
  await page.getByLabel("Horizontal scroll").waitFor();
  await click("Fit track");
  await click("Loop");
  await click("Loop");
  await click("Equalizer");
  await band(3).hover();
  assert.match(await band(3).getAttribute("title"), /Band 4/);
  const mouse = page.mouse;
  await mouse.down();
  await mouse.move(...(await coord(band(3))).map((v, i) => v - (i ? 24 : 0)));
  await mouse.up();
  await wait(700);
  const before = await band(3).getAttribute("title");
  console.log("drag", before);
  assert.doesNotMatch(before, /· 0 dB/);
  const curve = () => page.locator(".plot polyline").getAttribute("points"),
    shape = await curve();
  await band(3).hover();
  await mouse.down();
  await page.evaluate(() => {
    window.canceled = [];
    window.addEventListener(
      "wheel",
      (ev) => queueMicrotask(() => window.canceled.push(ev.defaultPrevented)),
      { capture: true },
    );
  });
  await mouse.wheel(0, -100);
  await wait(180);
  const up = await value();
  assert.ok(up > 1);
  assert.notEqual(await curve(), shape);
  assert.equal(
    +(await page.locator(".eq [role=slider]").getAttribute("aria-valuenow")),
    up,
  );
  assert.ok(Math.abs((await filter(3)) - up) < 0.001);
  await mouse.wheel(0, 100);
  await wait(120);
  assert.ok((await value()) < up);
  await mouse.wheel(0, -100);
  await wait(120);
  await mouse.move(10, 10);
  await mouse.up();
  await mouse.wheel(0, -100);
  await wait(120);
  assert.equal(await value(), up);
  assert.deepEqual(
    await page.evaluate(() => [window.canceled[0], window.canceled.at(-1)]),
    [true, false],
  );
  assert.equal(
    (await band(3).getAttribute("title")).split(" · Q")[0],
    before.split(" · Q")[0],
  );
  await click("Undo");
  assert.equal(await value(), 1);
  await click("Redo");
  assert.equal(await value(), up);
  await band(4).hover();
  await mouse.down();
  await mouse.wheel(0, -120);
  await wait(120);
  await mouse.up();
  assert.ok(Math.abs((await filter(4)) - up) < 0.001);
  await q.fill("2.5");
  await q.blur();
  await wait(150);
  assert.equal(
    +(await page.locator(".eq [role=slider]").getAttribute("aria-valuenow")),
    2.5,
  );
  assert.ok(Math.abs((await filter(4)) - 2.5) < 0.001);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const [x, y] = await coord(page.locator(".eq [role=slider]"));
  for (const [type, dy] of [
    ["touchStart", 0],
    ["touchMove", -18],
    ["touchEnd", 0],
  ])
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy }],
    });
  await wait(150);
  assert.ok((await value()) > 2.5);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  console.log(
    "EQ drag, frequency/gain lock, wheel, graph, DSP Q, outside release, undo/redo, touch OK",
  );
  await click("Play");
  await band(5).hover();
  await mouse.down();
  await mouse.wheel(0, -100);
  await wait(200);
  await mouse.up();
  assert.ok(Math.abs((await filter(5)) - (await value())) < 0.002);
  await click("Stop");
  const canvas = page.locator(".wave canvas"),
    [cx, cy] = await coord(canvas);
  await mouse.move(cx - 50, cy);
  await mouse.down();
  await mouse.move(cx + 60, cy);
  await mouse.up();
  await click("Waveform Tools");
  await click("Crop");
  await wait(300);
  assert.ok(!(await page.locator(".clock").innerText()).includes("05.000"));
  await click("Undo");
  await wait(250);
  assert.match(await page.locator(".clock").innerText(), /05.000/);
  await click("Metadata");
  await page.getByLabel("Title", { exact: true }).fill("Rendered Signal");
  await page
    .locator('input[accept="image/png,image/jpeg"]')
    .setInputFiles({
      name: "image.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
  await click("Close");
  await page.keyboard.press("Control+s");
  await page.getByText("Saved", { exact: true }).waitFor();
  await click("Audio Analyzer");
  await click("Analyze audio");
  await page.getByText("Sample peak", { exact: true }).waitFor();
  await click("Close");
  console.log("Metadata, save and analysis OK");
  for (const fmt of ["MP3", "WAV"]) {
    await click("Export");
    await page.locator("dialog select").first().selectOption(fmt);
    await click("Render " + fmt);
    const dl = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Download signal/ }).click();
    const file = await fs.readFile(await (await dl).path()),
      meta = await parseBuffer(file);
    console.log(
      fmt,
      meta.format.sampleRate,
      meta.format.duration,
      meta.common.title,
      meta.common.picture?.length,
    );
    assert.equal(meta.format.numberOfChannels, 2);
    assert.equal(meta.format.sampleRate, sr);
    if (fmt === "MP3") {
      assert.equal(meta.common.title, "Rendered Signal");
      assert.ok(meta.common.picture?.length);
    }
    const stats = await page.evaluate(async (base64) => {
      const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(
        Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer,
      );
      return [
        b.duration,
        b.getChannelData(0).reduce((v, x) => Math.max(v, Math.abs(x)), 0),
      ];
    }, file.toString("base64"));
    console.log("seconds and peak", stats);
    assert.ok(Math.abs(stats[0] - 5) < 0.1 && stats[1] > 0.16 && stats[1] < 1);
    await click("Close");
  }
  console.log("reloading");
  page.on("crash", () => console.log("crash"));
  page.on("dialog", (d) => {
    console.log("dialog", d.message());
    void d.accept();
  });
  await page.reload({ timeout: 10000 });
  console.log("reloaded");
  await wait(400);
  await click("Recent Projects");
  await page.locator("dialog .row button").first().click();
  await page.locator(".wave canvas").waitFor();
  await click("Presets");
  console.log("applying");
  await click("Nightcore");
  await wait(1200);
  await click("Play");
  await wait(300);
  await click("Pause");
  assert.deepEqual(errors, []);
  console.log("Restore and pitch preset OK");
} catch (err) {
  console.error(err);
  console.log(
    (
      await page
        .locator("body")
        .innerText({ timeout: 1200 })
        .catch(() => "")
    ).slice(-500),
  );
  throw err;
} finally {
  await browser.close();
}
