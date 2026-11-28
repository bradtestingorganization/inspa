/**
 * Asset drop (#296): an icon or image dropped on the canvas (or picked) goes into the
 * repo's assets folder ("Add to <folder>") or straight onto the selection through an
 * agent edit ("Use here"). The server checks again (size, SVG scripts) and names the file.
 */
import { dataUrlBase64 } from "./images.js";

/** Mirrors core's ASSET_TYPES / MAX_ASSET_BYTES. */
export const ASSET_TYPES = ["image/svg+xml", "image/png", "image/jpeg", "image/webp"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;

/** The project's assets folder, as `GET /api/assets` reports it. */
export interface AssetsFolderInfo {
  folder: string;
  source: "config" | "detected" | "default";
  kind: "bundled" | "public";
}

/** A dropped file, read and ready to send. */
export interface DroppedAsset {
  name: string;
  mediaType: AssetType;
  /** Base64, no prefix. */
  data: string;
  /** A `data:` URL for the preview. */
  src: string;
  size: number;
}

/** What the server takes for one asset. */
export interface AssetUploadRequest {
  name: string;
  mediaType: AssetType;
  data: string;
}

/** Why a file can't be added (a message for the designer), or null when it can. */
export function assetProblem(file: { type: string; size: number; name?: string }): string | null {
  const name = file.name ? `${file.name}: ` : "";
  if (!(ASSET_TYPES as readonly string[]).includes(file.type)) return `${name}only SVG, PNG, JPEG or WebP files can be added as assets.`;
  if (file.size > MAX_ASSET_BYTES) {
    return `${name}that file is ${(file.size / (1024 * 1024)).toFixed(1)} MB; assets can be at most ${MAX_ASSET_BYTES / (1024 * 1024)} MB.`;
  }
  return null;
}

/** "src/assets (detected)" — the folder line the designer sees. */
export function folderLabel(info: AssetsFolderInfo): string {
  const why = info.source === "config" ? "from inspa.config.json" : info.source === "detected" ? "found in your app" : "will be created";
  return `${info.folder}/ (${why})`;
}

/** The prompt "Use here" sends when the designer hasn't typed one. */
export function useHerePrompt(name: string, typed: string): string {
  const t = typed.trim();
  return t || `Use the new asset ${name} on this element (as its icon or image)`;
}

export function uploadRequest(a: DroppedAsset): AssetUploadRequest {
  return { name: a.name, mediaType: a.mediaType, data: a.data };
}

export function parseAssetsFolder(v: unknown): AssetsFolderInfo | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.folder !== "string" || !r.folder) return null;
  const source = r.source === "config" || r.source === "detected" ? r.source : "default";
  return { folder: r.folder, source, kind: r.kind === "public" ? "public" : "bundled" };
}

/** Read a File into a DroppedAsset. */
export function readAssetFile(file: File): Promise<DroppedAsset> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(r.error ?? new Error("Couldn't read the file"));
    r.onload = () => {
      const src = String(r.result);
      const data = dataUrlBase64(src);
      if (!data) return fail(new Error("Couldn't read the file"));
      ok({ name: file.name || "asset", mediaType: file.type as AssetType, data, src, size: file.size });
    };
    r.readAsDataURL(file);
  });
}
