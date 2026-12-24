/** Mirrors core's ASSET_TYPES / MAX_ASSET_BYTES. */
export const ASSET_TYPES = ["image/svg+xml", "image/png", "image/jpeg", "image/webp"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/** The project's assets folder, as `GET /api/assets` reports it. */
export interface AssetsFolderInfo {
  folder: string;
  source: "config" | "detected" | "default";
  kind: "bundled" | "public";
}

/** What the server takes for one asset. */
export interface AssetUploadRequest {
  name: string;
  mediaType: AssetType;
  data: string;
}

export function parseAssetsFolder(v: unknown): AssetsFolderInfo | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.folder !== "string" || !r.folder) return null;
  const source = r.source === "config" || r.source === "detected" ? r.source : "default";
  return { folder: r.folder, source, kind: r.kind === "public" ? "public" : "bundled" };
}
