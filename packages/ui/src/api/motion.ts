// Motion in source (MO-1 #1507, over MO-2 #1533's GET/POST /api/motion): an element's transition and its hover /
// press / focus-visible states, read and written in the styling system it already uses.
import { ApiError, readJson, strings, type Http } from "./http.js";

export interface MotionTransitionWire {
  property: string;
  durationMs: number;
  easing: string;
  delayMs: number;
}

export interface MotionDeclWire {
  prop: string;
  value: string;
}

export type MotionStateWire = "hover" | "active" | "focusVisible";

export interface MotionReadResponse {
  transition: MotionTransitionWire[];
  states: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
  source: string;
  system: "css" | "css-module" | "tailwind" | "inline" | "library" | "none";
  writable: boolean;
  why?: string;
}

export interface MotionWriteRequest {
  sel: string;
  patch: {
    transition?: MotionTransitionWire[];
    states?: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
  };
  route?: string;
}

export interface MotionWriteResponse {
  files: string[];
  message: string;
  step?: number;
  motion: MotionReadResponse;
}

export interface MotionApi {
  /** MO-1: the element's motion as its source says (`GET /api/motion`). */
  motionRead?(sel: string): Promise<MotionReadResponse>;
  /** MO-1: write a transition or state change as one step (`POST /api/motion`). Rejects with an ApiError whose `reason` is the refusal. */
  motionWrite?(req: MotionWriteRequest): Promise<MotionWriteResponse>;
}

async function failOr(res: Response): Promise<Record<string, unknown>> {
  const body = (await readJson(res)) as Record<string, unknown>;
  if (!res.ok || body.ok === false) {
    const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
    throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
  }
  return body;
}

/** The read's shape from a daemon body (the GET's own fields, or a write's `motion`). */
export function motionFrom(body: Record<string, unknown>): MotionReadResponse {
  const states = (body.states ?? {}) as MotionReadResponse["states"];
  return {
    transition: Array.isArray(body.transition) ? (body.transition as MotionTransitionWire[]) : [],
    states: typeof states === "object" && states ? states : {},
    source: String(body.source ?? ""),
    system: (typeof body.system === "string" ? body.system : "none") as MotionReadResponse["system"],
    writable: body.writable === true,
    ...(typeof body.why === "string" ? { why: body.why } : {}),
  };
}

export function motionApi({ base, fetchImpl }: Http): MotionApi {
  return {
    async motionRead(sel) {
      return motionFrom(await failOr(await fetchImpl(`${base}/api/motion?${new URLSearchParams({ sel }).toString()}`)));
    },
    async motionWrite(req) {
      const body = await failOr(
        await fetchImpl(base + "/api/motion", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(req),
        }),
      );
      return {
        files: strings(body.files),
        message: typeof body.message === "string" ? body.message : "Motion",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        motion: motionFrom((body.motion ?? {}) as Record<string, unknown>),
      };
    },
  };
}
