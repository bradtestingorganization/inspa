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

/** MO-3 (#1754): the hidden end of an enter or exit. */
export interface MotionFromWire {
  opacity?: number;
  transform?: string;
}

/** MO-3: an enter animation as read (#1753's contract). Times in ms. */
export interface MotionAnimWire {
  preset: "none" | "fade" | "rise" | "scale" | "custom";
  from: MotionFromWire;
  duration: number;
  easing: string;
  delay: number;
  writable: boolean;
  reason?: string;
}

/** MO-3: an exit as read: `supported: false` when React unmounts the element. */
export interface MotionExitWire extends MotionAnimWire {
  supported: boolean;
}

/** MO-3: an enter or exit to write. */
export interface MotionAnimPatchWire {
  preset?: "fade" | "rise" | "scale" | "custom";
  from?: MotionFromWire;
  duration: number;
  easing: string;
  delay?: number;
}

export interface MotionReadResponse {
  transition: MotionTransitionWire[];
  states: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
  source: string;
  system: "css" | "css-module" | "tailwind" | "inline" | "library" | "none";
  writable: boolean;
  why?: string;
  enter?: MotionAnimWire;
  exit?: MotionExitWire;
}

export interface MotionWriteRequest {
  sel: string;
  patch: {
    transition?: MotionTransitionWire[];
    states?: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
    enter?: MotionAnimPatchWire;
    exit?: MotionAnimPatchWire;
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

const PRESETS = new Set(["none", "fade", "rise", "scale", "custom"]);

/** MO-3: an enter or exit from a daemon body, or undefined when the daemon has none (before MO-3). */
function animFrom(raw: unknown): MotionAnimWire | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const from = (r.from && typeof r.from === "object" ? r.from : {}) as Record<string, unknown>;
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    preset: (typeof r.preset === "string" && PRESETS.has(r.preset) ? r.preset : "none") as MotionAnimWire["preset"],
    from: {
      ...(typeof from.opacity === "number" ? { opacity: from.opacity } : {}),
      ...(typeof from.transform === "string" ? { transform: from.transform } : {}),
    },
    duration: num(r.duration),
    easing: typeof r.easing === "string" ? r.easing : "ease-out",
    delay: num(r.delay),
    writable: r.writable === true,
    ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
  };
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
    ...enterExit(body),
  };
}

function enterExit(body: Record<string, unknown>): Pick<MotionReadResponse, "enter" | "exit"> {
  const enter = animFrom(body.enter);
  const exitBase = animFrom(body.exit);
  const exitRaw = body.exit as Record<string, unknown> | undefined;
  return {
    ...(enter ? { enter } : {}),
    ...(exitBase ? { exit: { ...exitBase, supported: exitRaw?.supported !== false } } : {}),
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
