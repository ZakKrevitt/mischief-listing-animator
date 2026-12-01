/**
 * A listing from the command line, without the web page.
 *
 *   npm run test-run -- samples/                          every photo in the folder, slow push in, 5 s at 720p
 *   npm run test-run -- samples/ --dry-run                frames and price only, free, no key
 *   npm run test-run -- a.jpg b.jpg --move drift-left --duration 3 --resolution 480p
 *   npm run test-run -- samples/ --frame pad              whole photo with blurred sides instead of a crop
 *   npm run test-run -- samples/ --name "Stone house"     the listing folder name (default: the folder's name)
 *
 * Writes listings/<name>/: frames, clips, listing.json with the cost and wall time of each, and
 * slideshow.mp4 when ffmpeg is installed. Run the same command again and it reuses every clip
 * that exists and resumes any submitted job, so it never pays twice.
 * Framing and moves per photo are easier on the web page (npm run dev).
 */

import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DURATIONS, RESOLUTIONS, type Duration, type Resolution } from "../src/mischief.ts";
import { formatTotals } from "../src/app/clips.ts";
import { animateListing, exportSlideshow, ListingStore, priceListing } from "../src/app/listing.ts";
import { moveById, movePrompt, MOVES } from "../src/app/moves.ts";
import { hasFfmpeg } from "../src/app/slideshow.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    move: { type: "string", default: "push-in" },
    frame: { type: "string", default: "crop" },
    duration: { type: "string", default: "5" },
    resolution: { type: "string", default: "720p" },
    "dry-run": { type: "boolean", default: false },
    "retry-failed": { type: "boolean", default: false },
    "no-slideshow": { type: "boolean", default: false },
  },
});

const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

if (positionals.length === 0) fail(`Usage: npm run test-run -- <photo folder or photos> [--move ${MOVES.map((m) => m.id).join("|")}] [--dry-run]`);
const IMAGE = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const paths: string[] = [];
for (const p of positionals) {
  if (!existsSync(p)) fail(`${p} not found.`);
  if (statSync(p).isDirectory()) {
    for (const f of (await readdir(p)).sort()) if (IMAGE.has(extname(f).toLowerCase())) paths.push(join(p, f));
  } else paths.push(p);
}
if (paths.length === 0) fail("No photos found (.jpg, .png or .webp). No photos yet? npm run make-still makes a sample one.");

const duration = Number(values.duration) as Duration;
const resolution = values.resolution as Resolution;
if (!DURATIONS.includes(duration)) fail(`--duration must be ${DURATIONS.join(" or ")}.`);
if (!RESOLUTIONS.includes(resolution)) fail(`--resolution must be ${RESOLUTIONS.join(" or ")}.`);
try {
  moveById(values.move);
} catch (err) {
  fail((err as Error).message);
}
if (!["crop", "pad"].includes(values.frame)) fail("--frame must be crop or pad.");
const dryRun = values["dry-run"];
if (!dryRun && !process.env.OPENROUTER_API_KEY) fail("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key, or pass --dry-run.");

const name = values.name ?? (statSync(positionals[0]!).isDirectory() ? basename(resolve(positionals[0]!)) : basename(paths[0]!, extname(paths[0]!)));
const store = new ListingStore();
const files = await Promise.all(paths.map(async (p) => ({ name: basename(p), bytes: new Uint8Array(await readFile(p)) })));
const { listing, existed } = await store.open(name, files);
for (const photo of listing.photos) {
  await store.updatePhoto(listing, photo.id, { move: values.move, framing: values.frame === "pad" ? { mode: "pad" } : photo.framing });
}
const dir = store.dir(listing.id);
console.log(`${dir}${existed ? " (existing listing: finished clips are reused)" : ""}: ${listing.photos.length} photos`);
console.log(`prompt: ${movePrompt(values.move)}`);
const price = await priceListing(store, listing, { duration, resolution });
console.log(`${price.toPay} clips of ${duration} s at ${resolution} to pay for (${price.cached} already made or submitted), about $${price.totalUsd.toFixed(3)}`);
if (dryRun) {
  console.log(`dry run: the 16:9 frames are in ${dir}/frames. Nothing was sent.`);
  process.exit(0);
}

const seen = new Map<string, string>();
const totals = await animateListing(store, listing, {
  duration,
  resolution,
  retryFailed: values["retry-failed"],
  onUpdate: (l) => {
    for (const p of l.photos) {
      if (seen.get(p.id) === p.status) continue;
      seen.set(p.id, p.status);
      if (p.status === "done") console.log(`  done     ${p.name}: ${p.clip!.costIsEstimate ? "~" : ""}$${p.clip!.costUsd.toFixed(4)}${p.clip!.wallTimeMs ? `, made in ${(p.clip!.wallTimeMs / 1000).toFixed(1)} s` : " (reused)"}`);
      else if (p.status === "failed" || p.status === "skipped") console.log(`  ${p.status.padEnd(8)} ${p.name}: ${p.error}`);
    }
  },
});
console.log(formatTotals(totals));

if (!values["no-slideshow"] && listing.photos.some((p) => p.clip)) {
  if (await hasFfmpeg()) {
    const s = await exportSlideshow(store, listing);
    console.log(`saved ${dir}/${s.file}: ${s.clips} clips, ${s.seconds.toFixed(1)} s${s.left ? `, ${s.left} left out to fit 30 s` : ""}`);
  } else {
    console.log("ffmpeg not found: skipped the slideshow. Install ffmpeg and run again (clips are reused).");
  }
}
console.log(`Review every clip against its photo before it goes on a listing: npm run dev, then open http://localhost:5175`);
if (totals.failed) process.exitCode = 1;
