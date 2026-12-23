/**
 * Event types for an edit job (`runEdit`). This is the one module the CLI's
 * HTTP/WebSocket API (#9) and the UI (#44) import, so the wire format lives here.
 * Every event is plain JSON-serialisable data.
 */
import type { EditContext } from "@inspa/agents";
import type { AskFirstReason } from "../guardrails/ask-first.js";
import type { SharedPart } from "../guardrails/shared-parts.js";
import type { EditTiming } from "./timing.js";
import type { EditDoneEvent, EditErrorEvent, EditEvent as ProtocolEditEvent } from "@inspa/protocol";

/**
 * The selected element, in the overlay's shape. It mirrors the Vite plugin's
 * `data-inspa-*` attributes: `src` is `data-inspa-src` ("path:line:col",
 * relative to the project root) and `component` is `data-inspa-component`.
 */
export interface Selection {
  /** `data-inspa-src`, e.g. `src/billing/InvoiceTable.tsx:42:5`. */
  src: string;
  /** `data-inspa-component`, e.g. `InvoiceTable`. */
  component?: string;
  /** `data-inspa-usage`, where a composite element is used, if stamped. */
  usage?: string;
  /** Props shown in the overlay, if any. */
  props?: Record<string, unknown>;
  /**
   * What the designer chose to edit when the element is a shared component (#118):
   * `instance` — just this use (`src` is then the call site), `component` — the
   * component definition, which changes every use.
   */
  scope?: EditScope;
  /** With `scope: "instance"`: where the component itself is defined (`file:line:col`). */
  definition?: string;
  /**
   * #1611: the element has no source of its own, and `src` is the USAGE that rendered it: where
   * `component` is used in the project's own files. The component itself is not in the project
   * (`outside`: a file outside the project folder, `definedIn`; `package`: an installed package)
   * or nothing records where the element is written (`unknown`).
   */
  usageOf?: UsageOf;
  /** How many JSX uses of the component the UI counted (`GET /api/usages`). */
  uses?: number;
  /** The element's computed styles, as the overlay read them (#188). */
  styles?: Record<string, string>;
  /**
   * Multi-select (#257): the other selected elements. The same request applies
   * to each of them too, in the same job (one session step). Each one's `src` is
   * where to edit it (its call site for a shared component's instance).
   */
  also?: AlsoSelected[];
  /** Select matching (#445): how many elements the selection covers (several may share one `src`). */
  count?: number;
}

/** What a selection whose `src` is a usage is a usage of (#1611). */
export interface UsageOf {
  component: string;
  from: "outside" | "package" | "unknown";
  definedIn?: string;
  package?: string;
}

/** One more element of a multi-selection (#257). */
export interface AlsoSelected {
  src: string;
  component?: string;
  usage?: string;
  props?: Record<string, unknown>;
  /**
   * Their components (#1368): like `Selection.scope`, for this element. `component`: `src` is the
   * shared component's definition, edited once for every use. `instance`: `src` is one call site.
   */
  scope?: EditScope;
  /** With `scope: "instance"`: where the component itself is defined (`file:line:col`). */
  definition?: string;
  /** How many JSX uses of the component the UI counted. */
  uses?: number;
}

/** At most this many elements in one multi-selection edit (the primary included). */
export const MAX_SELECTED = 20;

export type EditScope = "instance" | "component";

/**
 * Why an edit job failed (protocol `EditErrorReasonSchema`): `busy` (another edit is running for this root), `timeout`,
 * `cancelled` (the signal fired or `job.cancel()`), `invalid-request` (bad `src`, file outside root, empty prompt),
 * `context-failed`, `agent-failed` (the agent threw), `git-failed` (no git work tree, or git failed).
 */
export type EditErrorReason = EditErrorEvent["reason"];

/**
 * One event of an edit job, as `runEdit` yields it: inferred from `@inspa/protocol`'s `EditEventSchema` (#1771), so the
 * stream the editor parses and the one core sends are one type. A field core sends is added to the schema first.
 */
export type EditEvent = WithCoreShapes<ProtocolEditEvent>;

/**
 * The schema keeps two fields open (`z.looseObject`: any extra key passes): the agent's context and the step's timing.
 * Core sends its own richer types there, so the inferred member takes them in place of the open object.
 */
type WithCoreShapes<E> = E extends { type: "context" }
  ? Omit<E, "context"> & { context: EditContext }
  : E extends EditDoneEvent
    ? Omit<E, "timing"> & { timing?: EditTiming }
    : E;

/** RN-10: a failed step held back (protocol `RunFailureSchema`, on the `error` event). */
export type EditFailureCard = NonNullable<EditErrorEvent["failure"]>;

/** What one call of a parallel multi-select did (#1367; protocol `EditGroupResultSchema`, on the `done` event). */
export type EditGroupResult = NonNullable<EditDoneEvent["groups"]>[number];

export type EditEventType = EditEvent["type"];

/** Ask first (#142): why a step was held for approval, and where. */
export interface NeedsApproval {
  /** The run (job) id to approve or reject. */
  id: string;
  /** `refs/inspa/runs/<id>`. */
  ref: string;
  reasons: AskFirstReason[];
  /** The `maxFiles` the step was checked against. */
  maxFiles: number;
  /** Locked elements (`file:line`) the step changed. */
  locked?: string[];
  /** Packages the step added to a `package.json`. */
  dependencies?: string[];
  /** Shared parts the step changes everywhere, the widest first. */
  shared?: SharedPart[];
  /** It was asked to change only one place, and still changed a shared part. */
  onlyHere?: boolean;
}

/** True for the last event of a job (`done` or `error`). */
export function isTerminalEvent(e: EditEvent): e is Extract<EditEvent, { type: (EditDoneEvent | EditErrorEvent)["type"] }> {
  return e.type === "done" || e.type === "error";
}
