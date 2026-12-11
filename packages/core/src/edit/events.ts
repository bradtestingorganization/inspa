/**
 * Event types for an edit job (`runEdit`). This is the one module the CLI's
 * HTTP/WebSocket API (#9) and the UI (#44) import, so the wire format lives here.
 * Every event is plain JSON-serialisable data.
 */
import type { AgentErrorKind, OpenPlanItem } from "@inspa/agents";
import type { AgentEvent, AgentUsage, EditContext } from "../agent/types.js";
import type { FileDiff } from "./diff.js";
import type { Finding } from "../guardrails/offSystem.js";
import type { BehaviourChange } from "../guardrails/visual-only.js";
import type { AskFirstReason } from "../guardrails/ask-first.js";
import type { EditTiming } from "./timing.js";
import type { StepCheck } from "@inspa/protocol";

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

/** Why an edit job failed. */
export type EditErrorReason =
  /** Another edit is already running for this root. */
  | "busy"
  /** `timeoutMs` elapsed before the agent finished. */
  | "timeout"
  /** The caller's `AbortSignal` fired, or `job.cancel()` was called. */
  | "cancelled"
  /** The selection or prompt was invalid (bad `src`, file outside root, empty prompt). */
  | "invalid-request"
  /** Building the context failed. */
  | "context-failed"
  /** The agent threw. */
  | "agent-failed"
  /** `root` is not inside a git work tree, or git failed. */
  | "git-failed";

export type EditEvent =
  | {
      type: "started";
      jobId: string;
      root: string;
      selection: Selection;
      prompt: string;
      agent: string;
      /** ISO timestamp. */
      at: string;
    }
  | {
      /**
       * An open run's plan (#1133), its first step: the screens it changes (`*`: every screen) and one line per file.
       * The edit that follows writes only these files and their stylesheets, unless it asks for a wider search.
       */
      type: "plan";
      jobId: string;
      screens: string[];
      items: OpenPlanItem[];
    }
  | {
      type: "context";
      jobId: string;
      /** One-line human summary, e.g. `<InvoiceTable> src/billing/InvoiceTable.tsx:42 · 12 tokens`. */
      summary: string;
      context: EditContext;
      /** The saved project context (`inspa/context/`) the run was told about, root-relative. */
      used?: string[];
      /** A screen run (#1138): the files it may edit (its page, exclusive imports and their stylesheets), root-relative. */
      scope?: string[];
    }
  | {
      type: "agent-output";
      jobId: string;
      /** The agent's progress event, passed through. */
      event: AgentEvent;
      /** Parallel multi-select (#1367): which of the concurrent calls said it (see the `group` event). */
      group?: { index: number; file: string };
    }
  | {
      /**
       * Parallel multi-select (#1367): the change runs as one agent call per source file, at the
       * same time. One event per call up front, one when it starts and one when it ends, so the UI shows each file's state.
       */
      type: "group";
      jobId: string;
      /** 0-based index of the call, and how many calls the change runs as. */
      index: number;
      of: number;
      /** The call's source file (root-relative), and how many of the selected elements are in it. */
      file: string;
      elements: number;
      /** `queued` is sent for every call before the first one starts, so the UI can list them all. */
      state: "queued" | "running" | "done" | "failed";
      /** `done`: the call's summary. `failed`: why. */
      message?: string;
    }
  | {
      type: "files-changed";
      jobId: string;
      /** Files whose state changed during the job, relative to `root`, forward slashes, sorted. */
      files: string[];
    }
  | {
      type: "done";
      jobId: string;
      files: string[];
      /** Unified diff per changed file against its pre-edit state (#127); absent if it couldn't be computed. */
      diffs?: FileDiff[];
      /**
       * Off-system values the edit added (#117): raw colours / px spacing / font sizes / radii instead of
       * the project's tokens. `[]` means on-system; absent if the check couldn't run.
       */
      findings?: Finding[];
      /**
       * Visual only (#239): the change touches logic, not only classNames, styles, tokens and JSX structure
       * (`guardrails/visual-only.ts`). Each reason names its file. Absent for a visual change, or when it couldn't be read.
       */
      behaviourChange?: BehaviourChange;
      /** The agent's summary. */
      summary: string;
      /**
       * #1592: files of the edit that an agent which cannot announce its writes also changed outside the
       * selected element. The summary says so too (`alsoChangedNote`); the step's diff shows what.
       */
      alsoChanged?: string[];
      /** One plain-language line (#334), shown before the summary. */
      headline?: string;
      /**
       * Designer scope (#737): files the agent changed outside `designerScope` in inspa.config.json.
       * `reverted` were put back (they are not in `files`); `kept` could not be. Absent when there were none.
       */
      outOfScope?: { reverted: string[]; kept: string[] };
      /** What the agent run cost (#995), as the provider reported it; absent when it reported nothing. */
      usage?: AgentUsage;
      /**
       * Credit (#141): the adapter that ran (`claude`, `openai`, `cursor`, `fake`) and the model it ran on (the
       * provider's report first, else the one it was asked for). The session adds the person to the step.
       */
      author?: { agent: string; model?: string };
      /**
       * Where the time went (#1372), from queued to the agent finishing, with the model and mode.
       * The caller adds when it recorded the step and when the hot reload was seen.
       */
      timing?: EditTiming;
      /** Scoped mode (#1370): the edit needed a wider search (the scoped run was retried as the open task). */
      widened?: boolean;
      /**
       * Parallel multi-select (#1367): the change ran as one agent call per source file; what each
       * call did. A failed call's files were put back, so `files` holds only what landed.
       */
      groups?: EditGroupResult[];
      /** With `groups`: at least one call failed. The designer keeps what landed, or undoes the step. */
      partial?: boolean;
      /**
       * Ask first (#142): the step went over the designer's ask-first rules, so it did not land. It is held on
       * `ref` and the files are as they were before it; `files` and `diffs` say what it would change. Approve
       * or reject it by `id` (`landHeldRun` / `dropHeldRun`).
       */
      needsApproval?: NeedsApproval;
      /**
       * The check pass (#444, `RunEditOptions.checkPass`): what the step lands with: the last look, the failed first
       * one when the agent was sent back once, and `marked` when it still fails. Absent when the check pass is off.
       */
      check?: StepCheck;
      durationMs: number;
    }
  | {
      type: "error";
      jobId: string;
      reason: EditErrorReason;
      message: string;
      /** With `reason: "agent-failed"` (#1222): what kind of agent failure, when the adapter classified it. */
      agentErrorKind?: AgentErrorKind;
      /** With `agentErrorKind` (#1222): a one-line fix the UI shows, e.g. how to sign in. */
      hint?: string;
      /** Files changed before the failure (an agent may have edited some before failing), as they are after any hold-back. */
      files: string[];
      /**
       * RN-10 (#443): the agent's step was held back on `failure.ref` (`refs/inspa/held-steps/<jobId>`) and the files it
       * wrote were put back, so the session never moves onto broken code. Absent when nothing was held back.
       */
      failure?: EditFailureCard;
      durationMs: number;
    };

/** RN-10: a failed step held back (protocol `RunFailureSchema`). */
export interface EditFailureCard {
  /** The step held back, 1-based: an edit is one step. */
  step: number;
  error: { kind?: string; message: string };
  /** The agent already tried one fix itself (the check pass sent it back once). */
  triedFix: boolean;
  choices: Array<"fix" | "undo-step" | "retry-from-last-good">;
  /** Where the held step is kept: `refs/inspa/held-steps/<jobId>`. */
  ref: string;
}

/** What one call of a parallel multi-select did (#1367). */
export interface EditGroupResult {
  /** The call's source file, root-relative. */
  file: string;
  /** How many of the selected elements the call covered. */
  elements: number;
  ok: boolean;
  /** Files the call changed that are in the step (empty for a failed call: its changes were put back). */
  changed: string[];
  /** The agent's summary of this call. */
  summary?: string;
  /** Why the call failed. */
  error?: string;
  /** How long the call ran. */
  durationMs: number;
}

export type EditEventType = EditEvent["type"];

/** True for the last event of a job (`done` or `error`). */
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
}

export function isTerminalEvent(e: EditEvent): e is Extract<EditEvent, { type: "done" | "error" }> {
  return e.type === "done" || e.type === "error";
}
