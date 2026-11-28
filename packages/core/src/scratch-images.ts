/**
 * Reference images on the canvas's Scratch (Ink v8, ui-revamp §12.11): a screenshot or a moodboard picture pasted or
 * dropped beside the screens. Kept in `<project>/.inspa/scratch-images/` (git-ignored, never the repo), named by the
 * hash of their bytes so the same picture is stored once.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureScratchDir } from "./scratch.js";

export const SCRATCH_IMAGE_DIR = "scratch-images";
/** At most this many bytes per image. */
export const SCRATCH_IMAGE_MAX = 8 * 1024 * 1024;
/** A stored image's name: 16 hex digits of its hash and its type. */
export const SCRATCH_IMAGE_NAME = /^[0-9a-f]{16}\.(png|jpg|webp|gif)$/;

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** The image type from its first bytes, or null when it isn't a PNG, JPEG, WebP or GIF. */
export function sniffScratchImage(b: Uint8Array): "png" | "jpg" | "webp" | "gif" | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "webp";
  if (b.length >= 6 && String.fromCharCode(...b.subarray(0, 4)) === "GIF8") return "gif";
  return null;
}

/** Store an image; returns its name. Throws for anything but a PNG, JPEG, WebP or GIF under the size limit. */
export async function saveScratchImage(root: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > SCRATCH_IMAGE_MAX) throw new Error(`An image on the canvas is at most ${SCRATCH_IMAGE_MAX / 1024 / 1024} MB.`);
  const ext = sniffScratchImage(bytes);
  if (!ext) throw new Error("Only PNG, JPEG, WebP and GIF images can go on the canvas.");
  const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${ext}`;
  const dir = path.join(await ensureScratchDir(root), SCRATCH_IMAGE_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), bytes);
  return name;
}

/** A stored image and its content type, or null when there is no such image. */
export async function readScratchImage(root: string, name: string): Promise<{ bytes: Buffer; type: string } | null> {
  if (!SCRATCH_IMAGE_NAME.test(name)) return null;
  try {
    return { bytes: await readFile(path.join(path.resolve(root), ".inspa", SCRATCH_IMAGE_DIR, name)), type: TYPES[name.split(".")[1]!]! };
  } catch {
    return null;
  }
}
