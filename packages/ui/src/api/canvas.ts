// Canvas home view: workspace layout, screenshots, routes, compare with main.
import type { AppRouteSchema } from "@inspa/protocol";
import { withoutScreenGroups } from "../canvasAutoLayout.js";
import { parseDoc, type WorkspaceDoc } from "../canvasModel.js";
import { canvasShotPath, type CanvasShotQuery } from "../CanvasShot.js";
import { ApiError, type Http } from "./http.js";
import type { Infer } from "./infer.js";
import { readSections, SECTIONS_API_PATH, type SharedSectionInfo } from "../modes/sharedSections.js";

/** The base app for Compare with main (#303). */
export interface CompareMainInfo {
  state: "off" | "starting" | "ready" | "error";
  url?: string;
  /** The branch it runs from, e.g. `main`. */
  ref?: string;
  commit?: string;
  error?: string;
}

export function parseCompareMain(v: unknown): CompareMainInfo {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const state = o.state === "starting" || o.state === "ready" || o.state === "error" ? o.state : "off";
  return {
    state,
    ...(typeof o.url === "string" && o.url ? { url: o.url } : {}),
    ...(typeof o.ref === "string" && o.ref ? { ref: o.ref } : {}),
    ...(typeof o.commit === "string" && o.commit ? { commit: o.commit } : {}),
    ...(typeof o.error === "string" && o.error ? { error: o.error } : {}),
  };
}

/** One page of the app (#264): `AppRouteSchema` in @inspa/protocol (core's `AppRoute`). */
export type AppRoute = Infer<typeof AppRouteSchema>;

export interface RouteList {
  router: "react-router" | "file-routes" | "links" | "none";
  routes: AppRoute[];
  /** A new project with no pages yet. */
  empty?: true;
}

/** Keep only well-formed routes from untrusted JSON. */
/** SR-1's `page`, kept when it names a file and a line. */
function pageOf(v: unknown): { page: NonNullable<AppRoute["page"]> } | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as { file?: unknown; line?: unknown; component?: unknown };
  if (typeof p.file !== "string" || !p.file) return undefined;
  return {
    page: {
      file: p.file,
      line: typeof p.line === "number" && p.line > 0 ? p.line : 1,
      ...(typeof p.component === "string" && p.component ? { component: p.component } : {}),
    },
  };
}

export function parseRoutes(v: unknown): RouteList {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const kinds = ["react-router", "file-routes", "links", "none"] as const;
  const router = kinds.find((k) => k === o.router) ?? "none";
  const routes: AppRoute[] = [];
  for (const raw of Array.isArray(o.routes) ? (o.routes as unknown[]) : []) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.path !== "string" || !r.path.startsWith("/")) continue;
    routes.push({
      path: r.path,
      label: typeof r.label === "string" && r.label ? r.label : r.path,
      dynamic: r.dynamic === true,
      source: r.source === "router" || r.source === "file" ? r.source : "link",
      file: typeof r.file === "string" ? r.file : "",
      line: typeof r.line === "number" ? r.line : 0,
      ...(typeof r.example === "string" && r.example.startsWith("/") ? { example: r.example } : {}),
      ...(pageOf(r.page) ?? {}),
      ...(Array.isArray(r.layouts) ? { layouts: r.layouts.filter((l): l is string => typeof l === "string" && l.length > 0) } : {}),
    });
  }
  return { router, routes, ...(typeof o.emptyRouter === "string" && !routes.length ? { empty: true as const } : {}) };
}

export interface CanvasApi {
  /**
   * Compare with main (#303): `POST /api/compare-main { on }`. On: starts the app from the base branch in a
   * worktree and resolves once it serves; rejects with an ApiError saying why it couldn't. Off: stops it.
   */
  compareMain?(on: boolean): Promise<CompareMainInfo>;
  /** Canvas screenshots (#415): the URL of `GET /api/canvas/shot` for one screen (an <img> src). */
  canvasShotUrl?(q: CanvasShotQuery): string;
  /** Canvas home view (#327): the screen layout (`GET /api/workspace`); `warning` when a corrupt file was moved aside. */
  getWorkspace?(): Promise<{ workspace: WorkspaceDoc; warning?: string; fresh?: true }>;
  /** Canvas home view (#327): save the layout (`PUT /api/workspace`). */
  saveWorkspace?(doc: WorkspaceDoc): Promise<WorkspaceDoc>;
  /** Pages (#264): the app's routes (`GET /api/routes`), from its router config, file routes or nav links. */
  getRoutes?(): Promise<RouteList>;
  /** The ready-made pages a new project can start with, and adding one as its first page. */
  getFirstPages?(): Promise<Array<{ id: string; name: string }>>;
  addFirstPage?(page: string): Promise<unknown>;
  /** Shared sections (#1413, C07): an HTML/CSS project's partials and the pages that use them (`GET /api/sections`). */
  getSections?(): Promise<SharedSectionInfo[]>;
  /**
   * What is drawn (#1150, E16 › DR-7): the canvas-level scene, or one draft frame's, from the draft's canvas document
   * (`GET /api/draft-scene`). `scene` is null when nothing was saved there yet.
   */
  getDraftScene?(frame?: string): Promise<{ scene: unknown | null; warning?: string }>;
  /** Save what is drawn into the draft's canvas document (`PUT /api/draft-scene`). */
  saveDraftScene?(scene: unknown, frame?: string): Promise<void>;
  /** The motion on a draft's elements (#1600, `GET /api/draft-scene/motion`): layer id → transitions and states. */
  getDraftMotion?(frame?: string): Promise<Record<string, unknown>>;
}

export function canvasApi({ base, call }: Http): CanvasApi {
  /** The last save of a drawing: the next waits for it, so an older one held up (its design is being made) never lands last. */
  let saving: Promise<unknown> = Promise.resolve();
  return {
    async compareMain(on) {
      const info = parseCompareMain(
        await call<unknown>("/api/compare-main", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }) }),
      );
      if (on && (info.state !== "ready" || !info.url)) throw new ApiError(info.error ?? "The main app didn't start", 500);
      return info;
    },
    canvasShotUrl(q) {
      return canvasShotPath(base, q);
    },
    async getWorkspace() {
      const body = await call<{ warning?: unknown; fresh?: unknown }>("/api/workspace");
      // `fresh` (#1374): no layout saved yet, so the canvas may lay itself out from the app's routes.
      return {
        workspace: withoutScreenGroups(parseDoc(body)),
        ...(typeof body.warning === "string" ? { warning: body.warning } : {}),
        ...(body.fresh === true ? { fresh: true as const } : {}),
      };
    },
    async saveWorkspace(doc) {
      return withoutScreenGroups(
        parseDoc(await call<unknown>("/api/workspace", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) })),
      );
    },
    async getRoutes() {
      return parseRoutes(await call<unknown>("/api/routes"));
    },
    async getFirstPages() {
      return (await call<{ pages: Array<{ id: string; name: string }> }>("/api/routes/first")).pages;
    },
    addFirstPage: (page) => call("/api/routes/first", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page }) }),
    async getSections() {
      return readSections(await call<unknown>(SECTIONS_API_PATH));
    },
    async getDraftScene(frame) {
      const body = await call<{ scene?: unknown; warning?: unknown }>(`/api/draft-scene${frame ? `?frame=${encodeURIComponent(frame)}` : ""}`);
      return { scene: body.scene ?? null, ...(typeof body.warning === "string" ? { warning: body.warning } : {}) };
    },
    async saveDraftScene(scene, frame) {
      const save = () =>
        call<unknown>("/api/draft-scene", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(frame ? { scene, frame } : { scene }),
        });
      await (saving = saving.then(save, save));
    },
    async getDraftMotion(frame) {
      const body = await call<{ motion?: unknown }>(`/api/draft-scene/motion${frame ? `?frame=${encodeURIComponent(frame)}` : ""}`);
      return body.motion && typeof body.motion === "object" && !Array.isArray(body.motion) ? (body.motion as Record<string, unknown>) : {};
    },
  };
}
