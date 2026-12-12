/**
 * Inline text editing: `GET /api/text` and `POST /api/text-edit`.
 *
 * Inline text editing (#236), no agent:
 *
 *   GET  /api/text?src=…&usage=…&text=…     →  { editable: true, text, src, kind, at, file, via? }
 *                                               | { editable: false, reason, expr?, message, agent?, candidates? }
 *   POST /api/text-edit { src, usage?, text, expect?, at? }  →  { ok: true, file, src, files, diffs, step }
 *
 * The first says whether the selected element's text is a static string in its source
 * (or, for a composite such as `<Button>`, at its `usage` call site). The second rewrites
 * exactly that JSX text with core's `editJsxText` and records it as a `text` session step,
 * so it shows in History, undoes like any step, and goes into the session handoff.
 * With `text` (what the element shows), text from an expression is traced to its source
 * literal (#337: a prop at a call site, a constant or label map, seed data; #1005: a `t("key")`
 * string in a locale JSON file, `kind: "locale"` with the key as `via`) and that literal
 * is rewritten; `at` pins the literal the designer was shown. No single literal answers
 * `untraced` / `ambiguous` with `agent: true` and the UI hands the change to the agent.
 * Refusals answer 422 `{ ok: false, reason, expr?, error }` (`expression`, `mixed`, `empty`,
 * `not-found`, `unchanged`, `stale`); a busy root is 409 `busy`.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import {
  checkpoint,
  handEditedFiles,
  editJsxText,
  inspectText,
  TextEditError,
  warmTextParser,
  historyStep,
  isEditRunning,
  recordEdit,
  snapshot,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { parseRoute } from "./request.js";
import { sendJson, readBody, BadRequest, editState } from "./shared.js";
import { checkpointDirect } from "./timing.js";
import { failure } from "../scope-refusal.js";

/** The step's line in History and the handoff: `Text: "Invoices" → "Billing history"`. */
export function textStepPrompt(oldText: string, text: string): string {
  const clip = (t: string) => {
    const one = t.replace(/\s+/g, " ").trim();
    return one.length > 60 ? `${one.slice(0, 57)}…` : one;
  };
  return `Text: "${clip(oldText)}" → "${clip(text)}"`;
}

let warmed = false;
/** How long the server's event loop was held up, at worst, since the last `GET /api/text` (#1285). */
let loopDelay: IntervalHistogram | undefined;

/**
 * #1285: warm the text parser once per process, off the request path, so the first `GET /api/text` (a designer's first
 * double-click, often while the app's other screens are still compiling) does not pay for it; and start watching the
 * event loop, so a slow answer can say whether the server was blocked.
 */
function warmOnce(): void {
  if (warmed) return;
  warmed = true;
  setTimeout(warmTextParser, 0).unref?.();
  try {
    loopDelay = monitorEventLoopDelay({ resolution: 20 });
    loopDelay.enable();
  } catch {
    loopDelay = undefined;
  }
}

/**
 * `Server-Timing` for `GET /api/text` (#1285): how long the lookup took in the server (`text`), and the longest the
 * server's event loop was held up since the previous lookup (`loop`, when known). A slow answer seen by the editor or
 * the compat harness then tells a slow lookup, a blocked server and a request that waited elsewhere (the browser's
 * connection pool, a proxy) apart.
 */
export function textServerTiming(ms: number, loopMaxMs?: number): string {
  const text = `text;desc="text lookup";dur=${Math.max(0, ms).toFixed(1)}`;
  return loopMaxMs === undefined || !Number.isFinite(loopMaxMs)
    ? text
    : `${text}, loop;desc="longest event loop delay";dur=${Math.max(0, loopMaxMs).toFixed(1)}`;
}

/** The longest event-loop delay since the last call, in ms (the histogram's ns), then start over. */
function takeLoopMax(): number | undefined {
  if (!loopDelay || loopDelay.count === 0) return undefined;
  const max = loopDelay.max / 1e6;
  loopDelay.reset();
  return max;
}

/** The request handler for inline text editing: `GET /api/text` and `POST /api/text-edit`; returns true when it handled the request. */
export function createTextEditApi(opts: EditApiOptions) {
  warmOnce();
  const st = editState(opts);
  const { history } = st;

  async function handleTextEdit(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const queuedAt = Date.now();
    let body: {
      src: string;
      usage?: string;
      text: string;
      expect?: string;
      at?: string;
    };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object")
        throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim())
        throw new BadRequest("src is required");
      if (typeof raw.text !== "string")
        throw new BadRequest("text is required");
      route = parseRoute(raw.route);
      body = {
        src: raw.src,
        text: raw.text,
        ...(typeof raw.usage === "string" && raw.usage
          ? { usage: raw.usage }
          : {}),
        ...(typeof raw.expect === "string" ? { expect: raw.expect } : {}),
        ...(typeof raw.at === "string" && raw.at ? { at: raw.at } : {}),
      };
    } catch (e) {
      const error =
        e instanceof BadRequest
          ? e.message
          : "Body must be JSON: { src, text }";
      return sendJson(res, 400, {
        ok: false,
        error,
        reason: "invalid-request",
      });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, {
        ok: false,
        error: "Another edit is still running. Wait for it to finish.",
        reason: "busy",
      });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) {
            await checkpoint(session, {
              kind: "manual",
              summary: "Edits made outside Inspa",
            });
          }
        } catch {
          /* best effort */
        }
      }
      const snap = session
        ? undefined
        : await snapshot(opts.root).catch(() => undefined);
      let result;
      try {
        result = await editJsxText(opts.root, body);
      } catch (e) {
        if (e instanceof TextEditError) {
          return sendJson(res, 422, {
            ok: false,
            error: e.message,
            reason: e.reason,
            ...(e.expr !== undefined ? { expr: e.expr } : {}),
          });
        }
        throw e;
      }
      const wroteAt = Date.now();
      const prompt = textStepPrompt(result.oldText, result.text);
      const diffs = [result.diff];
      history.add(
        historyStep({ prompt, src: result.src, files: [result.file], diffs }),
      );
      let step: number | undefined;
      if (session) {
        try {
          // #1372: a direct edit is timed too (queued, written, recorded, hot reload).
          await checkpointDirect(
            st.timings,
            session,
            {
              kind: "text",
              prompt,
              src: result.src,
              summary: `Changed the text in ${result.file}`,
              ...(route ? { route } : {}),
            },
            queuedAt,
            wroteAt,
          );
          step = session.cur;
        } catch {
          /* the file is changed; it just isn't a step */
        }
      } else if (snap) {
        st.lastEdit = await recordEdit(snap).catch(() => undefined);
      }
      return sendJson(res, 200, {
        ok: true,
        file: result.file,
        src: result.src,
        files: [result.file],
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }

  return function handle(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): boolean {
    if (path === "/api/text") {
      if (req.method !== "GET") {
        res.writeHead(405, {
          allow: "GET",
          "content-type": "application/json",
        });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      const src = q.get("src") ?? "";
      if (!src) {
        sendJson(res, 400, { error: "src is required" });
        return true;
      }
      const shown = q.get("text");
      const started = performance.now();
      const timed = () =>
        res.setHeader(
          "server-timing",
          textServerTiming(performance.now() - started, takeLoopMax()),
        );
      inspectText(
        opts.root,
        src,
        q.get("usage") || undefined,
        shown === null ? undefined : shown,
      ).then(
        (info) => (timed(), sendJson(res, 200, info)),
        (e: unknown) => (
          timed(),
          sendJson(res, 500, { error: (e as Error).message })
        ),
      );
      return true;
    }
    if (path === "/api/text-edit") {
      if (req.method !== "POST") {
        res.writeHead(405, {
          allow: "POST",
          "content-type": "application/json",
        });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleTextEdit(req, res).catch((e: unknown) => {
        if (!res.headersSent)
          sendJson(
            res,
            ...failure(e, {
              ok: false,
              error: (e as Error).message,
              reason: "text-edit-failed",
            }),
          );
      });
      return true;
    }
    return false;
  };
}
