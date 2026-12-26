/**
 * Commands: Export, taking work out without GitHub (cli `routes/export.ts` over core `export/project.ts`; the images are
 * cli `export-image-api.ts`). Refusals are `{ error }`, a sentence for the person: 409 nothing to export, or no room or
 * permission to write; 404 a file this daemon did not save.
 */
import { z } from "zod";
import { StateRecipeSchema } from "../overlay/state-recipe.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { ExportSideSchema, ExportSrcSchema } from "./inspector-assets.js";
import { PageRouteSchema } from "./shapes.js";

/** `save`: write it to the person's Downloads folder and answer where, as the desktop app has no downloads of its own. */
const SaveRequest = z.object({ save: z.boolean().optional() });
const SavedSchema = z.object({ path: z.string().min(1) });
/** The file's bytes (an attachment), or where it was saved. */
const FileReply = z.union([z.instanceof(Uint8Array), SavedSchema]);

export const exportInfoCommand = defineCommand({
  name: "export.info",
  group: "export",
  method: "GET",
  path: "/api/export",
  summary: "What the open design's export is called, how many files it changes, and the Downloads folder.",
  request: NoRequestSchema,
  response: z.object({ name: z.string().min(1), changed: z.number().int().min(0), downloads: z.string().min(1) }),
});

export const exportPatchCommand = defineCommand({
  name: "export.patch",
  group: "export",
  method: "POST",
  path: "/api/export/patch",
  summary: "The open design's changes as a file for `git apply`.",
  request: SaveRequest,
  response: FileReply,
});

export const exportZipCommand = defineCommand({
  name: "export.zip",
  group: "export",
  method: "POST",
  path: "/api/export/zip",
  summary: "The project's code with the open design's changes, as a zip.",
  request: SaveRequest,
  response: FileReply,
});

export const exportFolderCommand = defineCommand({
  name: "export.folder",
  group: "export",
  method: "POST",
  path: "/api/export/folder",
  summary: "The same code in a new folder inside `folder`.",
  request: z.object({ folder: z.string().min(1).max(4000) }),
  response: SavedSchema,
});

export const showExportCommand = defineCommand({
  name: "export.show",
  group: "export",
  method: "POST",
  path: "/api/export/show",
  summary: "Show something this daemon saved in the computer's file manager.",
  request: SavedSchema,
  response: z.object({ ok: z.literal(true) }),
});

/** One image: a whole page at the size it has on the canvas, or one element of it. */
const ExportImageSchema = z.object({
  /** The page's name, which names the file. */
  name: z.string().min(1).max(200),
  route: PageRouteSchema,
  width: ExportSideSchema,
  height: ExportSideSchema,
  /** The element; `usage`, a component instance's call site, wins when both are sent. */
  src: ExportSrcSchema.optional(),
  usage: ExportSrcSchema.optional(),
  /** One of the app's own themes. */
  theme: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  /** The pinned state the page is in. */
  recipe: StateRecipeSchema.optional(),
});
export const IMAGE_TYPES = ["png", "jpg", "webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export const exportImagesCommand = defineCommand({
  name: "export.images",
  group: "export",
  method: "POST",
  path: "/api/export-images",
  summary:
    "Pages of the running app, or one element, as images. One is sent as it is, several as a zip; saved, several are a folder. `scheme` is the color scheme for pages that follow the computer's. Refusals have a `reason`: `no-browser`, `failed`.",
  request: SaveRequest.extend({
    images: z.array(ExportImageSchema).min(1).max(1000),
    scale: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    type: z.enum(IMAGE_TYPES),
    scheme: z.enum(["light", "dark"]).optional(),
  }),
  response: FileReply,
});

export const exportCommands = [exportInfoCommand, exportPatchCommand, exportZipCommand, exportFolderCommand, exportImagesCommand, showExportCommand] as const;
