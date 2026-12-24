// Inline text editing and find/replace text (`/api/text`, `/api/text-edit`, `/api/replace-text`). Also `TextEditResponse`, the answer shape of every no-agent source edit.
import { noteTextAt } from "./source-rev.js";
import { ApiError, readJson, type Http } from "./http.js";

/** Whether a selected element's text is a static string in its source (#236). */
export type TextInfo =
  | {
      editable: true;
      text: string;
      src: string;
      /** #337: where the text lives, for the editor chip. */
      kind?: "jsx-text" | "prop" | "constant" | "data" | "locale";
      /** `file:line[:col]` of the literal that will change; sent back as `at`. */
      at?: string;
      file?: string;
      line?: number;
      /** How it was reached: `<PageHeader title>`, `STATUS_LABEL`, `customer`; for `locale`, the key (`invoices.title`). */
      via?: string;
    }
  | {
      editable: false;
      reason: string;
      message: string;
      expr?: string;
      /** #337: no single literal (`untraced` / `ambiguous`): the agent makes the change. */
      agent?: boolean;
    };

export interface TextEditRequest {
  src: string;
  usage?: string;
  text: string;
  /** The text the designer saw; the server refuses (`stale`) if the source no longer matches. */
  expect?: string;
  /** #337: the literal `readText` reported (`TextInfo.at`); a different one now is `stale`. */
  at?: string;
  /** Pages (#264): the app route the designer is on. */
  route?: string;
}

export interface TextEditResponse {
  file: string;
  src: string;
  files: string[];
  diffs?: unknown;
  /** The step's description, e.g. `Text: "Invoices" → "Bills"`. */
  message: string;
  step?: number;
}

/** Find and replace text (#402). */
export interface TextSearchOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

/** One match in the app's visible copy (core's `TextMatch`). */
export interface TextMatchInfo {
  id: string;
  file: string;
  line: number;
  at: string;
  kind: string;
  via?: string;
  text: string;
  before: string;
  match: string;
  after: string;
  /** An element that renders it, to outline on the canvas. */
  src?: string;
}

export interface TextSearchResult {
  matches: TextMatchInfo[];
  truncated: boolean;
}

export interface ReplaceTextRequest extends TextSearchOptions {
  find: string;
  replace: string;
  ids: string[];
  route?: string;
}

export interface ReplaceTextResponse {
  files: string[];
  diffs?: unknown;
  count: number;
  /** The step's description, e.g. `Replace "Invoice" → "Bill" (3 in 2 files)`. */
  message: string;
  step?: number;
}

export interface TextApi {
  /** Inline text editing (#236): can the element's text be edited in place (`GET /api/text`)? */
  readText?(src: string, usage?: string, text?: string): Promise<TextInfo>;
  /**
   * Inline text editing (#236): rewrite the element's static text, no agent (`POST /api/text-edit`).
   * Rejects with an ApiError whose `reason` is `expression`, `mixed`, `empty`, `unchanged`, `stale`, `busy`, ….
   */
  editText?(req: TextEditRequest): Promise<TextEditResponse>;
  /** Find and replace text (#402): every match in the app's visible copy (`GET /api/replace-text`). */
  findText?(find: string, opts: TextSearchOptions): Promise<TextSearchResult>;
  /**
   * Find and replace text (#402): replace the ticked matches as one step, no agent (`POST /api/replace-text`).
   * Rejects with an ApiError whose `reason` is `stale`, `no-matches`, `invalid`, `busy`, ….
   */
  replaceText?(req: ReplaceTextRequest): Promise<ReplaceTextResponse>;
}

export function textApi({ base, fetchImpl, call }: Http): TextApi {
  return {
    async readText(src, usage, text) {
      const q = `src=${encodeURIComponent(src)}${usage ? `&usage=${encodeURIComponent(usage)}` : ""}${
        text !== undefined ? `&text=${encodeURIComponent(text)}` : ""
      }`;
      const body = await call<Record<string, unknown>>(`/api/text?${q}`);
      if (body.editable === true && typeof body.text === "string") {
        if (typeof body.at === "string") noteTextAt(body.at);
        const kinds = ["jsx-text", "prop", "constant", "data", "locale"] as const;
        const kind = kinds.find((k) => k === body.kind);
        return {
          editable: true,
          text: body.text,
          src: typeof body.src === "string" ? body.src : src,
          ...(kind ? { kind } : {}),
          ...(typeof body.at === "string" ? { at: body.at } : {}),
          ...(typeof body.file === "string" ? { file: body.file } : {}),
          ...(typeof body.line === "number" ? { line: body.line } : {}),
          ...(typeof body.via === "string" ? { via: body.via } : {}),
        };
      }
      return {
        editable: false,
        reason: typeof body.reason === "string" ? body.reason : "unknown",
        message: typeof body.message === "string" ? body.message : "This text can't be edited in place; use the prompt.",
        ...(typeof body.expr === "string" ? { expr: body.expr } : {}),
        ...(body.agent === true ? { agent: true } : {}),
      };
    },
    async editText(req) {
      const res = await fetchImpl(base + "/api/text-edit", {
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
        message: typeof body.message === "string" ? body.message : "Changed the text",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
    async findText(find, opts) {
      const q = new URLSearchParams({ find, matchCase: opts.matchCase ? "1" : "0", wholeWord: opts.wholeWord ? "1" : "0" });
      const body = await call<Record<string, unknown>>(`/api/replace-text?${q.toString()}`);
      if (!Array.isArray(body.matches)) throw new ApiError("replace-text response is malformed", 500);
      return { matches: body.matches as TextMatchInfo[], truncated: body.truncated === true };
    },
    async replaceText(req) {
      const res = await fetchImpl(base + "/api/replace-text", {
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
        files: Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [],
        ...(body.diffs !== undefined ? { diffs: body.diffs } : {}),
        count: typeof body.count === "number" ? body.count : 0,
        message: typeof body.message === "string" ? body.message : "Replaced text",
        ...(typeof body.step === "number" ? { step: body.step } : {}),
      };
    },
  };
}
