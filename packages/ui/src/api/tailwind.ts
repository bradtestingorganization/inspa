// Tailwind class edits (#732): `GET /api/tailwind`, `POST /api/tailwind-edit`.
import { ApiError, readJson, strings, type Http } from "./http.js";

export interface TailwindInfo {
  version: 3 | 4;
  /** The CSS entry (v4) or config (v3) that showed it. */
  file: string;
}

export interface TailwindEditRequest {
  /**
   * One per element: its JSX start (`file:line:col`) and the Inspector's changes. For one use of a component, `src` is
   * the call site and `definition` the element inside the component that has to take its className.
   */
  items: Array<{
    src: string;
    definition?: string;
    width?: number;
    changes: Array<{ prop: string; value: string; token?: string; from?: string; state?: string }>;
  }>;
  /** Direct write (#1373): the text the designer typed; the step's headline, marked "Direct write". */
  direct?: string;
  /** What the step is called: "Button · Fill · brand → ink". */
  title?: string;
  route?: string;
}

export interface TailwindEditResponse {
  files: string[];
  diffs?: unknown;
  message: string;
  /** Utilities written as arbitrary values (`p-[13px]`): off the theme scale. */
  offSystem: string[];
  step?: number;
}

export interface TailwindApi {
  /** Whether the project is styled with Tailwind (null: it isn't, or the server can't tell). */
  getTailwind?(): Promise<TailwindInfo | null>;
  /**
   * Write the changes as Tailwind classes, no agent. Rejects with an ApiError whose `reason` is
   * `expression`, `no-classname`, `unsupported`, `not-found`, `not-tailwind` (the agent does it instead,
   * see {@link tailwindNeedsAgent}), `unchanged`, `busy`, `invalid`.
   */
  tailwindEdit?(req: TailwindEditRequest): Promise<TailwindEditResponse>;
}

/** Refusals of `POST /api/tailwind-edit` the agent can still do: Apply falls back to it with the reason as a note. */
export function tailwindNeedsAgent(reason: string | undefined): boolean {
  return reason === "expression" || reason === "no-classname" || reason === "unsupported" || reason === "not-found" || reason === "not-tailwind";
}

export function tailwindApi({ base, fetchImpl, call }: Http): TailwindApi {
  return {
    async getTailwind() {
      const body = await call<{ tailwind?: unknown }>("/api/tailwind");
      const t = body.tailwind as Record<string, unknown> | null | undefined;
      if (!t || (t.version !== 3 && t.version !== 4)) return null;
      return { version: t.version, file: typeof t.file === "string" ? t.file : "" };
    },
    async tailwindEdit(req) {
      const res = await fetchImpl(base + "/api/tailwind-edit", {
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
        files: strings(body.files),
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : "Tailwind classes",
        offSystem: strings(body.offSystem),
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
  };
}
