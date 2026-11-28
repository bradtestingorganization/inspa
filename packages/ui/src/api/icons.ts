// Icon picker (#473): the repo's icons and the one-step swap (`/api/icons*`).
import { ApiError, readJson, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

/** Icon picker (#473): one icon of the repo (core's `RepoIcon`). */
export interface RepoIconInfo {
  name: string;
  /** A package specifier, or a root-relative file for a local icon. */
  from: string;
  source: string;
  default?: boolean;
  preview?: boolean;
}

export interface IconCatalogInfo {
  sources: Array<{ kind: string; label: string; count: number; partial?: boolean }>;
  icons: RepoIconInfo[];
}

/** The icon the selection is (or directly wraps), and where it starts (`src`). */
export interface IconAtInfo {
  name: string;
  from: string;
  wrapped: boolean;
  src: string;
}

export interface IconSwapRequest {
  /** The selected element's call site (`file:line:col`). */
  target: string;
  icon: { name: string; from: string };
  route?: string;
}

export type IconSwapResponse = TextEditResponse;

export interface IconsApi {
  /** Icon picker (#473): the icons the repo has (libraries in package.json, local icon components; `GET /api/icons`). */
  listIcons?(): Promise<IconCatalogInfo>;
  /**
   * Icon picker (#473): the icon the selected element is, or directly wraps (`GET /api/icons/at`).
   * Rejects with an ApiError whose `reason` is `not-icon` or `not-found`.
   */
  iconAt?(target: string): Promise<IconAtInfo>;
  /** Icon picker (#473): a preview URL (static SVG) for an icon whose catalog entry has `preview`. */
  iconPreviewUrl?(icon: { name: string; from: string }): string;
  /** Icon picker (#473): swap the icon for another of the repo's, as one step, no agent (`POST /api/icons/swap`). */
  swapIcon?(req: IconSwapRequest): Promise<IconSwapResponse>;
}

export function iconsApi({ base, fetchImpl, call }: Http): IconsApi {
  return {
    async listIcons() {
      const body = (await call<Record<string, unknown>>("/api/icons")) ?? {};
      const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
      const icons = Array.isArray(body.icons)
        ? body.icons
            .filter((i): i is Record<string, unknown> => rec(i) && typeof i.name === "string" && typeof i.from === "string")
            .map((i) => ({ name: String(i.name), from: String(i.from), source: String(i.source ?? ""), ...(i.default === true ? { default: true } : {}), ...(i.preview === true ? { preview: true } : {}) }))
        : [];
      const sources = Array.isArray(body.sources)
        ? body.sources.filter(rec).map((x) => ({ kind: String(x.kind ?? ""), label: String(x.label ?? ""), count: typeof x.count === "number" ? x.count : 0, ...(x.partial === true ? { partial: true } : {}) }))
        : [];
      return { sources, icons };
    },
    async iconAt(target) {
      const res = await fetchImpl(`${base}/api/icons/at?${new URLSearchParams({ target }).toString()}`);
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      if (typeof body.name !== "string") throw new ApiError("icons response is malformed", 500);
      return { name: body.name, from: String(body.from ?? ""), wrapped: body.wrapped === true, src: String(body.src ?? target) };
    },
    iconPreviewUrl(icon) {
      return `${base}/api/icons/preview?${new URLSearchParams({ name: icon.name, from: icon.from }).toString()}`;
    },
    async swapIcon(req) {
      const res = await fetchImpl(base + "/api/icons/swap", {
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
        message: typeof body.message === "string" ? body.message : "Swapped icon",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
  };
}
