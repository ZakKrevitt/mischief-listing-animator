/**
 * The local web app: a small server with no framework. It serves public/, a JSON API, and the
 * files in listings/.
 *
 *   GET   /api/config                          moves, lengths, qualities, whether a key is set
 *   GET   /api/listings                        listings, newest first
 *   POST  /api/listings                        { name, photos: [{ name, dataUrl }] }: a new listing
 *   GET   /api/listings/:id                    one listing (the page polls this while it runs)
 *   PATCH /api/listings/:id/photos/:pid        { framing?, move? }: redraws the frame preview, free
 *   POST  /api/listings/:id/price              { duration, resolution, photoIds? }: what Animate costs
 *   POST  /api/listings/:id/animate            same body: starts the clips (paid)
 *   POST  /api/listings/:id/stop               stop submitting new clips
 *   POST  /api/listings/:id/slideshow          render slideshow.mp4 (needs ffmpeg)
 *   GET   /listings/:id/<photos|frames|clips>/<file>, /listings/:id/slideshow.mp4
 *
 * It listens on 127.0.0.1 only: anyone who can reach it can spend from your key.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { DURATIONS, RESOLUTIONS, type Duration, type Resolution } from "../mischief.ts";
import { MOVES, KEEP_THE_ROOM } from "./moves.ts";
import { animateListing, exportSlideshow, ListingStore, MAX_PHOTOS, priceListing, type AnimateOptions, type Listing } from "./listing.ts";
import { renderSlideshow } from "./slideshow.ts";

export interface ServerOptions {
  root?: string;
  publicDir?: string;
  hasKey?: () => boolean;
  /** Injected in tests. */
  animateOverrides?: Partial<AnimateOptions>;
  renderSlideshow?: typeof renderSlideshow;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function createApp(opts: ServerOptions = {}) {
  const store = new ListingStore(resolve(opts.root ?? "listings"));
  const publicDir = resolve(opts.publicDir ?? "public");
  const hasKey = opts.hasKey ?? (() => Boolean(process.env.OPENROUTER_API_KEY));
  /** Listings with a run in progress: the live copy and its stop switch. */
  const running = new Map<string, { controller: AbortController; live: Listing }>();
  const rendering = new Set<string>();

  const load = async (id: string): Promise<Listing> => {
    const live = running.get(id)?.live;
    if (live) return live;
    try {
      return await store.load(id);
    } catch {
      throw new HttpError(404, "No such listing.");
    }
  };

  function settingsFrom(body: any): Pick<AnimateOptions, "duration" | "resolution" | "photoIds"> {
    const duration = Number(body.duration ?? 5) as Duration;
    const resolution = String(body.resolution ?? "720p") as Resolution;
    if (!DURATIONS.includes(duration)) throw new HttpError(400, `Length must be ${DURATIONS.join(" or ")} seconds.`);
    if (!RESOLUTIONS.includes(resolution)) throw new HttpError(400, `Quality must be ${RESOLUTIONS.join(" or ")}.`);
    const photoIds = Array.isArray(body.photoIds) ? body.photoIds.map(String) : undefined;
    return { duration, resolution, photoIds };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const refusal = foreignRequest(req);
    if (refusal) return json(res, 403, { error: refusal });

    if (req.method === "GET" && path === "/api/config") {
      return json(res, 200, { moves: MOVES, keepTheRoom: KEEP_THE_ROOM, durations: DURATIONS, resolutions: RESOLUTIONS, maxPhotos: MAX_PHOTOS, hasKey: hasKey() });
    }
    if (req.method === "GET" && path === "/api/listings") {
      const list = await store.list();
      return json(res, 200, { listings: list.map((l) => ({ id: l.id, name: l.name, createdAt: l.createdAt, photos: l.photos.length, clips: l.photos.filter((p) => p.clip).length, poster: `/listings/${l.id}/${l.photos[0]?.frame}`, running: running.has(l.id) })) });
    }
    if (req.method === "POST" && path === "/api/listings") {
      const body = await readJson(req, 200_000_000);
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (photos.length > MAX_PHOTOS) throw new HttpError(400, `At most ${MAX_PHOTOS} photos per listing.`);
      const files = photos.map((p: any, i: number) => {
        const m = String(p?.dataUrl ?? "").match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
        if (!m) throw new HttpError(400, `Photo ${i + 1} is not a JPEG, PNG or WebP image.`);
        return { name: String(p.name ?? `photo-${i + 1}`), bytes: new Uint8Array(Buffer.from(m[2]!, "base64")) };
      });
      try {
        return json(res, 201, await store.create(String(body.name ?? ""), files));
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
    }

    const m = path.match(/^\/api\/listings\/([a-z0-9-]+)(?:\/(photos)\/(p\d{2})|\/(price|animate|stop|slideshow))?$/);
    if (m) {
      const [, id, photos, pid, action] = m;
      if (req.method === "GET" && !photos && !action) return json(res, 200, { ...(await load(id!)), running: running.has(id!), rendering: rendering.has(id!) });

      if (req.method === "PATCH" && photos) {
        if (running.has(id!)) throw new HttpError(409, "Wait for the clips to finish before changing photos.");
        const listing = await load(id!);
        try {
          return json(res, 200, await store.updatePhoto(listing, pid!, await readJson(req)));
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      }

      if (req.method === "POST" && action === "price") {
        const listing = await load(id!);
        return json(res, 200, await priceListing(store, listing, settingsFrom(await readJson(req))));
      }

      if (req.method === "POST" && action === "animate") {
        if (running.has(id!)) throw new HttpError(409, "This listing is already animating.");
        if (!hasKey()) throw new HttpError(400, "OPENROUTER_API_KEY is not set. Copy .env.example to .env, add your key, and restart.");
        const listing = await store.load(id!);
        const settings = settingsFrom(await readJson(req));
        const price = await priceListing(store, listing, settings);
        const controller = new AbortController();
        const entry = { controller, live: listing };
        // Pricing awaits image reads. Another request may have started while those were running.
        if (running.has(id!)) throw new HttpError(409, "This listing is already animating.");
        running.set(id!, entry);
        animateListing(store, listing, {
          ...settings,
          signal: controller.signal,
          ...opts.animateOverrides,
          onUpdate: (l) => {
            entry.live = l;
          },
        })
          .catch((err) => console.error(`listing ${id}:`, err))
          .finally(() => running.delete(id!));
        return json(res, 202, { started: true, ...price });
      }

      if (req.method === "POST" && action === "stop") {
        const live = running.get(id!);
        if (!live) throw new HttpError(404, "This listing is not animating.");
        live.controller.abort(new Error("Stopped"));
        return json(res, 200, { stopping: true });
      }

      if (req.method === "POST" && action === "slideshow") {
        if (running.has(id!)) throw new HttpError(409, "Wait for the clips to finish first.");
        if (rendering.has(id!)) throw new HttpError(409, "The slideshow is already rendering.");
        const listing = await load(id!);
        rendering.add(id!);
        try {
          return json(res, 200, await exportSlideshow(store, listing, opts.renderSlideshow));
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        } finally {
          rendering.delete(id!);
        }
      }
    }

    if (req.method === "GET" && path.startsWith("/listings/")) {
      const parts = path.slice("/listings/".length).split("/").map(decodeURIComponent);
      // Media only: never listing.json or the paid-job ledger.
      if (![".jpg", ".png", ".mp4"].includes(extname(parts.at(-1) ?? ""))) return json(res, 404, { error: "Not found." });
      return sendFile(req, res, safeJoin(store.root, ...parts));
    }
    if (req.method === "GET") {
      return sendFile(req, res, safeJoin(publicDir, path === "/" ? "index.html" : path.slice(1)));
    }
    return json(res, 405, { error: "Method not allowed." });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : err instanceof SyntaxError ? 400 : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) json(res, status, { error: (err as Error).message });
      else res.end();
    });
  });
  return { server, store };
}

function safeJoin(root: string, ...parts: string[]): string | null {
  const full = normalize(join(root, ...parts));
  return full === root || full.startsWith(root + sep) ? full : null;
}

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string | null) {
  if (!file || !existsSync(file) || !(await stat(file)).isFile()) return json(res, 404, { error: "Not found." });
  const size = (await stat(file)).size;
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  // Safari will not play an mp4 without range requests.
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
  createReadStream(file).pipe(res);
}

/**
 * Returns why a request is refused, or null when it came from this app.
 * - Host must be localhost or 127.0.0.1 on this port (blocks DNS rebinding).
 * - Origin, when the browser sends one, must be that same host (blocks other sites).
 * - Writes must be application/json, which a cross-site page cannot send without a preflight
 *   that this server never approves.
 */
function foreignRequest(req: IncomingMessage): string | null {
  const port = req.socket.localPort;
  const allowed = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  if (!allowed.has(String(req.headers.host ?? "").toLowerCase())) return `Open the app at http://localhost:${port}.`;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let host = "";
    try {
      const o = new URL(origin);
      if (o.protocol === "http:") host = o.host.toLowerCase();
    } catch {}
    if (!allowed.has(host)) return "Requests from other sites are refused.";
  }
  if ((req.method === "POST" || req.method === "PATCH") && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
    return "Send JSON (Content-Type: application/json).";
  }
  return null;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 100_000): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "Request too large. Use fewer or smaller photos.");
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}
