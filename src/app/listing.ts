/**
 * One listing: a set of property photos, each with a framing and a camera move, and the clips
 * made from them. Everything lives in one folder:
 *
 *   listings/<id>/
 *     listing.json        photos, framings, moves, clips, costs, the slideshow
 *     photos/<p>.jpg      the originals (rotated upright), kept beside every clip
 *     frames/<p>.jpg      the 16:9 frame preview for the current framing
 *     clips/<p>-<h>.mp4   one clip per photo and input hash, plus jobs.json (the paid-job ledger)
 *     slideshow.mp4       the exported slideshow
 *
 * Changing a photo's framing or move and animating again makes a new clip (new inputs, new
 * hash); going back to an earlier framing reuses the earlier clip for free.
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DURATIONS, RESOLUTIONS, type ClientOptions, type Duration, type MischiefRequest, type MischiefResult, type Resolution, type VideoJob } from "../mischief.ts";
import { clipHash, priceClips, runClips, type BatchTotals, type ClipSpec } from "./clips.ts";
import { DEFAULT_FRAMING, framePhoto, normalizePhoto, parseFraming, type Framing } from "./frame.ts";
import { DEFAULT_MOVE, moveById, movePrompt } from "./moves.ts";
import { labelPng, renderSlideshow } from "./slideshow.ts";

export type PhotoStatus = "ready" | "queued" | "generating" | "done" | "failed" | "skipped";

export interface Clip {
  file: string;
  hash: string;
  move: string;
  framing: Framing;
  duration: Duration;
  resolution: Resolution;
  /** Paid when it was made. */
  costUsd: number;
  costIsEstimate: boolean;
  wallTimeMs: number | null;
}

export interface Photo {
  id: string;
  name: string;
  width: number;
  height: number;
  original: string;
  frame: string;
  framing: Framing;
  move: string;
  status: PhotoStatus;
  clip?: Clip;
  error?: string;
}

export interface Listing {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: { duration: Duration; resolution: Resolution };
  photos: Photo[];
  lastRun?: { startedAt: string; finishedAt: string | null; totals: BatchTotals | null; stopReason?: string };
  slideshow?: { file: string; seconds: number; clips: number; left: number; createdAt: string };
}

export const MAX_PHOTOS = 24;
export const DEFAULT_DURATION: Duration = 5;
export const DEFAULT_RESOLUTION: Resolution = "720p";

export function listingSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "listing";
}

export function listingId(name: string, now = new Date()): string {
  return `${listingSlug(name)}-${now.toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-")}`;
}

/** Reads and writes listing.json, one write at a time per listing. */
export class ListingStore {
  private writing = new Map<string, Promise<void>>();
  constructor(readonly root = "listings") {}

  dir(id: string): string {
    if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error("No such listing.");
    return join(this.root, id);
  }

  async load(id: string): Promise<Listing> {
    const file = join(this.dir(id), "listing.json");
    if (!existsSync(file)) throw new Error("No such listing.");
    return JSON.parse(await readFile(file, "utf8")) as Listing;
  }

  async list(): Promise<Listing[]> {
    if (!existsSync(this.root)) return [];
    const out: Listing[] = [];
    for (const d of await readdir(this.root, { withFileTypes: true })) {
      if (d.isDirectory()) out.push(...(await this.load(d.name).then((l) => [l], () => [])));
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  save(listing: Listing): Promise<void> {
    listing.updatedAt = new Date().toISOString();
    const dir = this.dir(listing.id);
    const snapshot = JSON.stringify(listing, null, 2) + "\n";
    const next = (this.writing.get(listing.id) ?? Promise.resolve()).then(async () => {
      await writeFile(join(dir, "listing.json.tmp"), snapshot);
      await rename(join(dir, "listing.json.tmp"), join(dir, "listing.json"));
    });
    this.writing.set(listing.id, next);
    return next;
  }

  /**
   * For the command line: the listing named `name` if it exists (so a rerun reuses its clips and
   * pays nothing twice), otherwise a new one with that exact id.
   */
  async open(name: string, files: { name: string; bytes: Uint8Array }[]): Promise<{ listing: Listing; existed: boolean }> {
    const id = listingSlug(name);
    if (existsSync(join(this.dir(id), "listing.json"))) return { listing: await this.load(id), existed: true };
    return { listing: await this.create(name, files, new Date(), id), existed: false };
  }

  async create(name: string, files: { name: string; bytes: Uint8Array }[], now = new Date(), fixedId?: string): Promise<Listing> {
    if (files.length === 0) throw new Error("Add at least one photo.");
    if (files.length > MAX_PHOTOS) throw new Error(`At most ${MAX_PHOTOS} photos per listing.`);
    const id = fixedId ?? listingId(name || "listing", now);
    const dir = this.dir(id);
    if (existsSync(dir)) throw new Error("A listing with that name was made this second. Try again.");
    for (const sub of ["photos", "frames", "clips"]) await mkdir(join(dir, sub), { recursive: true });
    const photos: Photo[] = [];
    for (const [i, f] of files.entries()) {
      const pid = `p${String(i + 1).padStart(2, "0")}`;
      let norm;
      try {
        norm = await normalizePhoto(f.bytes);
      } catch {
        throw new Error(`${f.name} is not a photo this kit can read. Use JPEG, PNG or WebP.`);
      }
      await writeFile(join(dir, "photos", `${pid}.jpg`), norm.jpeg);
      await writeFile(join(dir, "frames", `${pid}.jpg`), await framePhoto(norm.jpeg, DEFAULT_FRAMING, "480p"));
      photos.push({
        id: pid,
        name: f.name.slice(0, 120),
        width: norm.width,
        height: norm.height,
        original: `photos/${pid}.jpg`,
        frame: `frames/${pid}.jpg`,
        framing: DEFAULT_FRAMING,
        move: DEFAULT_MOVE,
        status: "ready",
      });
    }
    const listing: Listing = {
      id,
      name: name.trim().slice(0, 80) || "Listing",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      settings: { duration: DEFAULT_DURATION, resolution: DEFAULT_RESOLUTION },
      photos,
    };
    await this.save(listing);
    return listing;
  }

  /** Changes a photo's framing or move, and redraws its frame preview. Nothing is sent anywhere. */
  async updatePhoto(listing: Listing, pid: string, change: { framing?: unknown; move?: string }): Promise<Photo> {
    const photo = listing.photos.find((p) => p.id === pid);
    if (!photo) throw new Error("No such photo.");
    if (change.move !== undefined) photo.move = moveById(change.move).id;
    if (change.framing !== undefined) {
      photo.framing = parseFraming(change.framing);
      const dir = this.dir(listing.id);
      const original = new Uint8Array(await readFile(join(dir, photo.original)));
      await writeFile(join(dir, photo.frame), await framePhoto(original, photo.framing, "480p"));
    }
    await this.save(listing);
    return photo;
  }
}

export interface AnimateOptions {
  photoIds?: string[];
  duration?: Duration;
  resolution?: Resolution;
  retryFailed?: boolean;
  signal?: AbortSignal;
  onUpdate?: (listing: Listing) => void;
  clientOptions?: ClientOptions;
  /** Injected in tests. */
  generate?: (req: MischiefRequest, opts: ClientOptions) => Promise<MischiefResult>;
  resume?: (job: VideoJob | string, opts?: ClientOptions) => Promise<Pick<MischiefResult, "job" | "video" | "costUsd" | "wallTimeMs">>;
}

async function specsFor(store: ListingStore, listing: Listing, opts: AnimateOptions) {
  const duration = opts.duration ?? listing.settings.duration;
  const resolution = opts.resolution ?? listing.settings.resolution;
  if (!DURATIONS.includes(duration)) throw new Error(`Length must be ${DURATIONS.join(" or ")} seconds.`);
  if (!RESOLUTIONS.includes(resolution)) throw new Error(`Quality must be ${RESOLUTIONS.join(" or ")}.`);
  const wanted = opts.photoIds ? new Set(opts.photoIds) : null;
  const photos = listing.photos.filter((p) => !wanted || wanted.has(p.id));
  if (photos.length === 0) throw new Error("Pick at least one photo.");
  const dir = store.dir(listing.id);
  const specs: (ClipSpec & { photo: Photo })[] = [];
  for (const photo of photos) {
    const original = new Uint8Array(await readFile(join(dir, photo.original)));
    const image = await framePhoto(original, photo.framing, resolution);
    const base = { image, prompt: movePrompt(photo.move), duration, resolution };
    specs.push({ ...base, key: `${photo.id}-${clipHash(base).slice(0, 8)}`, photo });
  }
  return { specs, duration, resolution, dir };
}

/** What animating would cost now, leaving out clips that already exist for the same inputs. */
export async function priceListing(store: ListingStore, listing: Listing, opts: AnimateOptions = {}) {
  const { specs, dir } = await specsFor(store, listing, opts);
  return priceClips(specs, join(dir, "clips"));
}

export async function animateListing(store: ListingStore, listing: Listing, opts: AnimateOptions = {}): Promise<BatchTotals> {
  const { specs, duration, resolution, dir } = await specsFor(store, listing, opts);
  listing.settings = { duration, resolution };
  listing.lastRun = { startedAt: new Date().toISOString(), finishedAt: null, totals: null };
  for (const s of specs) {
    s.photo.status = "queued";
    delete s.photo.error;
  }
  await store.save(listing);
  opts.onUpdate?.(structuredClone(listing));

  const byKey = new Map(specs.map((s) => [s.key, s]));
  const { totals } = await runClips(
    specs.map(({ photo: _photo, ...spec }) => spec),
    {
      dir: join(dir, "clips"),
      retryFailed: opts.retryFailed,
      signal: opts.signal,
      clientOptions: opts.clientOptions,
      generate: opts.generate,
      resume: opts.resume,
      onUpdate: (rec) => {
        const s = byKey.get(rec.key)!;
        const photo = s.photo;
        if (rec.status === "done" || rec.status === "cached") {
          photo.status = "done";
          photo.clip = {
            file: `clips/${rec.video}`,
            hash: rec.hash,
            move: photo.move,
            framing: photo.framing,
            duration,
            resolution,
            costUsd: rec.status === "cached" ? (rec.firstCostUsd ?? 0) : rec.costUsd,
            costIsEstimate: rec.costIsEstimate,
            wallTimeMs: rec.status === "cached" ? (photo.clip?.hash === rec.hash ? photo.clip.wallTimeMs : null) : rec.wallTimeMs,
          };
        } else {
          photo.status = rec.status === "queued" ? "queued" : rec.status;
          if (rec.error) photo.error = rec.error;
        }
        void store.save(listing);
        opts.onUpdate?.(structuredClone(listing));
      },
    },
  );
  listing.lastRun = { ...listing.lastRun!, finishedAt: new Date().toISOString(), totals };
  await store.save(listing);
  opts.onUpdate?.(structuredClone(listing));
  return totals;
}

/** True when the photo's clip was made with a different framing or move than it has now. */
export function clipIsStale(photo: Photo): boolean {
  if (!photo.clip) return false;
  return photo.clip.move !== photo.move || JSON.stringify(photo.clip.framing) !== JSON.stringify(photo.framing);
}

/** Renders slideshow.mp4 from every photo that has a clip, in listing order. Needs ffmpeg. */
export async function exportSlideshow(store: ListingStore, listing: Listing, render = renderSlideshow): Promise<NonNullable<Listing["slideshow"]>> {
  const dir = store.dir(listing.id);
  const clips = listing.photos.filter((p) => p.clip && existsSync(join(dir, p.clip.file))).map((p) => join(dir, p.clip!.file));
  if (clips.length === 0) throw new Error("Animate at least one photo first.");
  const label = join(dir, "label.png");
  await writeFile(label, await labelPng());
  const plan = await render(clips, join(dir, "slideshow.mp4"), label);
  listing.slideshow = { file: "slideshow.mp4", seconds: plan.seconds, clips: plan.used, left: plan.left, createdAt: new Date().toISOString() };
  await store.save(listing);
  return listing.slideshow;
}
