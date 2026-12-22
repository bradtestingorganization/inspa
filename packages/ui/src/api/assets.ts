// Assets folder and the font library (`/api/assets`, `/api/fonts`).
import type { AddFontRequest, AddFontResult, LibraryFont } from "@inspa/core";
import { parseAssetsFolder, type AssetsFolderInfo, type AssetUploadRequest } from "../assets.js";
import { ApiError, type Http } from "./http.js";

export interface AssetsApi {
  /** Asset drop (#296): where new assets go (`GET /api/assets`). */
  getAssetsFolder?(): Promise<AssetsFolderInfo>;
  /** Asset drop (#296) "Add to <folder>": write the file only (`POST /api/assets`); resolves with its path. */
  addAsset?(req: AssetUploadRequest): Promise<{ path: string }>;
  /** Font library (#341): popular Google Fonts matching `q` (`GET /api/fonts?q=`). */
  searchFonts?(q: string): Promise<LibraryFont[]>;
  /** Font library (#341): add a font + `--font-*` token to the tokens file (`POST /api/fonts`), a design-system step. */
  addFont?(req: AddFontRequest): Promise<AddFontResult>;
}

export function assetsApi({ call }: Http): AssetsApi {
  return {
    async getAssetsFolder() {
      const info = parseAssetsFolder(await call<unknown>("/api/assets"));
      if (!info) throw new ApiError("The server didn't say where assets go", 500);
      return info;
    },
    async addAsset(req) {
      const body = await call<{ path?: unknown }>("/api/assets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
      });
      if (typeof body.path !== "string") throw new ApiError("The server didn't say where it put the file", 500);
      return { path: body.path };
    },
    async searchFonts(q) {
      const body = await call<{ fonts?: unknown }>(`/api/fonts?q=${encodeURIComponent(q)}`);
      return Array.isArray(body.fonts)
        ? (body.fonts as Array<Record<string, unknown>>)
            .filter((f) => !!f && typeof f.family === "string" && typeof f.category === "string")
            .map((f) => ({ family: f.family as string, category: f.category as LibraryFont["category"] }))
        : [];
    },
    async addFont(req) {
      const body = await call<Record<string, unknown>>("/api/fonts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(req),
      });
      if (typeof body.token !== "string" || typeof body.tokensFile !== "string") {
        throw new ApiError("The server didn't say which token it added", 500);
      }
      return {
        family: typeof body.family === "string" ? body.family : req.family,
        token: body.token,
        value: typeof body.value === "string" ? body.value : "",
        tokensFile: body.tokensFile,
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [body.tokensFile],
      };
    },
  };
}
