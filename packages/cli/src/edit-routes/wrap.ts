/**
 * Wrap in stack and unwrap: `POST /api/wrap` and `POST /api/unwrap`.
 *
 * Wrap in stack (#367), no agent:
 *
 *   POST /api/wrap { items: [{ src, rect? }], route? }  →  { ok: true, file, src, tag, count, direction, gap?, files, diffs, message, step }
 *
 * `items` are 2+ sibling elements (each its call site, `file:line:col`) with their current rects
 * (`{ x, y, width, height }`), which pick row vs column and the gap. Core's `wrapElements` wraps
 * them in the repo's layout primitive (`Stack`, `Flex`, …, from the component catalog) or a flex
 * `<div>`, with the nearest spacing token as the gap, and the edit is recorded as one `inspector`
 * session step "Wrap N elements in <Stack>". `src` in the answer is the new container, to select.
 * Refusals answer 422 `{ ok: false, reason, error }` (`too-few`, `different-files`, `not-siblings`,
 * `not-adjacent`, `not-found`, `invalid`); busy is 409.
 *
 * Unwrap (#491), no agent, the inverse of wrap:
 *
 *   POST /api/unwrap { src, route? }  →  { ok: true, file, src, tag, count, fragment, importRemoved?, files, diffs, message, step }
 *
 * `src` is the wrapper's call site (`file:line:col`). Core's `unwrapElement` replaces it with its
 * children, one indent level out, and drops the primitive's import when nothing else uses it.
 * Plain elements and the repo's layout primitive (from the component catalog) can be unwrapped.
 * Where it must stay one element (a component's root) and has several children it becomes a
 * `<>` fragment, and the step says so. One `inspector` session step "Unwrap <Stack>"; `src` in the
 * answer is where the kept content starts, to select. Refusals answer 422 `{ ok: false, reason,
 * error }` (`component`, `empty`, `list`, `not-found`, `invalid`); busy is 409.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  componentCatalog,
  discoverTokens,
  loadConfig,
  wrapElements,
  WrapError,
  wrapStepPrompt,
  unwrapElement,
  UnwrapError,
  unwrapStepPrompt,
  historyStep,
  isEditRunning,
  recordEdit,
  snapshot,
  MAX_SELECTED,
} from "@inspa/core";
import type { EditApiOptions } from "../edit-api.js";
import { parseRoute } from "./request.js";
import { sendJson, readBody, BadRequest, editState } from "./shared.js";
import { failure } from "../scope-refusal.js";

/** The request handler for wrap in stack and unwrap: `POST /api/wrap` and `POST /api/unwrap`; returns true when it handled the request. */
export function createWrapApi(opts: EditApiOptions) {
  const st = editState(opts);
  const { history } = st;

  async function handleWrap(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let srcs: string[];
    let rects: Array<{ x: number; y: number; width: number; height: number }> | undefined;
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (!Array.isArray(raw.items) || raw.items.length > MAX_SELECTED) throw new BadRequest(`items must be an array of at most ${MAX_SELECTED} { src, rect? }`);
      srcs = [];
      const rs: Array<{ x: number; y: number; width: number; height: number }> = [];
      for (const it of raw.items as unknown[]) {
        const o = it as Record<string, unknown> | null;
        if (!o || typeof o.src !== "string" || !o.src.trim()) throw new BadRequest("each item needs a src");
        srcs.push(o.src.trim());
        const r = o.rect as Record<string, unknown> | undefined;
        if (r && ["x", "y", "width", "height"].every((k) => typeof r[k] === "number" && Number.isFinite(r[k]))) {
          rs.push({ x: r.x as number, y: r.y as number, width: r.width as number, height: r.height as number });
        }
      }
      rects = rs.length === srcs.length ? rs : undefined;
      route = parseRoute(raw.route);
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { items: [{ src, rect? }] }";
      return sendJson(res, 400, { ok: false, error, reason: "invalid-request" });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) {
            await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
          }
        } catch {
          /* best effort */
        }
      }
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      // The repo's own layout primitive and spacing tokens; best effort (a plain flex div without them).
      let catalog: ReturnType<typeof componentCatalog> | undefined;
      let tokens: Array<{ name: string; value: string }> | undefined;
      try {
        const config = loadConfig(opts.root);
        catalog = componentCatalog(opts.root, config);
        tokens = discoverTokens(opts.root, config).tokens;
      } catch {
        /* none */
      }
      let result;
      try {
        result = await wrapElements(opts.root, { srcs, ...(rects ? { rects } : {}), ...(catalog ? { catalog } : {}), ...(tokens ? { tokens } : {}) });
      } catch (e) {
        if (e instanceof WrapError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = wrapStepPrompt(result.count, result.tag);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: result.src,
            component: result.tag,
            summary: `${prompt} in ${result.file}`,
            ...(route ? { route } : {}),
          });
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
        tag: result.tag,
        count: result.count,
        direction: result.direction,
        ...(result.gap ? { gap: result.gap } : {}),
        files: [result.file],
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  async function handleUnwrap(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let src: string;
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src must be the element's file:line:col");
      src = raw.src.trim();
      route = parseRoute(raw.route);
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src }";
      return sendJson(res, 400, { ok: false, error, reason: "invalid-request" });
    }
    if (st.busy || isEditRunning(opts.root) || opts.session?.isBusy()) {
      return sendJson(res, 409, { ok: false, error: "Another edit is still running. Wait for it to finish.", reason: "busy" });
    }
    st.busy = true;
    try {
      const session = await opts.session?.ensure().catch(() => undefined);
      if (session) {
        try {
          if ((await handEditedFiles(session)).length) {
            await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
          }
        } catch {
          /* best effort */
        }
      }
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      // The repo's layout primitive may be unwrapped like a <div>; best effort (plain elements only without it).
      let catalog: ReturnType<typeof componentCatalog> | undefined;
      try {
        catalog = componentCatalog(opts.root, loadConfig(opts.root));
      } catch {
        /* none */
      }
      let result;
      try {
        result = await unwrapElement(opts.root, { src, ...(catalog ? { catalog } : {}) });
      } catch (e) {
        if (e instanceof UnwrapError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = unwrapStepPrompt(result.tag, result.fragment);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "inspector",
            prompt,
            src: result.src,
            component: result.tag,
            summary: `${prompt} in ${result.file}`,
            ...(route ? { route } : {}),
          });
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
        tag: result.tag,
        count: result.count,
        fragment: result.fragment,
        ...(result.importRemoved ? { importRemoved: result.importRemoved } : {}),
        files: [result.file],
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === "/api/wrap") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleWrap(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "wrap-failed" }));
      });
      return true;
    }
    if (path === "/api/unwrap") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleUnwrap(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "unwrap-failed" }));
      });
      return true;
    }
    return false;
  };
}
