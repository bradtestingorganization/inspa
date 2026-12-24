// Prompt edits (`POST /api/edit`, NDJSON progress), cancel and undo.
import type { RequestImage } from "../images.js";
import type { AssetUploadRequest } from "../assets.js";
import type { MultiEditSelection } from "../protocol.js";
import type { DrawnMark } from "@inspa/editor";
import type { DesignFinding, FileDiff as ProtocolFileDiff, ReviewAsk } from "@inspa/protocol";
import { ApiError, readJson, type Http } from "./http.js";
import { noteOwnEdit } from "./source-rev.js";

/**
 * An open run (#1133, #1134): nothing is selected and the agent finds what to change. `visible`: the routes of the
 * screens on the canvas; `focus`: the one in focus. Protocol `EditTargetSchema`.
 */
export interface OpenEditTarget {
  kind: "open";
  visible?: string[];
  focus?: string;
}

export interface EditRequest {
  /** Absent only for an open run (`target`). */
  selection?: MultiEditSelection;
  /** An open run (#1134): no selection, and the agent states its plan (the `plan` event) before it edits. */
  target?: OpenEditTarget;
  prompt: string;
  /** The chat it is a message of; left out, the design's most recent one. */
  chat?: string;
  /** Chain editing (#207): forget the session's earlier steps before this edit. */
  fresh?: boolean;
  /** Prompt thread (#256): "Edit and rerun" of this thread entry. */
  replaces?: string;
  /** Reference images (#269): visual context for this edit. */
  images?: RequestImage[];
  /** Asset drop (#296) "Use here": the file to add to the assets folder as part of this edit. */
  asset?: AssetUploadRequest;
  /** Pages (#264): the app route the designer is on; the session step records it. */
  route?: string;
  /**
   * Screen run (#1138 SR-2, #1140 SR-3): the prompt is aimed at this screen. `page` and `own` are hints the server
   * re-derives from route discovery; `own` is the files the editor saw only this screen draw (the runtime fallback).
   */
  screen?: { route: string; page?: string; own?: string[] };
  /** Before / after (#1369): the designer's frame (CSS px) and the theme forced in it, so the step is shot in the same conditions. */
  view?: ShotView;
  /** Make token (#409): a new design token the edit adds to the tokens file first (same step). */
  token?: { name: string; value: string; kind?: string };
  /** Draw on the page (#734): the marks drawn over the screen, each with the element under it. */
  marks?: DrawnMark[];
  /** Plan first (#736): the plan the designer approved; the agent carries it out in this edit. */
  plan?: { steps: string[]; answers?: Array<{ question: string; answer: string }> };
  /** The pull request comment it asks to fix. */
  review?: ReviewAsk;
  /** RN-10 (#443): when the agent's step fails, the server sends it back once with the error before the failure card. */
  oneFix?: boolean;
  /** The agent works in its own copy of the app, beside what else is going; its change lands when it is done. */
  background?: boolean;
  /** RN-10 Fix it (#443): start from the step this failed run held back, after `runs.resolve { kind: "failure", choice: "fix" }`. */
  fromHeldStep?: string;
  /** CM-3e (#1009): this run's leash, over the project's controls for this run only (never saved). */
  mode?: "ask" | "visual" | "auto";
  /** The answer to "Only here, or everywhere?", when it was already given. */
  reach?: "here" | "all";
}

/** Before / after (#1369): the size of the designer's frame and the theme forced in it. */
export interface ShotView {
  width: number;
  height: number;
  theme?: string;
  /**
   * RN-11 (#444): for the check pass alone, the frame state the frame shows (none for the app's own data), its other
   * states on the canvas, and the routes of the other canvas screens Used on (IN-11) names. @inspa/protocol's
   * `EditViewSchema` holds the caps.
   */
  state?: string;
  states?: string[];
  usedOn?: string[];
}

/** The endpoint (#9) may return more fields; the UI only relies on these. */
export interface EditResult {
  ok?: boolean;
  message?: string;
  [key: string]: unknown;
}

/**
 * One progress event from `POST /api/edit` (NDJSON). Mirrors `EditEvent` from
 * @inspa/core (edit/events.ts), which owns the wire format; the UI only reads
 * these fields, so it doesn't depend on core.
 */
export interface EditStreamEvent {
  /** `thread` (#256) comes first and names the edit's prompt-thread entry (`id`). */
  type: "thread" | "started" | "context" | "agent-output" | "files-changed" | "done" | "error" | (string & {});
  id?: string;
  jobId?: string;
  summary?: string;
  /** On `done`: the History step it landed as. */
  step?: number;
  /** On `done`: one plain-language line (#334). */
  headline?: string;
  message?: string;
  reason?: string;
  /** On `error` with `reason: "agent-failed"` (#1222): a one-line fix (sign in, install, pick another model). */
  hint?: string;
  files?: string[];
  /** On `done`: per-file unified diffs (#127). */
  diffs?: FileDiff[];
  /** On `done`: off-system values the edit added (#117). */
  findings?: Finding[];
  durationMs?: number;
  event?: { type: string; message: string };
  /** On `agent-output`, in a parallel multi-select (#1367): which of the concurrent calls said it. */
  group?: { index: number; file: string };
  /** On `group` (#1367): one of the change's agent calls (one per file) was queued, started or ended. */
  index?: number;
  of?: number;
  file?: string;
  elements?: number;
  state?: string;
  /** On `done` (#1367): what each call did, and whether one failed while the others landed. */
  groups?: unknown;
  partial?: boolean;
  /** On `question` (RN-6) and `merge` (RN-7), from the engine's runs desk: the daemon's id for the run, for `/api/runs/answer` and `/resolve`. */
  runId?: string;
  questionId?: string;
  text?: string;
  quickAnswers?: string[];
  target?: string;
  merge?: { element: string; ours: { who: string; source: string }; theirs: { who: string; source: string } };
  /** On `plan` (#1133), an open run's first step: the screens it will change (`*`: every one) and one line per file. */
  screens?: string[];
  items?: Array<{ file: string; screen?: string; why?: string }>;
}

/** One changed file's diff: `FileDiffSchema` in @inspa/protocol (core's `FileDiff`). */
export type FileDiff = ProtocolFileDiff;

/**
 * One finding an edit added: `DesignFindingSchema` in @inspa/protocol (core's `Finding` in guardrails/offSystem.ts), an
 * off-system value or a `client-boundary` one (#1174) explained by `message`. `kind` stays open: `parseFindings` keeps
 * kinds a newer server adds.
 */
export type Finding = Omit<DesignFinding, "kind"> & { kind: DesignFinding["kind"] | (string & {}) };

/**
 * Keep only well-formed findings from untrusted JSON. Returns undefined when the
 * server didn't run the check (older CLI), so the UI shows nothing rather than "on-system".
 */
export function parseFindings(v: unknown): Finding[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter(
      (f): f is Finding =>
        !!f &&
        typeof f === "object" &&
        typeof (f as Finding).file === "string" &&
        typeof (f as Finding).line === "number" &&
        typeof (f as Finding).kind === "string" &&
        typeof (f as Finding).value === "string" &&
        ((f as Finding).suggestion === undefined || typeof (f as Finding).suggestion === "string"),
    )
    .map((f) => {
      // Keep `message` only when it is a string; drop anything else the server sent.
      const { message, ...rest } = f;
      return typeof message === "string" ? { ...rest, message } : rest;
    });
}

/** Keep only well-formed diffs from untrusted JSON. */
export function parseDiffs(v: unknown): FileDiff[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (d): d is FileDiff =>
      !!d &&
      typeof d === "object" &&
      typeof (d as FileDiff).file === "string" &&
      typeof (d as FileDiff).diff === "string" &&
      typeof (d as FileDiff).added === "number" &&
      typeof (d as FileDiff).removed === "number",
  );
}

export interface EditOptions {
  /** Receives each streamed event as it arrives. */
  onEvent?: (e: EditStreamEvent) => void;
  signal?: AbortSignal;
}

export interface UndoResult {
  /** Every file the undo touched (restored or removed), sorted. */
  files: string[];
}

export const NDJSON = "application/x-ndjson";

/** One line of progress text for an event, or null if it has none worth showing. */
export function describeEvent(e: EditStreamEvent): string | null {
  switch (e.type) {
    case "started":
      return "Starting your agent…";
    case "context":
      return e.summary ? `Context: ${e.summary}` : "Built the context";
    case "agent-output":
      // A parallel multi-select (#1367): each call's lines start with its file's name.
      return e.event?.message ? (e.group?.file ? `${baseName(e.group.file)}: ${e.event.message}` : e.event.message) : null;
    case "group":
      if (e.state === "running") return `${baseName(e.file)}: started`;
      if (e.state === "failed") return `${baseName(e.file)}: failed. ${e.message ?? ""}`.trim();
      return e.state === "done" ? `${baseName(e.file)}: done` : null;
    case "files-changed":
      return e.files?.length ? `Changed ${e.files.join(", ")}` : null;
    case "plan":
      return e.items?.length ? `Plan: ${e.items.map((i) => baseName(i.file)).join(", ")}` : null;
    default:
      return null;
  }
}

const baseName = (file: string | undefined) => (file ? file.split("/").pop()! : "");

/** Parse an NDJSON body, calling `onLine` per object. */
async function readNdjson(body: ReadableStream<Uint8Array>, onLine: (v: EditStreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const flush = (line: string) => {
    if (!line.trim()) return;
    try {
      onLine(JSON.parse(line) as EditStreamEvent);
    } catch {
      /* ignore a garbled line */
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      flush(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  flush(buf + decoder.decode());
}

export interface EditApi {
  edit(req: EditRequest, opts?: EditOptions): Promise<EditResult>;
  /** Cancel the running edit, if any. */
  /** Stops the run with this daemon id (the stream's `started` jobId), else the newest one. */
  cancelEdit?(runId?: string): Promise<void>;
  /**
   * Undo the last completed edit (`POST /api/undo`, #107). Resolves with the files
   * put back; rejects with an ApiError whose `reason` is `nothing-to-undo`, `busy`
   * or `conflict` (409) when it can't.
   */
  undo?(): Promise<UndoResult>;
}

export function editApi({ base, fetchImpl, call }: Http): EditApi {
  return {
    async edit(req, opts = {}) {
      const res = await fetchImpl(base + "/api/edit", {
        method: "POST",
        headers: { "content-type": "application/json", accept: `${NDJSON}, application/json` },
        body: JSON.stringify(req),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.includes(NDJSON) || !res.body) {
        // Plain JSON: an older server, or a 400/409 before the job started.
        const body = (await readJson(res)) as Record<string, unknown>;
        if (!res.ok || body.ok === false) {
          const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
          // RN-10 (#443): a fix refused its held step says why (`not-fixed`, `invalid-request`).
          throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined);
        }
        // #1754: the selection's tokens for the files it changed are of the text before it until the page's hot update.
        if (Array.isArray(body.files)) noteOwnEdit(body.files.filter((f): f is string => typeof f === "string"));
        return body as EditResult;
      }
      let last: EditStreamEvent | undefined;
      let thread: string | undefined;
      await readNdjson(res.body, (e) => {
        if (e.type === "thread" && typeof e.id === "string") thread = e.id;
        else last = e;
        opts.onEvent?.(e);
      });
      const end = last as EditStreamEvent | undefined;
      if (end?.type === "done") {
        // #1754: the selection's tokens for the files it changed are of the text before it until the page's hot update.
        if (Array.isArray(end.files)) noteOwnEdit(end.files.filter((f): f is string => typeof f === "string"));
        return {
          ok: true,
          message: end.summary,
          ...(end.headline ? { headline: end.headline } : {}),
          files: end.files,
          ...(end.diffs ? { diffs: end.diffs } : {}),
          ...(end.findings ? { findings: end.findings } : {}),
          ...(end.groups ? { groups: end.groups } : {}),
          ...(end.partial ? { partial: true } : {}),
          durationMs: end.durationMs,
          jobId: end.jobId,
          ...(thread ? { thread } : {}),
        };
      }
      if (end?.type === "error") throw new ApiError(end.message ?? "The edit failed", 500, end.reason, end.files, end.hint);
      throw new ApiError("The Inspa server closed the connection before the edit finished", 502);
    },
    async cancelEdit(runId) {
      // JSON content type: the local server rejects any other type on POST (#145).
      await call("/api/edit/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(runId ? { runId } : {}) });
    },
    async undo() {
      const res = await fetchImpl(base + "/api/undo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = (await readJson(res)) as Record<string, unknown>;
      if (!res.ok || body.ok === false) {
        const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
        const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : undefined;
        throw new ApiError(msg, res.ok ? 500 : res.status, typeof body.reason === "string" ? body.reason : undefined, files);
      }
      const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [];
      return { files };
    },
  };
}
