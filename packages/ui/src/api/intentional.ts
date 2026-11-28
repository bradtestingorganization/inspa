// Mark as intentional (#1376): read and write inline `inspa-ignore-*` exceptions (`/api/intentional`).
import { ApiError, readJson, strings, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

export interface MarkIntentionalRequest {
  /** The element (`file:line:col`). */
  target: string;
  /** The kind of off-system value: `color`, `spacing`, `font-size` or `radius`. */
  kind: string;
  route?: string;
}

export interface MarkIntentionalResponse extends TextEditResponse {
  kind: string;
}

/** One off-system value the screen check found, sent so the team rules' `allow` list can be applied to it (#1496). */
export interface IntentionalValue {
  src: string;
  kind: string;
  value: string;
}

export interface IntentionalApi {
  /**
   * What is not a finding at each element (`file:line:col` → `["spacing"]`, `["*"]` for every kind,
   * or `"<kind>=<value>"` for one of `values` the team rules allow); elements with nothing marked
   * are left out (`POST /api/intentional/list`). The server decides: inline `inspa-ignore-*`
   * comments and the team rules in `inspa.config.json`.
   */
  listIntentional?(srcs: readonly string[], values?: readonly IntentionalValue[]): Promise<Record<string, string[]>>;
  /**
   * Write `inspa-ignore-next-line <kind>` above the element as one step, no agent (`POST /api/intentional`).
   * Rejects with an ApiError whose `reason` is the refusal.
   */
  markIntentional?(req: MarkIntentionalRequest): Promise<MarkIntentionalResponse>;
}

export function intentionalApi({ base, fetchImpl, postJson }: Http): IntentionalApi {
  return {
    async listIntentional(srcs, values) {
      const body = await postJson<{ intentional?: unknown }>("/api/intentional/list", { srcs, ...(values?.length ? { values } : {}) });
      const out: Record<string, string[]> = {};
      if (body.intentional && typeof body.intentional === "object") {
        for (const [src, kinds] of Object.entries(body.intentional as Record<string, unknown>)) {
          const list = strings(kinds);
          if (list.length) out[src] = list;
        }
      }
      return out;
    },
    async markIntentional(req) {
      const res = await fetchImpl(base + "/api/intentional", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
      }
      return {
        file: String(body.file ?? ""),
        src: String(body.src ?? req.target),
        files: strings(body.files),
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : "Marked as intentional",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        kind: String(body.kind ?? req.kind),
      };
    },
  };
}
