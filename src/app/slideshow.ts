/**
 * The 30 second slideshow: the clips in listing order, each trimmed to fit, joined with 0.5 s
 * crossfades, at 1280x720, with "AI camera motion" in the corner the whole time.
 *
 * Each clip is cut from its start, because a clip's first frame is the real photo and the
 * further it runs, the more the model has had the chance to invent.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";

const run = promisify(execFile);

export const TARGET_SECONDS = 30;
export const FADE_SECONDS = 0.5;
export const MIN_SEGMENT_SECONDS = 2;
export const LABEL = "AI camera motion";

export interface SlideshowPlan {
  /** How many of the clips are used (the first ones, in order). */
  used: number;
  /** Clips left out because 30 s cannot fit them at the shortest segment. */
  left: number;
  /** Length of each segment before overlapping. */
  segment: number;
  /** Total length of the slideshow. */
  seconds: number;
  /** When each crossfade starts. */
  offsets: number[];
}

/**
 * Fits n clips of clipSeconds into target seconds: segment = (target + (n-1) * fade) / n,
 * never longer than a clip and never shorter than MIN_SEGMENT_SECONDS (later clips are left out).
 * A few short clips make a slideshow shorter than the target rather than slowing them down.
 */
export function planSlideshow(n: number, clipSeconds: number, target = TARGET_SECONDS, fade = FADE_SECONDS): SlideshowPlan {
  if (n < 1) throw new Error("Animate at least one photo first.");
  if (clipSeconds <= fade) throw new Error("The clips are too short to crossfade.");
  const fits = Math.max(1, Math.floor((target - fade) / (MIN_SEGMENT_SECONDS - fade)));
  const used = Math.min(n, fits);
  const segment = Math.min(clipSeconds, used === 1 ? Math.min(clipSeconds, target) : (target + (used - 1) * fade) / used);
  const seconds = used * segment - (used - 1) * fade;
  const offsets = Array.from({ length: used - 1 }, (_, k) => round((k + 1) * (segment - fade)));
  return { used, left: n - used, segment: round(segment), seconds: round(seconds), offsets };
}

/** ffmpeg arguments: inputs are the clips then the label PNG. */
export function slideshowArgs(clips: string[], label: string, output: string, plan: SlideshowPlan, fade = FADE_SECONDS): string[] {
  const used = clips.slice(0, plan.used);
  const inputs = used.flatMap((c) => ["-i", c]);
  const parts = used.map(
    (_, i) => `[${i}:v]trim=duration=${plan.segment},setpts=PTS-STARTPTS,scale=1280:720:flags=lanczos,setsar=1,fps=16,format=yuv420p[s${i}]`,
  );
  let last = "s0";
  plan.offsets.forEach((offset, k) => {
    const out = `x${k + 1}`;
    parts.push(`[${last}][s${k + 1}]xfade=transition=fade:duration=${fade}:offset=${offset}[${out}]`);
    last = out;
  });
  parts.push(`[${last}][${used.length}:v]overlay=x=24:y=H-h-24,format=yuv420p[out]`);
  return [
    "-loglevel", "error", "-y", ...inputs, "-i", label,
    "-filter_complex", parts.join(";"),
    "-map", "[out]", "-an", "-t", String(plan.seconds),
    "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", output,
  ];
}

/** The corner label as a PNG: real text, drawn here, not by a model. */
export async function labelPng(text = LABEL): Promise<Buffer> {
  const w = 18 + text.length * 11;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="36">
    <rect width="100%" height="100%" rx="4" fill="#000" fill-opacity="0.6"/>
    <text x="12" y="24" font-family="Helvetica, Arial, sans-serif" font-size="17" font-weight="600" fill="#fff">${text}</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function videoSeconds(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  const s = Number(stdout.trim());
  if (!Number.isFinite(s) || s <= 0) throw new Error(`Could not read the length of ${file}.`);
  return s;
}

export async function hasFfmpeg(): Promise<boolean> {
  try {
    await run("ffmpeg", ["-version"]);
    await run("ffprobe", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

export async function renderSlideshow(clips: string[], output: string, labelFile: string): Promise<SlideshowPlan> {
  if (!(await hasFfmpeg())) throw new Error("The slideshow needs ffmpeg. Install it (brew install ffmpeg) and try again.");
  const lengths = await Promise.all(clips.map(videoSeconds));
  const plan = planSlideshow(clips.length, Math.min(...lengths));
  await run("ffmpeg", slideshowArgs(clips, labelFile, output, plan), { maxBuffer: 16 * 1024 * 1024 });
  return plan;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
