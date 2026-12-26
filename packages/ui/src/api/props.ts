// Instance props, slots and links (`/api/props`, `/api/prop-edit`, `/api/slots`, `/api/slot-edit`, `/api/link`).
import { ApiError, readJson, type Http } from "./http.js";
import type { TextEditResponse } from "./text.js";

/** What a prop is set to (#212); `remove` deletes the attribute so the component's default applies. */
export type PropValue =
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "number"; value: number }
  | { kind: "expression"; code: string }
  | { kind: "remove" };

export interface CallSiteProp {
  name: string;
  kind: "string" | "boolean" | "number" | "expression";
  /** String text, `"true"`/`"false"`, the number, or the expression's source. */
  value: string;
  line: number;
}

export interface CallSiteProps {
  tag: string;
  props: CallSiteProp[];
  spreads: string[];
  src: string;
}

export interface PropEditRequest {
  /** The call site, `file:line:col` (the selection's `usage`). */
  src: string;
  name: string;
  value: PropValue;
  /** The value the designer saw (`CallSiteProp.value`), or null for "not set"; a mismatch is `stale`. */
  expect?: string | null;
  /** Pages (#264): the app route the designer is on. */
  route?: string;
}

/** One item of a slot (core's `SlotItem`): an element, plain text, or code in braces. */
export interface SlotItem {
  kind: "element" | "text" | "expression";
  /** element: the tag as written (empty for a fragment). */
  tag?: string;
  /** text: the text; expression: its source on one line. */
  text?: string;
  /** element: `file:line:col` of its tag (the overlay's stamp). */
  src?: string;
  component?: boolean;
}

/** A slot of an instance (core's `SlotInfo`): its children, or a prop the component types as JSX. */
export interface SlotInfo {
  name: string;
  kind: "children" | "prop";
  /** A render prop: code the agent edits. */
  render: boolean;
  declared: boolean;
  type?: string;
  description?: string;
  /** The component needs it: Clear is refused. */
  required: boolean;
  written: "empty" | "jsx" | "text" | "code";
  items: SlotItem[];
  /** Written in place; false: the agent edits it. */
  editable: boolean;
  line?: number;
}

export interface InstanceSlots {
  tag: string;
  src: string;
  /** The instance's component in the catalog. */
  component?: { name: string; file: string };
  slots: SlotInfo[];
}

/** One slot edit (core's `SlotRequestOp`): fill/insert/replace name a Library component, never raw JSX. */
export type SlotOp =
  | { op: "fill" | "insert"; slot: string; component: { name: string; file: string } }
  | { op: "replace"; slot: string; index: number; component: { name: string; file: string } }
  | { op: "text"; slot: string; text: string; index?: number }
  | { op: "clear"; slot: string; index?: number }
  | { op: "move"; slot: string; index: number; to: number };

export interface SlotEditResponse extends TextEditResponse {
  /** Required props of the inserted component it couldn't default (set them in Props). */
  missing: string[];
  importAdded?: string;
}

/** One component at a place in the code, and the props that pick its look (core's `VariantGroup`). */
export interface VariantGroup {
  component: string;
  /** Where a pick is written. */
  src: string;
  /** `src` as a selection token, when it isn't the place asked about. */
  token?: string;
  /** Props are also spread in there. */
  spreads: boolean;
  /** The component itself, `file#Name`, when it is the project's own. */
  definition?: string;
  props: Array<{
    name: string;
    kind: "choice" | "switch";
    values: string[];
    /** Which of `values` are written as numbers. */
    numbers?: string[];
    default?: string;
    description?: string;
    current?: CallSiteProp;
  }>;
}

export interface PropsApi {
  /** The variants of the component used at `src`, and of the one it is drawn as (`GET /api/instance-variants`). */
  readVariants?(src: string): Promise<VariantGroup[]>;
  /** Instance props (#212): the attributes written on a call site (`GET /api/props`). */
  readProps?(src: string): Promise<CallSiteProps>;
  /**
   * Instance props (#212): set or remove one JSX attribute at a call site, no agent (`POST /api/prop-edit`).
   * Rejects with an ApiError whose `reason` is `unchanged`, `stale`, `invalid`, `not-found`, `busy`, ….
   */
  editProp?(req: PropEditRequest): Promise<TextEditResponse>;
  /** Slots: the instance's children and JSX-typed props, with what each holds (`GET /api/slots`). */
  readSlots?(src: string): Promise<InstanceSlots>;
  /**
   * Slots: one edit of one slot at the call site `src`, as one step, no agent (`POST /api/slot-edit`).
   * Rejects with an ApiError whose `reason` is `code`, `not-text`, `name-clash` (the agent can do
   * those), `required`, `unchanged`, `not-found`, `invalid` or `busy`.
   */
  editSlot?(req: { src: string; op: SlotOp; route?: string }): Promise<SlotEditResponse>;
  /** Link to screen (#437): make element `src` navigate to `href` (`POST /api/link`), no agent. */
  linkElement?(req: { src: string; href: string; route?: string }): Promise<TextEditResponse>;
}

export function propsApi({ base, fetchImpl, call }: Http): PropsApi {
  return {
    async readProps(src) {
      const body = await call<Record<string, unknown>>(`/api/props?src=${encodeURIComponent(src)}`);
      if (typeof body.tag !== "string" || !Array.isArray(body.props)) throw new ApiError("props response is malformed", 500);
      return {
        tag: body.tag,
        props: body.props as CallSiteProp[],
        spreads: Array.isArray(body.spreads) ? body.spreads.filter((x): x is string => typeof x === "string") : [],
        src: typeof body.src === "string" ? body.src : src,
      };
    },
    async readVariants(src) {
      const body = await call<Record<string, unknown>>(`/api/instance-variants?src=${encodeURIComponent(src)}`);
      if (!Array.isArray(body.groups)) throw new ApiError("variants response is malformed", 500);
      return body.groups as VariantGroup[];
    },
    async editProp(req) {
      const res = await fetchImpl(base + "/api/prop-edit", {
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
        src: String(body.src ?? req.src),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Set ${req.name}`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
    async readSlots(src) {
      const body = await call<Record<string, unknown>>(`/api/slots?src=${encodeURIComponent(src)}`);
      if (typeof body.tag !== "string" || !Array.isArray(body.slots)) throw new ApiError("slots response is malformed", 500);
      const comp = body.component as Record<string, unknown> | undefined;
      return {
        tag: body.tag,
        src: typeof body.src === "string" ? body.src : src,
        ...(comp && typeof comp.name === "string" && typeof comp.file === "string" ? { component: { name: comp.name, file: comp.file } } : {}),
        slots: body.slots as SlotInfo[],
      };
    },
    async editSlot(req) {
      const res = await fetchImpl(base + "/api/slot-edit", {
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
        src: String(body.src ?? req.src),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Edited ${req.op.slot}`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
        missing: Array.isArray(body.missing) ? body.missing.filter((f): f is string => typeof f === "string") : [],
        ...(typeof body.importAdded === "string" ? { importAdded: body.importAdded } : {}),
      };
    },
    async linkElement(req) {
      const res = await fetchImpl(base + "/api/link", {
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
        src: String(body.src ?? req.src),
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        message: typeof body.message === "string" ? body.message : `Link to ${req.href}`,
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
  };
}
