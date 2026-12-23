// Motion in source (GET/POST /api/motion): how an element appears, leaves, reacts to the pointer and changes, read and
// written in the styling it already uses.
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

export type MotionPresetWire = "fade" | "slide-up" | "slide-down" | "scale" | "pop" | "custom";

/** An entrance or exit as read. Times in ms. */
export interface MotionAnimWire {
  preset: MotionPresetWire | "none";
  duration: number;
  easing: string;
  delay: number;
  writable: boolean;
  reason?: string;
}

export interface MotionExitWire extends MotionAnimWire {
  /** False when nothing hides the element where its styles can see it: `reason` says why. */
  supported: boolean;
  hiddenClass?: string;
}

export interface MotionHoverWire {
  preset: "lift" | "grow" | "shrink" | "dim" | "custom" | "none";
  others: boolean;
}

/** An entrance or exit to write. Without a preset, only the timing changes. */
export interface MotionAnimPatchWire {
  preset?: MotionPresetWire;
  duration: number;
  easing: string;
  delay?: number;
}

/** The element, and how far a change reaches: with `definition`, one use of that component; `all`, every use. */
export interface MotionTargetWire {
  src: string;
  definition?: string;
  all?: boolean;
}

export interface MotionReadResponse {
  transition: MotionTransitionWire[];
  states: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
  source: string;
  system: "css" | "css-module" | "tailwind" | "inline" | "library" | "none";
  writable: boolean;
  why?: string;
  enter: MotionAnimWire;
  exit: MotionExitWire;
  hover: MotionHoverWire;
  /** After a write: where the element starts now, when its lines moved. */
  movedTo?: string;
}

export interface MotionWriteRequest {
  sel: string;
  definition?: string;
  all?: boolean;
  /** How Your edits lists it. */
  title?: string;
  patch: {
    transition?: MotionTransitionWire[];
    states?: Partial<Record<MotionStateWire, MotionDeclWire[]>>;
    enter?: MotionAnimPatchWire | null;
    exit?: MotionAnimPatchWire | null;
    hover?: "lift" | "grow" | "shrink" | "dim" | null;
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
  motionRead?(target: MotionTargetWire): Promise<MotionReadResponse>;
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

const NO_ANIM = { preset: "none" as const, duration: 0, easing: "ease", delay: 0, writable: false };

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
    enter: { ...NO_ANIM, ...(body.enter as Partial<MotionAnimWire> | undefined) },
    exit: { ...NO_ANIM, supported: false, ...(body.exit as Partial<MotionExitWire> | undefined) },
    hover: { preset: "none", others: false, ...(body.hover as Partial<MotionHoverWire> | undefined) },
    ...(typeof body.movedTo === "string" ? { movedTo: body.movedTo } : {}),
  };
}

export function motionApi({ base, fetchImpl }: Http): MotionApi {
  return {
    async motionRead({ src, definition, all }) {
      const q = new URLSearchParams({ sel: src, ...(definition ? { definition } : {}), ...(all ? { all: "1" } : {}) });
      return motionFrom(await failOr(await fetchImpl(`${base}/api/motion?${q.toString()}`)));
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
