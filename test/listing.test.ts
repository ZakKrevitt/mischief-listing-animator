// Offline tests for the listing animator: framing, moves, the listing folder, the slideshow plan
// and the web server. mischief is faked, so nothing is fetched or billed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import type { MischiefRequest, MischiefResult, VideoJob } from "../src/mischief.ts";
import { cropBox, framePhoto, parseFraming } from "../src/app/frame.ts";
import { KEEP_THE_ROOM, MOVES, movePrompt } from "../src/app/moves.ts";
import { animateListing, clipIsStale, exportSlideshow, ListingStore, priceListing } from "../src/app/listing.ts";
import { hasFfmpeg, labelPng, planSlideshow, renderSlideshow, slideshowArgs, videoSeconds } from "../src/app/slideshow.ts";
import { createApp } from "../src/app/server.ts";

/** A 4:3 room: a dark left half, a light right half and a dark ceiling band, so a crop shows what it took. */
async function room(width = 800, height = 600, tint = "#e8e4da"): Promise<Uint8Array> {
  const left = await sharp({ create: { width: width / 2, height, channels: 3, background: "#203020" } }).png().toBuffer();
  const ceiling = await sharp({ create: { width, height: Math.round(height / 8), channels: 3, background: "#101018" } }).png().toBuffer();
  return new Uint8Array(
    await sharp({ create: { width, height, channels: 3, background: tint } })
      .composite([{ input: left, left: 0, top: 0 }, { input: ceiling, left: 0, top: 0 }])
      .jpeg()
      .toBuffer(),
  );
}

function fakeGenerate() {
  const requests: MischiefRequest[] = [];
  const generate = async (req: MischiefRequest, opts: { onUpdate?: (j: VideoJob) => void } = {}): Promise<MischiefResult> => {
    requests.push(req);
    opts.onUpdate?.({ id: `job-${requests.length}`, polling_url: "", status: "pending" });
    await new Promise((r) => setTimeout(r, 2));
    return { job: { id: `job-${requests.length}`, polling_url: "", status: "completed" }, video: new Uint8Array([0, 0, 0, 24]), costUsd: 0.05, estimatedCostUsd: 0.05, wallTimeMs: 1, request: { prompt: req.prompt, duration: 5, resolution: "720p" } };
  };
  return { generate, requests };
}

const temp = () => mkdtemp(join(tmpdir(), "listing-"));

// Framing

test("cropBox slides a 16:9 window across a 4:3 photo", () => {
  assert.deepEqual(cropBox(800, 600, 0.5, 0), { left: 0, top: 0, width: 800, height: 450 });
  assert.deepEqual(cropBox(800, 600, 0.5, 0.5), { left: 0, top: 75, width: 800, height: 450 });
  assert.deepEqual(cropBox(800, 600, 0.5, 1), { left: 0, top: 150, width: 800, height: 450 });
  // A panorama slides left and right instead.
  assert.deepEqual(cropBox(3000, 1000, 0, 0.5), { left: 0, top: 0, width: 1778, height: 1000 });
  assert.deepEqual(cropBox(3000, 1000, 1, 0.5), { left: 1222, top: 0, width: 1778, height: 1000 });
  assert.deepEqual(cropBox(800, 600, 7, -3), cropBox(800, 600, 1, 0), "out-of-range positions are clamped");
});

test("parseFraming accepts crop and pad and refuses the rest", () => {
  assert.deepEqual(parseFraming({ mode: "crop", x: 0.2, y: 1 }), { mode: "crop", x: 0.2, y: 1 });
  assert.deepEqual(parseFraming({ mode: "pad", x: 3 }), { mode: "pad" });
  assert.throws(() => parseFraming({ mode: "crop", x: 2, y: 0 }), /between 0 and 1/);
  assert.throws(() => parseFraming({ mode: "zoom" }), /Framing must be/);
  assert.throws(() => parseFraming(null), /Framing must be/);
});

test("framePhoto makes an exact 16:9 frame: crop keeps the chosen part, pad keeps all of it", async () => {
  const photo = await sharp({ create: { width: 900, height: 1200, channels: 3, background: "#ffffff" } })
    .composite([{ input: await sharp({ create: { width: 900, height: 300, channels: 3, background: "#000000" } }).png().toBuffer(), left: 0, top: 0 }])
    .jpeg()
    .toBuffer();
  const top = await sharp(await framePhoto(new Uint8Array(photo), { mode: "crop", x: 0.5, y: 0 }, "720p")).raw().toBuffer({ resolveWithObject: true });
  assert.equal(`${top.info.width}x${top.info.height}`, "1280x720");
  assert.ok(top.data[0]! < 30, "a crop from the top includes the black band");
  const bottom = await sharp(await framePhoto(new Uint8Array(photo), { mode: "crop", x: 0.5, y: 1 }, "480p")).raw().toBuffer({ resolveWithObject: true });
  assert.equal(`${bottom.info.width}x${bottom.info.height}`, "832x480");
  assert.ok(bottom.data[0]! > 220, "a crop from the bottom does not");
  const pad = await sharp(await framePhoto(new Uint8Array(photo), { mode: "pad" }, "480p")).metadata();
  assert.equal(`${pad.width}x${pad.height}`, "832x480");
});

// Moves

test("every move prompt is camera only and ends by keeping the room", () => {
  assert.equal(MOVES.length, 4);
  for (const m of MOVES) {
    const p = movePrompt(m.id);
    assert.match(p, /camera/);
    assert.ok(p.endsWith(`${KEEP_THE_ROOM}.`));
  }
  assert.throws(() => movePrompt("zoom-out"), /Unknown move/);
});

// Listing folder

test("a listing keeps originals upright, one frame per photo, and defaults to a centred crop and push in", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const l = await store.create("Stone House!", [{ name: "a.jpg", bytes: await room() }, { name: "b.jpg", bytes: await room(1200, 800) }], new Date("2026-12-01T10:00:00Z"));
  assert.equal(l.id, "stone-house-20261201-100000");
  assert.deepEqual(l.photos.map((p) => [p.id, p.framing.mode, p.move, p.status]), [["p01", "crop", "push-in", "ready"], ["p02", "crop", "push-in", "ready"]]);
  assert.deepEqual(l.settings, { duration: 5, resolution: "720p" });
  const dir = store.dir(l.id);
  assert.ok(existsSync(join(dir, "photos/p01.jpg")) && existsSync(join(dir, "frames/p01.jpg")));
  assert.equal((await sharp(join(dir, "frames/p02.jpg")).metadata()).width, 832);
  assert.equal((await store.load(l.id)).photos.length, 2);
  await assert.rejects(store.create("x", []), /at least one photo/);
  await assert.rejects(store.create("x", [{ name: "x.jpg", bytes: new Uint8Array([1, 2, 3]) }]), /not a photo/);
  assert.throws(() => store.dir("../etc"), /No such listing/);
  await rm(root, { recursive: true });
});

test("animate: one clip per photo with its own frame and prompt; a rerun pays nothing", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const l = await store.create("Two rooms", [{ name: "a.jpg", bytes: await room() }, { name: "b.jpg", bytes: await room(800, 600, "#c0d0e0") }]);
  await store.updatePhoto(l, "p02", { move: "drift-left", framing: { mode: "crop", x: 0.5, y: 0 } });
  assert.deepEqual(await priceListing(store, l), { clips: 2, toPay: 2, cached: 0, totalUsd: 0.1 });
  const fake = fakeGenerate();
  const totals = await animateListing(store, l, { generate: fake.generate });
  assert.equal(fake.requests.length, 2);
  assert.match(fake.requests[1]!.prompt, /^Slow, smooth camera drift to the left/);
  assert.equal(fake.requests[0]!.resolution, "720p");
  assert.equal(fake.requests[0]!.duration, 5);
  assert.notDeepEqual(fake.requests[0]!.image, fake.requests[1]!.image, "each photo has its own frame");
  assert.equal(totals.costUsd, 0.1);
  const saved = await store.load(l.id);
  assert.ok(saved.photos.every((p) => p.status === "done" && p.clip && existsSync(join(store.dir(l.id), p.clip.file))));
  assert.equal(saved.photos[0]!.clip!.costUsd, 0.05);
  assert.equal(saved.lastRun!.totals!.done, 2);

  const again = fakeGenerate();
  const t2 = await animateListing(store, saved, { generate: again.generate });
  assert.equal(again.requests.length, 0);
  assert.equal(t2.cached, 2);
  assert.equal(t2.costUsd, 0);
  assert.equal((await store.load(l.id)).photos[0]!.clip!.costUsd, 0.05, "a reused clip keeps what it cost to make");
  await rm(root, { recursive: true });
});

test("changing framing marks the clip out of date; going back reuses the old clip for free", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const l = await store.create("One room", [{ name: "a.jpg", bytes: await room() }]);
  const fake = fakeGenerate();
  await animateListing(store, l, { generate: fake.generate, duration: 3, resolution: "480p" });
  const first = l.photos[0]!.clip!.file;
  await store.updatePhoto(l, "p01", { framing: { mode: "crop", x: 0.5, y: 1 } });
  assert.equal(clipIsStale(l.photos[0]!), true);
  assert.equal((await priceListing(store, l, { duration: 3, resolution: "480p" })).toPay, 1);
  await animateListing(store, l, { generate: fake.generate, duration: 3, resolution: "480p" });
  assert.equal(fake.requests.length, 2);
  assert.notEqual(l.photos[0]!.clip!.file, first, "the new clip does not overwrite the old one");
  await store.updatePhoto(l, "p01", { framing: { mode: "crop", x: 0.5, y: 0.5 } });
  await animateListing(store, l, { generate: fake.generate, duration: 3, resolution: "480p" });
  assert.equal(fake.requests.length, 2, "back to the first framing: reused, not paid again");
  assert.equal(l.photos[0]!.clip!.file, first);
  assert.equal(clipIsStale(l.photos[0]!), false);
  await rm(root, { recursive: true });
});

test("the same photo twice is made once and shared", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const l = await store.create("Twice", [{ name: "a.jpg", bytes: await room() }, { name: "a-copy.jpg", bytes: await room() }]);
  const fake = fakeGenerate();
  const totals = await animateListing(store, l, { generate: fake.generate });
  assert.equal(fake.requests.length, 1);
  assert.equal(totals.costUsd, 0.05);
  assert.equal(l.photos[0]!.clip!.file, l.photos[1]!.clip!.file);
  assert.ok(l.photos.every((p) => p.status === "done"));
  await rm(root, { recursive: true });
});

test("CLI open() reuses a listing of the same name", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const a = await store.open("Stone house", [{ name: "a.jpg", bytes: await room() }]);
  const b = await store.open("Stone house", [{ name: "a.jpg", bytes: await room() }]);
  assert.equal(a.existed, false);
  assert.equal(b.existed, true);
  assert.equal(a.listing.id, "stone-house");
  assert.equal(b.listing.id, "stone-house");
  await rm(root, { recursive: true });
});

// Slideshow

test("planSlideshow fits 30 s with 0.5 s crossfades", () => {
  const twelve = planSlideshow(12, 5.06);
  assert.equal(twelve.used, 12);
  assert.equal(twelve.seconds, 30);
  assert.equal(twelve.segment, 2.958);
  assert.equal(twelve.offsets.length, 11);
  assert.equal(twelve.offsets[0], 2.458);
  const four = planSlideshow(4, 5.06);
  assert.equal(four.segment, 5.06, "never longer than a clip");
  assert.equal(four.seconds, 18.74);
  const many = planSlideshow(30, 5.06);
  assert.equal(many.used, 19);
  assert.equal(many.left, 11);
  assert.ok(many.segment >= 2);
  assert.equal(planSlideshow(1, 3.06).seconds, 3.06);
  assert.throws(() => planSlideshow(0, 5), /at least one/);
});

test("slideshowArgs chains xfades and puts the label on top", () => {
  const plan = planSlideshow(3, 5.06);
  const args = slideshowArgs(["a.mp4", "b.mp4", "c.mp4"], "label.png", "out.mp4", plan).join(" ");
  assert.match(args, /\[s0\]\[s1\]xfade=transition=fade:duration=0\.5:offset=4\.56\[x1\]/);
  assert.match(args, /\[x1\]\[s2\]xfade=transition=fade:duration=0\.5:offset=9\.12\[x2\]/);
  assert.match(args, /\[x2\]\[3:v\]overlay/);
  assert.match(args, /-t 14\.18/);
});

test("a real slideshow with ffmpeg: three stand-in clips become one 1280x720 video", { skip: !(await hasFfmpeg()) && "ffmpeg not installed" }, async () => {
  const dir = await temp();
  const clips: string[] = [];
  for (const [i, color] of ["red", "green", "blue"].entries()) {
    const f = join(dir, `c${i}.mp4`);
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:size=832x480:rate=16`, "-frames:v", "49", "-pix_fmt", "yuv420p", f]);
    clips.push(f);
  }
  const label = join(dir, "label.png");
  await import("node:fs/promises").then((fs) => labelPng().then((b) => fs.writeFile(label, b)));
  const out = join(dir, "show.mp4");
  const plan = await renderSlideshow(clips, out, label);
  const seconds = await videoSeconds(out);
  assert.ok(Math.abs(seconds - plan.seconds) < 0.2, `${seconds} vs ${plan.seconds}`);
  const probe = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", out]).toString().trim();
  assert.equal(probe, "1280,720");
  await rm(dir, { recursive: true });
});

test("exportSlideshow uses every photo with a clip, in order", async () => {
  const root = await temp();
  const store = new ListingStore(root);
  const l = await store.create("Three", [{ name: "a.jpg", bytes: await room() }, { name: "b.jpg", bytes: await room(800, 600, "#c0d0e0") }, { name: "c.jpg", bytes: await room(800, 600, "#e0c0c0") }]);
  await animateListing(store, l, { generate: fakeGenerate().generate, photoIds: ["p01", "p03"] });
  let got: string[] = [];
  const s = await exportSlideshow(store, l, async (clips) => {
    got = clips;
    return planSlideshow(clips.length, 5.06);
  });
  assert.equal(got.length, 2);
  assert.match(got[0]!, /p01-/);
  assert.match(got[1]!, /p03-/);
  assert.equal(s.clips, 2);
  assert.ok(existsSync(join(store.dir(l.id), "label.png")));
  await assert.rejects(exportSlideshow(store, await store.create("None", [{ name: "a.jpg", bytes: await room() }])), /Animate at least one photo/);
  await rm(root, { recursive: true });
});

// Server

test("server: upload, frame, price, animate, poll, slideshow; media only; foreign requests refused", async () => {
  const root = await temp();
  const fake = fakeGenerate();
  const { server } = createApp({
    root,
    hasKey: () => true,
    animateOverrides: { generate: fake.generate },
    renderSlideshow: async (clips, out) => {
      await copyFile(clips[0]!, out);
      return planSlideshow(clips.length, 5.06);
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, method = "POST") => fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.match(await (await fetch(base + "/")).text(), /<html/);
    const config = (await (await fetch(base + "/api/config")).json()) as any;
    assert.equal(config.moves.length, 4);

    const dataUrl = `data:image/jpeg;base64,${Buffer.from(await room()).toString("base64")}`;
    const created = await post("/api/listings", { name: "Stone house", photos: [{ name: "a.jpg", dataUrl }, { name: "b.jpg", dataUrl }] });
    assert.equal(created.status, 201);
    const l = (await created.json()) as any;
    assert.equal((await post("/api/listings", { name: "x", photos: [{ name: "a.txt", dataUrl: "data:text/plain;base64,aGk=" }] })).status, 400);

    const patched = await post(`/api/listings/${l.id}/photos/p01`, { framing: { mode: "pad" }, move: "crane-up" }, "PATCH");
    assert.equal(patched.status, 200);
    assert.equal(((await patched.json()) as any).move, "crane-up");
    assert.equal((await post(`/api/listings/${l.id}/photos/p01`, { move: "spin" }, "PATCH")).status, 400);

    const price = (await (await post(`/api/listings/${l.id}/price`, { duration: 3, resolution: "480p" })).json()) as any;
    assert.deepEqual(price, { clips: 2, toPay: 2, cached: 0, totalUsd: 0.03 });
    assert.equal((await post(`/api/listings/${l.id}/price`, { duration: 4 })).status, 400);

    const started = await post(`/api/listings/${l.id}/animate`, { duration: 3, resolution: "480p" });
    assert.equal(started.status, 202);
    let state: any;
    for (let i = 0; i < 100; i++) {
      state = await (await fetch(`${base}/api/listings/${l.id}`)).json();
      if (!state.running && state.lastRun?.finishedAt) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(state.photos.every((p: any) => p.status === "done"));
    assert.equal(state.lastRun.totals.costUsd, 0.1);
    assert.equal(fake.requests[0]!.prompt, movePrompt("crane-up"));

    const clip = await fetch(`${base}/listings/${l.id}/${state.photos[0].clip.file}`, { headers: { range: "bytes=0-1" } });
    assert.equal(clip.status, 206);
    const show = (await (await post(`/api/listings/${l.id}/slideshow`, {})).json()) as any;
    assert.equal(show.file, "slideshow.mp4");
    assert.equal((await fetch(`${base}/listings/${l.id}/slideshow.mp4`)).status, 200);

    assert.equal((await fetch(`${base}/listings/${l.id}/listing.json`)).status, 404);
    assert.equal((await fetch(`${base}/listings/${l.id}/clips/jobs.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/listings/nope`)).status, 404);
    // A page on another site cannot start a paid run.
    const foreign = await fetch(`${base}/api/listings/${l.id}/animate`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
    assert.equal(foreign.status, 403);
    const form = await fetch(`${base}/api/listings/${l.id}/animate`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
    assert.equal(form.status, 403);
  } finally {
    server.close();
    await rm(root, { recursive: true });
  }
});

test("server: no key, no paid run", async () => {
  const root = await temp();
  const { server, store } = createApp({ root, hasKey: () => false });
  const l = await store.create("x", [{ name: "a.jpg", bytes: await room() }]);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${base}/api/listings/${l.id}/animate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as any).error, /OPENROUTER_API_KEY/);
  } finally {
    server.close();
    await rm(root, { recursive: true });
  }
});



test("simultaneous animate requests start only one paid run", async () => {
  const root = await temp();
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const fake = fakeGenerate();
  const { server, store } = createApp({ root, hasKey: () => true,
    animateOverrides: { generate: async (...args) => { await held; return fake.generate(...args); } } });
  const listing = await store.create("Race", [{ name: "room.jpg", bytes: await room() }]);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const call = () => fetch(`${base}/api/listings/${listing.id}/animate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ duration: 3, resolution: "480p" }) });
    const results = await Promise.all([call(), call()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [202, 409]);
    release();
    for (let i = 0; i < 100; i++) {
      const state = await (await fetch(`${base}/api/listings/${listing.id}`)).json() as { running: boolean };
      if (!state.running) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(fake.requests.length, 1);
  } finally { release(); server.close(); }
});
