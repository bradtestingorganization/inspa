// Add label (#505): read and write an element's accessible-name attribute (`/api/set-attr`).
import { ApiError, readJson, strings, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

/** What the element's attribute is now (core's `AttrInfo`). */
export interface AttrInfoResponse {
  tag: string;
  name: string;
  current?: { kind: string; value: string };
  /** False for an expression or a dependency file; `reason` says why. */
  editable: boolean;
  reason?: string;
  /** Text to offer: an icon child's meaning (`TrashIcon` → "Delete") or an image's file name. */
  suggestion?: string;
  file: string;
}

export interface SetAttrRequest {
  /** The element (`file:line:col`). */
  target: string;
  name: "alt" | "aria-label";
  value: string;
  /** The value the form showed (null: not set): the server refuses `stale` when the code moved on. */
  expect?: string | null;
  route?: string;
}

export interface SetAttrResponse extends TextEditResponse {
  name: string;
  value: string;
}

export interface LabelsApi {
  /** Add label (#505): the element's `alt` / `aria-label` now (`GET /api/set-attr`). */
  attrInfo?(target: string, name: "alt" | "aria-label"): Promise<AttrInfoResponse>;
  /** Add label (#505): write it as one step, no agent (`POST /api/set-attr`). Rejects with an ApiError whose `reason` is the refusal. */
  setAttr?(req: SetAttrRequest): Promise<SetAttrResponse>;
}

async function failOr(res: Response): Promise<Record<string, unknown>> {
  const body = (await readJson(res)) as Record<string, unknown>;
  if (!res.ok || body.ok === false) {
    const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
    throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
  }
  return body;
}

export function labelsApi({ base, fetchImpl }: Http): LabelsApi {
  return {
    async attrInfo(target, name) {
      const body = await failOr(await fetchImpl(`${base}/api/set-attr?${new URLSearchParams({ target, name }).toString()}`));
      const cur = body.current as Record<string, unknown> | undefined;
      return {
        tag: String(body.tag ?? ""),
        name: String(body.name ?? name),
        editable: body.editable !== false,
        file: String(body.file ?? ""),
        ...(cur && typeof cur.value === "string" ? { current: { kind: String(cur.kind ?? "string"), value: cur.value } } : {}),
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        ...(typeof body.suggestion === "string" ? { suggestion: body.suggestion } : {}),
      };
    },
    async setAttr(req) {
      const body = await failOr(
        await fetchImpl(base + "/api/set-attr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) }),
      );
      return {
        file: String(body.file ?? ""),
        src: String(body.src ?? req.target),
        files: strings(body.files),
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Set ${req.name}`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        name: String(body.name ?? req.name),
        value: String(body.value ?? req.value),
      };
    },
  };
}
