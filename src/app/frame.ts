/**
 * Puts a property photo on a 16:9 frame, the only shape mischief makes. Interior photos are
 * usually 4:3 or 3:2, and mischief would center-crop them without asking. Two choices instead:
 *
 *   crop  a 16:9 window cut from the photo. The user can slide it (x, y from 0 to 1) so the
 *         part of the room that matters stays in. Default: centred.
 *   pad   the whole photo, with a blurred, dimmed copy of itself filling the sides.
 *
 * The frame is what mischief sees as its first frame, so the clip starts exactly on it.
 */

import sharp from "sharp";
import type { Resolution } from "../mischief.ts";
import { FRAME_SIZE, toWideFrame } from "./canvas.ts";

export type Framing = { mode: "crop"; x: number; y: number } | { mode: "pad" };
export const DEFAULT_FRAMING: Framing = { mode: "crop", x: 0.5, y: 0.5 };

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The 16:9 window inside a photo of srcW x srcH, slid to x and y (0 = left or top edge, 1 = right
 * or bottom edge). A photo wider than 16:9 slides left and right; a taller one slides up and down.
 */
export function cropBox(srcW: number, srcH: number, x = 0.5, y = 0.5): Box {
  if (!(srcW > 0 && srcH > 0)) throw new Error("The photo has no size.");
  const target = 16 / 9;
  const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));
  if (srcW / srcH > target) {
    const width = Math.round(srcH * target);
    return { left: Math.round((srcW - width) * clamp(x)), top: 0, width, height: srcH };
  }
  const height = Math.round(srcW / target);
  return { left: 0, top: Math.round((srcH - height) * clamp(y)), width: srcW, height };
}

/** Checks a framing that came from the page or a file. */
export function parseFraming(value: unknown): Framing {
  const v = value as Partial<{ mode: string; x: number; y: number }> | null;
  if (v?.mode === "pad") return { mode: "pad" };
  if (v?.mode === "crop") {
    const x = Number(v.x);
    const y = Number(v.y);
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new Error("Crop position must be between 0 and 1.");
    return { mode: "crop", x, y };
  }
  throw new Error('Framing must be {"mode":"crop","x":0..1,"y":0..1} or {"mode":"pad"}.');
}

/** Rotates by EXIF and flattens, so stored originals display the right way up everywhere. */
export async function normalizePhoto(bytes: Uint8Array): Promise<{ jpeg: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(bytes).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
  return { jpeg: new Uint8Array(data), width: info.width, height: info.height };
}

export async function framePhoto(bytes: Uint8Array, framing: Framing, resolution: Resolution): Promise<Uint8Array> {
  if (framing.mode === "pad") return (await toWideFrame(bytes, { resolution, fill: "blur" })).jpeg;
  const { width, height } = FRAME_SIZE[resolution];
  const { data, info } = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true });
  const box = cropBox(info.width, info.height, framing.x, framing.y);
  const jpeg = await sharp(data).extract(box).resize(width, height, { fit: "fill" }).jpeg({ quality: 90 }).toBuffer();
  return new Uint8Array(jpeg);
}
