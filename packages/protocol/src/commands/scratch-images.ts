/**
 * Commands: reference images on the canvas's Scratch (cli `routes/scratch-images.ts` over core `scratch-images.ts`):
 * a screenshot or a moodboard picture pasted or dropped beside the screens, kept in `.inspa/scratch-images/`
 * (git-ignored, never the repo) and named by the hash of its bytes, so the same picture is stored once.
 *
 * Both routes answer 404 `{ error: "no project" }` with no project root. Refusals are {@link ErrorReplySchema} with
 * `error` only (no `ok` or `reason`). Storing one answers **201**, not 200: its `response` here is that answer.
 *
 * Stricter than the route on purpose: `data` is plain base64 within the size limit here, where the route decodes any
 * string leniently and core refuses what isn't an image or is too large (400).
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** At most this many bytes per image (core `SCRATCH_IMAGE_MAX`). */
export const SCRATCH_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** How many bytes a base64 string decodes to. */
const decodedBytes = (data: string) => Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);

/** A stored image's name: 16 hex digits of its hash and its type (core `SCRATCH_IMAGE_NAME`). */
export const ScratchImageNameSchema = z.string().regex(/^[0-9a-f]{16}\.(png|jpg|webp|gif)$/);

/** A stored image's bytes, sent as `image/png`, `image/jpeg`, `image/webp` or `image/gif` with a year-long immutable cache. */
const ScratchImageBodySchema = z.instanceof(Uint8Array);

export const addScratchImageCommand = defineCommand({
  name: "canvas.addScratchImage",
  group: "canvas",
  method: "POST",
  path: "/api/scratch/images",
  summary:
    "Store a reference image for Scratch (PNG, JPEG, WebP or GIF, at most 8 MB) and answer 201 with its name. 400 when `data` is missing, isn't one of those images, or is too large.",
  request: z.object({
    /** The image's bytes in base64, no `data:` prefix. */
    data: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, "base64, no data: prefix")
      .refine((d) => decodedBytes(d) <= SCRATCH_IMAGE_MAX_BYTES, "at most 8 MB"),
  }),
  response: z.object({ name: ScratchImageNameSchema }),
});

export const scratchImageCommand = defineCommand({
  name: "canvas.scratchImage",
  group: "canvas",
  method: "GET",
  path: "/api/scratch/images/:name",
  summary:
    "One stored reference image's bytes, `name` as storing it answered (URL-encoded). 404 `no such image` for an unknown or malformed name.",
  request: NoRequestSchema,
  response: ScratchImageBodySchema,
});

/** The Scratch image commands, for `COMMANDS`. */
export const scratchImageCommands = [addScratchImageCommand, scratchImageCommand];
