/**
 * Commands: the inspector's asset tools, no agent (cli `edit-routes/assets.ts`, `icons-api.ts`, `replace-image-api.ts`,
 * `export-image-api.ts`). The assets folder and Asset drop's "Add to <folder>", the font library, the icon picker,
 * Replace image, and Export as PNG.
 *
 * The writes are one session step each (one Undo); the edits among them answer the changed `files`, their `diffs`,
 * the History `message` and the `step` it became, if any ({@link DirectEditReplyShape}). They refuse with
 * {@link ErrorReplySchema}: 400 `invalid-request`, 403 `out-of-scope` (a file outside the designer's scope), 409
 * `busy`, 422 with the edit's own `reason` (listed on each command), and change no file when they do.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): `route` must be a same-origin path here, where the routes
 * drop a bad one; an image path is refused when it climbs out with `..` or is absolute; a font's `category` is one of the five here, where the route ignores any other value; Export's
 * `src` / `usage` are refused when they hold a control character, as the route does, but also when blank after a
 * trim, where the route shoots the whole page for `""`. What a schema can't know is refused by the route alone: an
 * asset name already taken, a font token that exists, an SVG with a script in it.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { isBase64 } from "../base64.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { EditAssetSchema } from "./agent-edit.js";
import { DirectEditReplyShape, PageRouteSchema, PngImageSchema, SourceLocationSchema } from "./shapes.js";

/** An image answer that isn't JSON: an icon preview (`image/svg+xml`) or an asset's bytes (its own type). */
const ImageBodySchema = z.instanceof(Uint8Array);

/** The project's assets folder (core `AssetsFolder`): `inspa.config.json` `assets`, else `src/assets`, else `public/`. */
export const AssetsFolderSchema = z.object({
  /** Root-relative, forward slashes, no trailing slash: `src/assets`, `public`. */
  folder: z.string(),
  /** Set in config, found on disk, or the default (not there yet). */
  source: z.enum(["config", "detected", "default"]),
  /** `public/` files are served from `/`; a bundled folder's files are imported. */
  kind: z.enum(["public", "bundled"]),
});

export const assetsFolderCommand = defineCommand({
  name: "edit.assetsFolder",
  group: "edit",
  method: "GET",
  path: "/api/assets",
  summary: "Where new assets go: the project's assets folder and why. 400 when `inspa.config.json` names a folder outside the project.",
  request: NoRequestSchema,
  response: AssetsFolderSchema,
});

export const addAssetCommand = defineCommand({
  name: "edit.addAsset",
  group: "edit",
  method: "POST",
  path: "/api/assets",
  summary:
    'Asset drop\'s "Add to <folder>": write a dropped SVG, PNG, JPEG or WebP into the assets folder under a free name, as its own `manual` step. 400 bad or unsafe file, 409 busy or the file exists.',
  // The route keeps 200 characters of `name` and reads a missing one as "asset".
  request: EditAssetSchema,
  response: z.object({
    ok: z.literal(true),
    /** Root-relative path of the new file: `src/assets/my-logo-2.svg`. */
    path: z.string(),
    folder: AssetsFolderSchema,
  }),
});

/** The font categories the library knows (core `FontCategory`). */
const FontCategorySchema = z.enum(["sans-serif", "serif", "display", "handwriting", "monospace"]);

/** A family name as core takes it: letters, digits, spaces and `._'-`, 1 to 60 characters. The route trims it. */
const FontFamilySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,59}$/);

/** A local font file's size, decoded (core `MAX_FONT_BYTES`), counted as the route counts it. */
const MAX_FONT_BYTES = 5 * 1024 * 1024;

export const searchFontsCommand = defineCommand({
  name: "tokens.searchFonts",
  group: "tokens",
  method: "GET",
  path: "/api/fonts",
  summary: "Popular Google Fonts whose family has every word of `q` (at most 12; the first 12 when `q` is empty or left out).",
  request: z.object({ q: z.string().optional() }),
  response: z.object({ fonts: z.array(z.object({ family: z.string(), category: FontCategorySchema })) }),
});

const AddFontShape = {
  family: FontFamilySchema,
  /** Left out: the library's category for a family it knows, else a sans-serif fallback stack. */
  category: FontCategorySchema.optional(),
  route: PageRouteSchema.optional(),
};

export const addFontCommand = defineCommand({
  name: "tokens.addFont",
  group: "tokens",
  method: "POST",
  path: "/api/fonts",
  summary:
    "Font library: add a Google Font (`@import`) or a local file (into `fonts/` with an `@font-face`) and a `--font-<name>` token to the CSS tokens file (without one, the stylesheet every page loads), as a `tokens` step. A Google Font the project has is answered as it is. 422 `font-refused` (no stylesheet, the token or file exists).",
  request: z.discriminatedUnion("source", [
    z.object({ source: z.literal("google"), ...AddFontShape }),
    z.object({
      source: z.literal("local"),
      ...AddFontShape,
      mediaType: z.enum(["font/woff2", "font/woff", "font/ttf", "font/otf"]),
      // Core counts a font's size without its `=` padding: the same limit, checked before the alphabet (#1278).
      data: z
        .string()
        .refine((d) => Math.floor((d.length * 3) / 4) <= MAX_FONT_BYTES, { message: "at most 5 MB", abort: true })
        .refine(isBase64, "base64, no data: prefix"),
    }),
  ]),
  response: z.object({
    ok: z.literal(true),
    /** As the library spells it when it knows the family. */
    family: z.string(),
    /** `--font-playfair-display`. */
    token: z.string(),
    /** The token's value: the family and its fallback stack. */
    value: z.string(),
    /** Root-relative tokens file that got the token. */
    tokensFile: z.string(),
    /** Every file written: the tokens file, then the font file for a local font. Empty: the project had the font. */
    files: z.array(z.string()),
    /** The step's line in History. */
    message: z.string(),
    step: z.number().optional(),
  }),
});

/** Where an icon comes from (core `IconSourceKind`). */
const IconSourceKindSchema = z.enum(["lucide-react", "@heroicons/react", "@radix-ui/react-icons", "local", "svg"]);

/** One of the repo's icons (core `RepoIcon`): what a swap sends back as `icon`. */
const RepoIconSchema = z.object({
  /** The component name it is imported as: `Download`, `ArrowDownTrayIcon`, `HelpIcon`. */
  name: z.string(),
  /** A package specifier (`@heroicons/react/24/outline`) or a root-relative file. */
  from: z.string(),
  source: IconSourceKindSchema,
  /** Imported as a default export (or an SVGR file). */
  default: z.boolean().optional(),
  /** `GET /api/icons/preview` can draw it. */
  preview: z.boolean().optional(),
});

/** The icon an element is, or directly wraps (core `IconAt`). */
const IconAtShape = {
  /** The tag as written: `HelpIcon`. */
  name: z.string(),
  /** Its import specifier as written: `../components/icons/HelpIcon.js`, `lucide-react`. */
  from: z.string(),
  /** Where the icon element starts (the target itself, or its child). */
  line: z.number(),
  column: z.number(),
  /** The target wraps the icon rather than being it. */
  wrapped: z.boolean(),
};

export const iconsCommand = defineCommand({
  name: "edit.icons",
  group: "edit",
  method: "GET",
  path: "/api/icons",
  summary: "The icon picker's catalog: the icon libraries in package.json and the local icon components, and every icon they offer.",
  request: NoRequestSchema,
  response: z.object({
    sources: z.array(
      z.object({
        kind: IconSourceKindSchema,
        /** The package, or the folder the local icons were found in. */
        label: z.string(),
        count: z.number(),
        /** A library that isn't installed: `icons` has a common subset of its names. */
        partial: z.boolean().optional(),
      }),
    ),
    icons: z.array(RepoIconSchema),
  }),
});

export const iconAtCommand = defineCommand({
  name: "edit.iconAt",
  group: "edit",
  method: "GET",
  path: "/api/icons/at",
  summary: "The icon the selected element is or directly wraps, for the picker's header. 400 no `target`, 422 `not-icon`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema }),
  response: z.object({
    ...IconAtShape,
    /** `file:line:col` of the icon element. */
    src: z.string(),
  }),
});

export const iconPreviewCommand = defineCommand({
  name: "edit.iconPreview",
  group: "edit",
  method: "GET",
  path: "/api/icons/preview",
  summary: "A local icon component or SVGR file drawn as static SVG, as `image/svg+xml` behind a sandboxing CSP (404 when it can't be).",
  request: z.object({ name: z.string().min(1), from: z.string().min(1) }),
  response: ImageBodySchema,
});

export const swapIconCommand = defineCommand({
  name: "edit.swapIcon",
  group: "edit",
  method: "POST",
  path: "/api/icons/swap",
  summary:
    "Swap the icon for another of the repo's: the tag changes, every prop stays, the import follows, as one `inspector` step. 422 `not-icon`, `not-found`, `same`, `name-clash`, `unknown-icon`, `invalid`.",
  request: z.object({
    /** The icon, or the element directly wrapping it. */
    target: SourceLocationSchema,
    /** One of `GET /api/icons`' icons, by name and source. */
    icon: z.object({ name: z.string().min(1), from: z.string().min(1) }),
    route: PageRouteSchema.optional(),
  }),
  response: z.object({
    ...DirectEditReplyShape,
    from: z.object(IconAtShape),
    to: RepoIconSchema,
    /** What happened to the imports, in words. */
    importAdded: z.string().optional(),
    importRemoved: z.string().optional(),
  }),
});

/** Where an image element's `src` comes from (core `ImageSource`). */
const ImageSourceSchema = z.object({
  /** A string in the JSX, or a default import of an image file. */
  kind: z.enum(["literal", "import"]),
  /** The URL or the module specifier, as written. */
  value: z.string(),
  /** The imported binding, for `import`. */
  binding: z.string().optional(),
  /** For `import`: other code in the file uses the binding too. */
  shared: z.boolean().optional(),
  /** The tag as written: `img`. */
  tag: z.string(),
  /** Its `alt`, when that is a plain string. */
  alt: z.string().optional(),
});

/**
 * A root-relative image file: `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` or `.avif` (core `IMAGE_FILE_RE`). No
 * `..` segment and no leading slash here, where the route resolves the path and refuses one outside the project.
 */
const ImagePathSchema = z
  .string()
  .regex(/\.(svg|png|jpe?g|webp|gif|avif)$/i)
  .refine((p) => !/^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$)/.test(p), "a path inside the project");

export const imageSourceCommand = defineCommand({
  name: "edit.imageSource",
  group: "edit",
  method: "GET",
  path: "/api/replace-image",
  summary: "Where the selected image's `src` comes from: a literal or an import. 400 no `target`, 422 `computed`, `no-src`, `not-found`, `invalid`.",
  request: z.object({ target: SourceLocationSchema }),
  response: ImageSourceSchema,
});

export const imageAssetsCommand = defineCommand({
  name: "edit.imageAssets",
  group: "edit",
  method: "GET",
  path: "/api/replace-image/assets",
  summary: "The images in the assets folder, for Replace image's picker (at most 500; `truncated` when there are more).",
  request: NoRequestSchema,
  response: z.object({
    folder: z.string(),
    kind: AssetsFolderSchema.shape.kind,
    assets: z.array(z.object({ path: z.string(), name: z.string(), bytes: z.number() })),
    truncated: z.boolean(),
  }),
});

export const imageFileCommand = defineCommand({
  name: "edit.imageFile",
  group: "edit",
  method: "GET",
  path: "/api/replace-image/file",
  summary:
    "An image file of the project as its own type behind a sandboxing CSP (the picker's thumbnails). 400 outside the project or not an image, 404 missing.",
  request: z.object({ path: ImagePathSchema }),
  response: ImageBodySchema,
});

export const replaceImageCommand = defineCommand({
  name: "edit.replaceImage",
  group: "edit",
  method: "POST",
  path: "/api/replace-image",
  summary:
    "Replace image: point the element's `src` at an image in the repo or a new upload (added to the assets folder first), imports and all, as one `inspector` step. 422 `computed`, `no-src`, `not-found`, `same`, `invalid`.",
  request: z
    .object({
      target: SourceLocationSchema,
      /** An image already in the repo, root-relative… */
      asset: ImagePathSchema.optional(),
      /** …or a new one, checked like Asset drop. */
      upload: EditAssetSchema.optional(),
      route: PageRouteSchema.optional(),
    })
    .refine((r) => !r.asset !== !r.upload, "either asset or upload"),
  response: z.object({
    ...DirectEditReplyShape,
    /** The image it shows now, root-relative. */
    asset: z.string(),
    /** `asset` was uploaded by this edit (and is in `files`). */
    added: z.boolean(),
    from: ImageSourceSchema,
    /** The new `src` as written: a URL, or the binding of the import. */
    to: z.string(),
    /** What happened to the imports, in words. */
    importAdded: z.string().optional(),
    importUpdated: z.string().optional(),
    importRemoved: z.string().optional(),
  }),
});

/** Export's element: a `file:line:col` with no control characters (the route's own check), not blank. */
const ExportSrcSchema = z
  .string()
  .max(1000)
  .refine((s) => s.trim() !== "" && ![...s].some((c) => c.charCodeAt(0) < 0x20), "a file:line:col string");

/** A viewport side in CSS pixels; the route rounds it. */
const ExportSideSchema = z.number().min(50).max(4000);

export const exportImageCommand = defineCommand({
  name: "handoff.exportImage",
  group: "handoff",
  method: "POST",
  path: "/api/export-image",
  summary:
    "Export as PNG: shoot the selected element (or the whole page) of the running app at 1x, 2x or 3x, as `image/png` with `x-inspa-width` / `x-inspa-height`. 404 `not-found` (not on that page), 503 `no-browser` (with `hint`), 500 `export-failed`.",
  request: z.object({
    scale: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    route: PageRouteSchema.optional(),
    /** The element; `usage`, a component instance's call site, wins when both are sent. Neither: the whole page. */
    src: ExportSrcSchema.nullable().optional(),
    usage: ExportSrcSchema.nullable().optional(),
    /** The viewport (the canvas size); 1280×800 when left out. */
    width: ExportSideSchema.nullable().optional(),
    height: ExportSideSchema.nullable().optional(),
    /** Save it to the Downloads folder under this name, and answer where, instead of sending it. */
    saveAs: z.string().min(1).max(200).optional(),
  }),
  response: z.union([PngImageSchema, z.object({ path: z.string().min(1) })]),
});

export const inspectorAssetCommands = [
  assetsFolderCommand,
  addAssetCommand,
  searchFontsCommand,
  addFontCommand,
  iconsCommand,
  iconAtCommand,
  iconPreviewCommand,
  swapIconCommand,
  imageSourceCommand,
  imageAssetsCommand,
  imageFileCommand,
  replaceImageCommand,
  exportImageCommand,
] as const;
