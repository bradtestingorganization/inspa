// Component library: catalog, usages, add variant, insert, swap, create component, detach instance.
import type { CatalogComponent, CatalogDetail } from "../components.js";
import { ApiError, readJson, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

/** Add variant (#455): what the Library's form asks for. `component` is the `GET /api/components/:id` id. */
export interface AddVariantRequest {
  component: string;
  prop: string;
  value: string;
  base: string;
  description: string;
}

/** `GET /api/add-variant`: the prompt to run, on the component's definition (`src`). */
export interface AddVariantPlan {
  prompt: string;
  src: string;
  component: string;
  file: string;
}

/** Insert from the Library (#339): `POST /api/insert`. */
export interface InsertRequest {
  /** The element dropped on: its call site when it is a component instance, else its `src`. */
  target: string;
  where: "before" | "after" | "inside";
  component: { name: string; file: string };
  props?: Record<string, string | number | boolean>;
  children?: string;
  /** The Library's id of it: its whole example goes in. */
  part?: string;
  route?: string;
}

export interface InsertResponse extends TextEditResponse {
  /** The JSX written, e.g. `<Button>Button</Button>`. */
  jsx: string;
  /** True when the component's import was added too. */
  imported: boolean;
}

/** Swap component (#405): what a swap does (core's `SwapPlan`). */
export interface SwapPlan {
  file: string;
  target: string;
  /** Where the swapped element starts afterwards. */
  src: string;
  fromTag: string;
  toTag: string;
  /** Props kept (names; spreads as written). */
  kept: string[];
  /** Props removed: the new component doesn't take them. */
  dropped: string[];
  /** Required props of the new component the element doesn't set. */
  missing: string[];
  children: boolean;
  /** It has children, but the new component may not show them. */
  childrenHidden: boolean;
  importAdded?: string;
  importRemoved?: string;
}

export interface SwapRequest {
  target: string;
  component: { name: string; file: string };
  route?: string;
}

export interface SwapResponse extends TextEditResponse {
  plan: SwapPlan;
}

function parseSwapPlan(body: Record<string, unknown>): SwapPlan {
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  if (typeof body.fromTag !== "string" || typeof body.toTag !== "string") throw new ApiError("swap response is malformed", 500);
  return {
    file: String(body.file ?? ""),
    target: String(body.target ?? ""),
    src: String(body.src ?? ""),
    fromTag: body.fromTag,
    toTag: body.toTag,
    kept: strs(body.kept),
    dropped: strs(body.dropped),
    missing: strs(body.missing),
    children: body.children === true,
    childrenHidden: body.childrenHidden === true,
    ...(typeof body.importAdded === "string" ? { importAdded: body.importAdded } : {}),
    ...(typeof body.importRemoved === "string" ? { importRemoved: body.importRemoved } : {}),
  };
}

export interface CreateComponentRequest {
  /** The element's call site (`usage` if it has one, else `src`). */
  src: string;
  /** PascalCase name of the new component. */
  name: string;
  /** Pages (#264): the app route the designer is on. */
  route?: string;
}

/** `POST /api/detach` (#495): the instance's call site. */
export interface DetachRequest {
  src: string;
  route?: string;
}

/** Detach instance (#495): the edit, plus what it did. */
export interface DetachResponse extends TextEditResponse {
  /** The detached component, e.g. `StatusPill`. */
  tag: string;
  /** Props the instance set that the component never read (gone with it). */
  dropped: string[];
  /** The component's import was removed (nothing else in the file used it). */
  importRemoved?: string;
}

export interface ComponentsApi {
  /** How many JSX uses of `<component>` the app has (`GET /api/usages`). */
  usages?(component: string): Promise<number>;
  /** The component whose code holds `src`, the places that use it and the routes that show it; null when none does. */
  partAt?(src: string): Promise<{ name: string; file: string; places: number; pages: string[] } | null>;
  /** The app's components with props and usage counts (`GET /api/components`, #210). */
  getComponents?(): Promise<CatalogComponent[]>;
  /**
   * Components on the canvas (#1377): the catalog, and whether the app serves the component
   * harness page (`harness`; false in a Next app, #1219; true for a server that doesn't say).
   */
  getComponentLibrary?(): Promise<{ components: CatalogComponent[]; harness: boolean }>;
  /** One component with its call sites (`GET /api/components/:id`); `id` is `Name` or `file#Name`. */
  getComponent?(id: string): Promise<CatalogDetail>;
  /**
   * Add variant (#455): the structured prompt for adding `value` to a component's union prop
   * (`GET /api/add-variant`, a dry run). The UI runs it with `edit` on `src`. Rejects with an
   * ApiError (`invalid`, `exists`, `no-prop`, `no-base`, `not-found`) when it can't be added.
   */
  addVariantPlan?(req: AddVariantRequest): Promise<AddVariantPlan>;
  /**
   * Insert from the Library (#339): write a component's JSX (and import) before, after or inside
   * an element, no agent (`POST /api/insert`). `src` in the answer is where the new element starts.
   * Rejects with an ApiError whose `reason` is `list`, `inside`, `name-clash` (the agent can do
   * those), `void`, `not-found`, `invalid` or `busy`.
   */
  insert?(req: InsertRequest): Promise<InsertResponse>;
  /**
   * Swap component (#405): what swapping the element at `target` (its call site) to `component`
   * would do, nothing written (`GET /api/swap`). Rejects with an ApiError whose `reason` is `same`,
   * `name-clash`, `definition`, `not-found` or `invalid`.
   */
  planSwap?(target: string, component: { name: string; file: string }): Promise<SwapPlan>;
  /** Swap component (#405): do it, as one step, no agent (`POST /api/swap`). Same refusals, plus `busy`. */
  swap?(req: SwapRequest): Promise<SwapResponse>;
  /**
   * Create component from selection (#408): move the JSX at `src` into a new component file named
   * `name` and use it in place, no agent (`POST /api/create-component`). Rejects with an ApiError whose
   * `reason` is `invalid-name`, `exists`, `unsafe`, `not-found`, `busy`, ….
   */
  createComponent?(req: CreateComponentRequest): Promise<TextEditResponse & { componentFile: string }>;
  /**
   * Detach instance (#495): inline the repo component's JSX at the instance's call site with its
   * props substituted, as one step, no agent (`POST /api/detach`). `src` in the answer is where the
   * inlined JSX starts. Rejects with an ApiError whose `reason` is `hooks`, `early-return`, `logic`,
   * `spread`, `props`, `local`, `name-clash`, `not-instance`, `not-repo`, `not-found`, `busy`, ….
   */
  detachInstance?(req: DetachRequest): Promise<DetachResponse>;
}

export function componentsApi({ base, fetchImpl, call }: Http): ComponentsApi {
  return {
    async usages(component) {
      const body = await call<{ uses?: unknown }>(`/api/usages?component=${encodeURIComponent(component)}`);
      if (typeof body.uses !== "number") throw new ApiError("usages response has no count", 500);
      return body.uses;
    },
    async partAt(src) {
      const b = await call<{ component?: string | null; file?: string; uses?: number; pages?: string[] }>(`/api/usages?src=${encodeURIComponent(src)}`);
      return b.component ? { name: b.component, file: b.file ?? "", places: b.uses ?? 0, pages: b.pages ?? [] } : null;
    },
    async getComponents() {
      const body = await call<{ components?: unknown }>("/api/components");
      if (!Array.isArray(body.components)) throw new ApiError("components response has no list", 500);
      return body.components as CatalogComponent[];
    },
    async getComponentLibrary() {
      const body = await call<{ components?: unknown; harness?: unknown }>("/api/components");
      if (!Array.isArray(body.components)) throw new ApiError("components response has no list", 500);
      return { components: body.components as CatalogComponent[], harness: body.harness !== false };
    },
    async getComponent(id) {
      const body = await call<CatalogDetail>(`/api/components/${encodeURIComponent(id)}`);
      if (!body || typeof body.name !== "string" || !Array.isArray(body.callSites)) throw new ApiError("component response is malformed", 500);
      return body;
    },
    async addVariantPlan(req) {
      const q = new URLSearchParams({ component: req.component, prop: req.prop, value: req.value, base: req.base, description: req.description });
      const body = await call<Record<string, unknown>>(`/api/add-variant?${q.toString()}`);
      const { prompt, src, component, file } = body;
      if (typeof prompt !== "string" || typeof src !== "string" || typeof component !== "string" || typeof file !== "string") {
        throw new ApiError("add-variant response is malformed", 500);
      }
      return { prompt, src, component, file };
    },
    async insert(req) {
      const res = await fetchImpl(base + "/api/insert", {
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
        src: String(body.src ?? ""),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Inserted <${req.component.name}>`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        jsx: typeof body.jsx === "string" ? body.jsx : "",
        imported: body.imported === true,
      };
    },
    async planSwap(target, component) {
      const q = new URLSearchParams({ target, name: component.name, file: component.file });
      const res = await fetchImpl(`${base}/api/swap?${q.toString()}`);
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      return parseSwapPlan(body);
    },
    async swap(req) {
      const res = await fetchImpl(base + "/api/swap", {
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
        message: typeof body.message === "string" ? body.message : `Swapped to <${req.component.name}>`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        plan: parseSwapPlan(body),
      };
    },
    async createComponent(req) {
      const res = await fetchImpl(base + "/api/create-component", {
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
        componentFile: String(body.componentFile ?? ""),
        src: String(body.src ?? req.src),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Create component <${req.name}>`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
    async detachInstance(req) {
      const res = await fetchImpl(base + "/api/detach", {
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
        src: String(body.src ?? ""),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : "Detach instance",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        tag: String(body.tag ?? ""),
        dropped: Array.isArray(body.dropped) ? body.dropped.filter((f): f is string => typeof f === "string") : [],
        ...(typeof body.importRemoved === "string" ? { importRemoved: body.importRemoved } : {}),
      };
    },
  };
}
