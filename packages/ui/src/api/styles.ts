// Style rules: breakpoint scope and selection colours (`/api/breakpoints`, `/api/selection-colours`).
import { parseScopeInfo, type ScopeInfo } from "../breakpointScope.js";
import { ApiError, readJson, type Http } from "./http.js";

/** Selection colours (#515): the swap to write. */
export interface SelectionColourRequest {
  from: string;
  to: string;
  rules: Array<{ file: string; selector: string }>;
  route?: string;
}

export interface SelectionColourResponse {
  files: string[];
  diffs?: unknown;
  count: number;
  message: string;
  step?: number;
}

/** Direct write (#1373): one typed request as a change to the element's own CSS rule. */
export interface StyleEditRequest {
  /** The element's JSX start (`file:line:col`). */
  src: string;
  /**
   * #995: the call site of the component instance `src` belongs to. When the element's className is computed
   * (`Button`), the change is written for this instance only, at that call site; a static className ignores it.
   */
  usage?: string;
  /** With `usage`: only that use may change; a rule every use shares is refused (`shared`), never written. */
  only?: boolean;
  /** `from`: the element's computed value before the change, which the server checks against the rule; `fontSize`, its computed font size, says what `1.2` and `1em` are worth there. */
  changes: Array<{ prop: string; value: string; token?: string; from: string; fontSize?: string; authored?: string }>;
  /** The text the designer typed: the step's headline, and what marks it "Direct write". */
  direct?: string;
  /** What the step is called: "Button · Fill · brand → ink". */
  title?: string;
  /** IN-3: write into `@media <media> { .class { … } }` (the scope chip's size). */
  media?: string;
  /** IN-3: the themes the write is for; `["dark"]` writes the project's dark rule. Left out: the element's own rule. */
  themes?: Array<"light" | "dark">;
  route?: string;
}

export interface StyleEditResponse {
  files: string[];
  diffs?: unknown;
  message: string;
  step?: number;
}

/**
 * Whether Inspa can write a change to an element itself (#1493). `direct: false` carries the
 * refusal the direct write would give (`reason`, and `why`, its sentence); `direct: null`: not known.
 */
export type DirectSupport = { direct: true } | { direct: false; reason: string; why: string } | { direct: null };

/** Reads `GET /api/direct-support`; anything that isn't a clear answer is "not known". */
export function parseDirectSupport(v: unknown): DirectSupport {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  if (o.direct === true) return { direct: true };
  if (o.direct === false && typeof o.reason === "string" && typeof o.why === "string" && o.why.trim())
    return { direct: false, reason: o.reason, why: o.why.trim() };
  return { direct: null };
}

export interface StylesApi {
  /**
   * Agent only (#1493): asked when an element is selected, before anything is typed: does it have
   * a direct-write path (`GET /api/direct-support?src=`)? The server answers with the checks the
   * direct write itself runs.
   */
  getDirectSupport?(src: string): Promise<DirectSupport>;
  /**
   * Direct write (#1373): set a property in the element's own stylesheet rule, as one step, no agent
   * (`POST /api/style-edit`). Rejects with an ApiError whose `reason` is `no-class`, `no-rule`,
   * `ambiguous`, `shared`, `mismatch`, `not-found` (the agent does it instead), `unchanged`, `busy`
   * or `invalid`.
   */
  styleEdit?(req: StyleEditRequest): Promise<StyleEditResponse>;
  /** Breakpoint scope (#395): the widths the project's CSS declares and the rule styling `src` (`GET /api/breakpoints`). */
  getBreakpoints?(src: string): Promise<ScopeInfo>;
  /**
   * Selection colours (#515): swap `from` (a token or raw colour) for the token `to` in the named
   * style rules, as one step, no agent (`POST /api/selection-colours`). Rejects with an ApiError
   * whose `reason` is `not-found`, `invalid` or `busy`.
   */
  swapSelectionColour?(req: SelectionColourRequest): Promise<SelectionColourResponse>;
}

export function stylesApi({ base, fetchImpl, call }: Http): StylesApi {
  return {
    async styleEdit(req) {
      const res = await fetchImpl(base + "/api/style-edit", {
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
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : "Style change",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
    async getDirectSupport(src: string) {
      return parseDirectSupport(await call<unknown>(`/api/direct-support?src=${encodeURIComponent(src)}`));
    },
    async getBreakpoints(src: string) {
      return parseScopeInfo(await call<unknown>(`/api/breakpoints?src=${encodeURIComponent(src)}`));
    },
    async swapSelectionColour(req) {
      const res = await fetchImpl(base + "/api/selection-colours", {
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
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        count: typeof body.count === "number" ? body.count : 0,
        message: typeof body.message === "string" ? body.message : `Selection colours: ${req.from} → ${req.to}`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
  };
}
