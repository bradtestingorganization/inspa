// Replace image and export as PNG (`/api/replace-image*`, `/api/export-image`).
import type { AssetUploadRequest } from "../assets.js";
import { ApiError, readJson, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

/** Replace image (#410): where the current `src` comes from (core's `ImageSource`). */
export interface ImageSourceInfo {
  kind: "literal" | "import";
  value: string;
  binding?: string;
  shared?: boolean;
  tag: string;
  alt?: string;
}

export interface ImageAssetInfo {
  path: string;
  name: string;
  bytes: number;
}

export interface ImageAssetList {
  folder: string;
  kind: "public" | "bundled";
  assets: ImageAssetInfo[];
  truncated: boolean;
}

export interface ExportImageRequest {
  scale: 1 | 2 | 3;
  /** The canvas route, e.g. `/invoices?state=empty`. */
  route?: string;
  /** The selected element (`file:line:col`); none = the whole screen. */
  src?: string;
  /** Call site of a component instance (preferred over `src` when set). */
  usage?: string;
  /** The canvas viewport, in CSS pixels. */
  width?: number;
  height?: number;
}

export interface ReplaceImageRequest {
  /** The image element's `src` (`file:line:col`). */
  target: string;
  /** A repo image (root-relative)… */
  asset?: string;
  /** …or a new file for the assets folder. */
  upload?: AssetUploadRequest;
  route?: string;
}

export interface ReplaceImageResponse extends TextEditResponse {
  /** The image it shows now. */
  asset: string;
  /** The asset was uploaded by this edit. */
  added: boolean;
}

function parseImageSource(body: Record<string, unknown>): ImageSourceInfo {
  if ((body.kind !== "literal" && body.kind !== "import") || typeof body.value !== "string") throw new ApiError("replace-image response is malformed", 500);
  return {
    kind: body.kind,
    value: body.value,
    tag: String(body.tag ?? ""),
    ...(typeof body.binding === "string" ? { binding: body.binding } : {}),
    ...(typeof body.shared === "boolean" ? { shared: body.shared } : {}),
    ...(typeof body.alt === "string" ? { alt: body.alt } : {}),
  };
}

export interface ImagesApi {
  /**
   * Replace image (#410): where the selected image's `src` comes from (`GET /api/replace-image`).
   * Rejects with an ApiError whose `reason` is `computed`, `no-src` or `not-found`.
   */
  imageSource?(target: string): Promise<ImageSourceInfo>;
  /** Replace image (#410): the images in the repo's assets folders (`GET /api/replace-image/assets`). */
  listImages?(): Promise<ImageAssetList>;
  /** Replace image (#410): the URL of a repo image's bytes, for thumbnails. */
  imageUrl?(path: string): string;
  /** Replace image (#410): point the `src` at a repo image or an upload, as one step, no agent (`POST /api/replace-image`). */
  replaceImage?(req: ReplaceImageRequest): Promise<ReplaceImageResponse>;
  /**
   * Export as PNG (#471): shoot the selected element (or the whole page) of the live app in the
   * headless screenshot browser at 1x/2x/3x (`POST /api/export-image`). Rejects with an ApiError
   * whose `reason` is `no-browser` (message includes the install hint), `not-found` or `invalid-request`.
   */
  exportImage?(req: ExportImageRequest): Promise<Blob>;
}

export function imagesApi({ base, fetchImpl, call }: Http): ImagesApi {
  return {
    async imageSource(target) {
      const res = await fetchImpl(`${base}/api/replace-image?${new URLSearchParams({ target }).toString()}`);
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      return parseImageSource(body);
    },
    async listImages() {
      const body = (await call<Record<string, unknown>>("/api/replace-image/assets")) ?? {};
      const assets = Array.isArray(body.assets)
        ? body.assets
            .filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && typeof (a as Record<string, unknown>).path === "string")
            .map((a) => ({ path: String(a.path), name: typeof a.name === "string" ? a.name : String(a.path).split("/").pop()!, bytes: typeof a.bytes === "number" ? a.bytes : 0 }))
        : [];
      return { folder: String(body.folder ?? ""), kind: body.kind === "public" ? "public" : "bundled", assets, truncated: body.truncated === true };
    },
    imageUrl(path) {
      return `${base}/api/replace-image/file?${new URLSearchParams({ path }).toString()}`;
    },
    async replaceImage(req) {
      const res = await fetchImpl(base + "/api/replace-image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
      });
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      return {
        file: String(body.file ?? ""),
        src: String(body.src ?? req.target),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : "Replaced image",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        asset: String(body.asset ?? req.asset ?? ""),
        added: body.added === true,
      };
    },
    async exportImage(req) {
      const res = await fetchImpl(base + "/api/export-image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
      });
      if (!res.ok) {
        const body = (await readJson(res)) as Record<string, unknown>;
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const hint = typeof body.hint === "string" ? ` ${body.hint}` : "";
        throw new ApiError(msg + hint, res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      return res.blob();
    },
  };
}
