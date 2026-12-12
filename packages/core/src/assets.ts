/**
 * Asset drop (#296): the designer drops an icon or image on the canvas; Inspa adds it
 * to the repo's own assets folder (no overwrite, size-capped, SVGs checked for scripts)
 * and, for "Use here", hands the agent the file's repo-relative path plus an import hint
 * so it writes the `import` / `<img>` itself.
 *
 * Folder detection: an `assets` key in `inspa.config.json`, else `src/assets`, else
 * `public/`, else `src/assets` (created on first add).
 */
import { existsSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveInside } from "@inspa/agents";
import { base64Bytes, isBase64 } from "@inspa/protocol";
import { loadConfig } from "./context.js";
import { assertInDesignerScope } from "./designer-scope.js";

/** File types that can be dropped in as assets. */
export const ASSET_TYPES = {
  "image/svg+xml": "svg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;
export type AssetType = keyof typeof ASSET_TYPES;
/** Largest asset that can be added, decoded. */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;

export class AssetError extends Error {}

export interface AssetsFolder {
  /** Root-relative folder, POSIX, no trailing slash, e.g. `src/assets` or `public`. */
  folder: string;
  /** Why this folder: set in config, found on disk, or the default (not there yet). */
  source: "config" | "detected" | "default";
  /** `public/` files are served from `/`; bundled folders are imported. */
  kind: "public" | "bundled";
}

function isDir(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

function folderKind(folder: string): AssetsFolder["kind"] {
  return folder === "public" || folder.startsWith("public/") ? "public" : "bundled";
}

/** The project's assets folder (see the module comment). Throws AssetError on a bad config value. */
export function detectAssetsFolder(root: string): AssetsFolder {
  let configured: string | undefined;
  try {
    configured = loadConfig(root).assets;
  } catch (err) {
    throw new AssetError((err as Error).message);
  }
  if (configured !== undefined) {
    const clean = configured
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "")
      .replace(/\/+$/, "");
    if (!clean || clean === ".") throw new AssetError('Invalid inspa.config.json: "assets" must name a folder inside the project');
    try {
      resolveInside(root, clean);
    } catch {
      throw new AssetError('Invalid inspa.config.json: "assets" must be a folder inside the project');
    }
    return { folder: clean, source: "config", kind: folderKind(clean) };
  }
  if (isDir(path.join(root, "src", "assets"))) return { folder: "src/assets", source: "detected", kind: "bundled" };
  if (isDir(path.join(root, "public"))) return { folder: "public", source: "detected", kind: "public" };
  return { folder: "src/assets", source: "default", kind: "bundled" };
}

/**
 * A safe file name for the asset: lower-case, `a-z0-9-` words, the extension that matches
 * its type. `"My Logo (final).SVG"` → `my-logo-final.svg`.
 */
export function slugifyAssetName(name: string, type: AssetType): string {
  const ext = ASSET_TYPES[type];
  const base = (name.replace(/\\/g, "/").split("/").pop() ?? "")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${base || "asset"}.${ext}`;
}

/** `name` if `taken(name)` is false, else `name-2`, `name-3`… (never overwrites). */
export function uniqueAssetName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken(candidate)) return candidate;
  }
  throw new AssetError(`Too many files named ${name}`);
}

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Why an SVG can't be added (it could run code when the app shows it), or null when it's
 * clean: `<script>`, `on*=` event handlers, `javascript:` URLs, `<foreignObject>` (HTML
 * inside the SVG) and external `<use>`/entity tricks are all rejected.
 */
export function svgProblem(svg: string): string | null {
  if (!/<svg[\s>]/i.test(svg)) return "That file isn't an SVG image";
  if (/<script[\s>/]/i.test(svg)) return "The SVG contains a <script>; remove it and drop it again";
  if (/[\s"'/]on[a-z]+\s*=/i.test(svg)) return "The SVG has an event handler (an on…= attribute); remove it and drop it again";
  if (/javascript\s*:/i.test(svg)) return "The SVG has a javascript: link; remove it and drop it again";
  if (/<foreignObject[\s>/]/i.test(svg)) return "The SVG embeds HTML (<foreignObject>); remove it and drop it again";
  if (/<!ENTITY/i.test(svg)) return "The SVG declares XML entities; remove them and drop it again";
  return null;
}

/** A dropped asset as the client sends it. */
export interface AssetUpload {
  /** The original file name (only used to name the new file). */
  name: string;
  mediaType: AssetType;
  /** Base64, no `data:` prefix. */
  data: string;
}

/** A checked asset, ready to write. */
export interface PreparedAsset {
  /** Root-relative POSIX path of the new file, e.g. `src/assets/logo.svg`. */
  path: string;
  folder: AssetsFolder;
  bytes: Buffer;
  mediaType: AssetType;
}

/** Validate an upload. Throws AssetError with a message the designer can act on. */
export function parseAssetUpload(raw: unknown): AssetUpload {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof r.mediaType !== "string" || !(r.mediaType in ASSET_TYPES)) {
    throw new AssetError("Only SVG, PNG, JPEG or WebP files can be added as assets");
  }
  if (typeof r.data !== "string" || !r.data) throw new AssetError("The asset's data must be base64");
  // Size first, then the alphabet without a regexp: `data` runs to megabytes (#1278).
  const bytes = base64Bytes(r.data);
  if (bytes > MAX_ASSET_BYTES) {
    throw new AssetError(`That file is ${mb(bytes)}; assets can be at most ${mb(MAX_ASSET_BYTES)}`);
  }
  if (!isBase64(r.data)) throw new AssetError("The asset's data must be base64");
  return {
    name: typeof r.name === "string" ? r.name.slice(0, 200) : "",
    mediaType: r.mediaType as AssetType,
    data: r.data,
  };
}

/**
 * Check an upload and choose its collision-free path in the assets folder. Nothing is
 * written. Throws AssetError (too big, unsafe SVG, bad config).
 */
export function prepareAsset(root: string, upload: AssetUpload): PreparedAsset {
  const bytes = Buffer.from(upload.data, "base64");
  if (bytes.length > MAX_ASSET_BYTES) {
    throw new AssetError(`That file is ${mb(bytes.length)}; assets can be at most ${mb(MAX_ASSET_BYTES)}`);
  }
  if (!bytes.length) throw new AssetError("That file is empty");
  if (upload.mediaType === "image/svg+xml") {
    const problem = svgProblem(bytes.toString("utf8"));
    if (problem) throw new AssetError(problem);
  }
  const folder = detectAssetsFolder(root);
  const { abs: dirAbs } = resolveInside(root, folder.folder);
  const name = uniqueAssetName(slugifyAssetName(upload.name, upload.mediaType), (n) => existsSync(path.join(dirAbs, n)));
  return { path: `${folder.folder}/${name}`, folder, bytes, mediaType: upload.mediaType };
}

/** Write a prepared asset (creating the folder). Fails rather than overwrite a file. */
export async function writeAsset(root: string, asset: Pick<PreparedAsset, "path" | "bytes">): Promise<void> {
  const { abs } = resolveInside(root, asset.path);
  assertInDesignerScope(root, [abs]);
  await mkdir(path.dirname(abs), { recursive: true });
  try {
    await writeFile(abs, asset.bytes, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new AssetError(`${asset.path} already exists`);
    throw err;
  }
}

/**
 * How the agent should reference the asset from the selected element's file: a relative
 * `import` for a bundled folder, a root URL for `public/`.
 */
export function assetImportHint(assetPath: string, fromFile: string): string {
  if (assetPath === "public" || assetPath.startsWith("public/")) {
    return `It is in public/, so it is served at "${assetPath.slice("public".length)}": use it as a URL, e.g. <img src="${assetPath.slice("public".length)}" alt="…" />; don't import it.`;
  }
  let rel = path.posix.relative(path.posix.dirname(fromFile.replace(/\\/g, "/")), assetPath);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  const ident = (
    path.posix
      .basename(assetPath)
      .replace(/\.[^.]+$/, "")
      .replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")) || "asset"
  ).replace(/^[0-9]/, (d) => `_${d}`);
  return `Import it from the selected element's file: import ${ident}Url from "${rel}"; then use it, e.g. <img src={${ident}Url} alt="…" /> (Vite returns the URL).`;
}
