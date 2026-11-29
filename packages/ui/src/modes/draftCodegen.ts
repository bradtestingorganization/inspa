import type { BlankDraftLayout } from "../blankDraftModel.js";
import type { DraftCodegen, DraftCodegenResult } from "../draftCodegen.js";
import { ApiError, readJson, type Http } from "../api/http.js";

/**
 * The real draft codegen (#230, master doc › PANEL-Actions P0-7, gate test 5): what "Make code" on a blank draft
 * calls once the canvas is given it as `draftCodegen` (in place of `fakeDraftCodegen`). It sends the free
 * arrangement to the local server's blank-draft routes (#227, packages/cli/src/prototypes.ts):
 *
 *   PUT  /api/drafts/<name>/arrangement { items }   → core writes on-system flex/grid code into `inspa/drafts/<name>/A.tsx`
 *   POST /api/drafts/blank { name }                 → first, when the server has no blank draft of that name yet (404)
 *
 * One request is in flight at a time: a second `makeCode` waits for the first, so the server never sees two writes
 * of one draft racing (and never answers "busy" for our own earlier write). A refusal rejects with the server's
 * plain sentence (it never quotes the layout); a broken reply or no connection with a fixed one.
 */
export const BLANK_DRAFTS_API = "/api/drafts/";

/** The sentence a failure shows when the server gave none (no connection, a reply that isn't the server's). */
export const DRAFT_CODEGEN_UNREACHABLE = "The draft couldn't be saved: inspa isn't answering.";

interface ArrangementReply {
  ok?: boolean;
  file?: unknown;
  offToken?: unknown;
  error?: unknown;
  reason?: unknown;
}

/** A blank-draft write's result: the codegen port's answer plus what the server found off-token (empty when on-system). */
export interface HttpDraftCodegenResult extends DraftCodegenResult {
  /** Off-token values the design check found in the written file (none means on-system). */
  offToken: unknown[];
}

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export function httpDraftCodegen({ base, fetchImpl }: Pick<Http, "base" | "fetchImpl">): DraftCodegen & {
  makeCode(layout: BlankDraftLayout): Promise<HttpDraftCodegenResult>;
} {
  async function send(method: "PUT" | "POST", path: string, payload: unknown): Promise<{ status: number; body: ArrangementReply }> {
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new ApiError(DRAFT_CODEGEN_UNREACHABLE, 0);
    }
    const body = (await readJson(res)) as ArrangementReply;
    if (res.ok && body.ok !== false) return { status: res.status, body };
    // `readJson` turns a non-JSON page into `{ error: <the page> }`: only a JSON reply's sentence is the server's.
    const json = (res.headers.get("content-type") ?? "").includes("json");
    if (res.status === 404 && body.reason === "not-found") return { status: 404, body };
    throw new ApiError(json && str(body.error) ? body.error : DRAFT_CODEGEN_UNREACHABLE, res.status || 500, str(body.reason) ? body.reason : undefined);
  }

  async function write(layout: BlankDraftLayout): Promise<HttpDraftCodegenResult> {
    const route = `${BLANK_DRAFTS_API}${encodeURIComponent(layout.draft)}/arrangement`;
    const items = layout.items;
    let r = await send("PUT", route, { items });
    if (r.status === 404) {
      // No blank draft of this name on disk yet: make it (with the canvas's name, never the server's default), then write.
      const made = await send("POST", `${BLANK_DRAFTS_API}blank`, { name: layout.draft });
      if (made.status === 404) throw new ApiError(DRAFT_CODEGEN_UNREACHABLE, 404);
      r = await send("PUT", route, { items });
      if (r.status === 404) throw new ApiError(str(r.body.error) ? r.body.error : DRAFT_CODEGEN_UNREACHABLE, 404, "not-found");
    }
    if (!str(r.body.file)) throw new ApiError(DRAFT_CODEGEN_UNREACHABLE, 500);
    return { file: r.body.file, items: items.length, written: true, offToken: Array.isArray(r.body.offToken) ? r.body.offToken : [] };
  }

  let last: Promise<unknown> = Promise.resolve();
  return {
    makeCode(layout) {
      const next = last.then(() => write(layout));
      last = next.catch(() => undefined);
      return next;
    },
  };
}
