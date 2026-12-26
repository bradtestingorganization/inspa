/**
 * Instance props and links: `GET /api/props`, `POST /api/prop-edit` and `POST /api/link` (#437).
 *
 * Instance props (#212), no agent:
 *
 *   GET  /api/props?src=<call site>                         →  { tag, props: [{ name, kind, value, line }], spreads, src }
 *   GET  /api/instance-variants?src=<any element>           →  { src, groups: [{ component, src, spreads, props }] }
 *   POST /api/prop-edit { src, name, value, expect? }       →  { ok: true, file, src, files, diffs, message, step }
 *
 * `src` is the call site (the selection's `usage`, e.g. `<Button variant="primary">`). `value` is
 * `{ kind: "string" | "boolean" | "number", value }`, `{ kind: "expression", code }` or
 * `{ kind: "remove" }`. The edit rewrites exactly that JSX attribute with core's `editJsxProp`
 * and records it as an `inspector` session step (History, undo, handoff). `expect` is the value
 * the designer saw (null = not set); a mismatch refuses with `stale`. Refusals answer 422
 * `{ ok: false, reason, error }` (`not-found`, `invalid`, `unchanged`, `stale`); busy is 409.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  editJsxProp,
  linkElement,
  validLinkHref,
  inspectProps,
  inspectVariants,
  parsePropValue,
  PropEditError,
  propValueLabel,
  type PropValue,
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

/** The step's line in History and the handoff: `<Button> variant: "primary" → "secondary"`. */
export function propStepPrompt(tag: string, name: string, old: Parameters<typeof propValueLabel>[0], value: PropValue): string {
  return `<${tag}> ${name}: ${propValueLabel(old)} → ${propValueLabel(value)}`;
}

/** The request handler for instance props and links: `GET /api/props`, `POST /api/prop-edit` and `POST /api/link` (#437); returns true when it handled the request. */
export function createPropEditApi(opts: EditApiOptions) {
  const st = editState(opts);
  const { history } = st;

  async function handlePropEdit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const queuedAt = Date.now();
    let body: { src: string; name: string; value: PropValue; expect?: string | null };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src is required");
      if (typeof raw.name !== "string" || !raw.name.trim()) throw new BadRequest("name is required");
      const value = parsePropValue(raw.value);
      if (!value) throw new BadRequest("value must be { kind: string|boolean|number, value } | { kind: expression, code } | { kind: remove }");
      route = parseRoute(raw.route);
      body = {
        src: raw.src,
        name: raw.name.trim(),
        value,
        ...(typeof raw.expect === "string" || raw.expect === null ? { expect: raw.expect } : {}),
      };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src, name, value }";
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
      let result;
      try {
        result = await editJsxProp(opts.root, body);
      } catch (e) {
        if (e instanceof PropEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const wroteAt = Date.now();
      const prompt = propStepPrompt(result.tag, result.name, result.old, result.value);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          // #1372: a direct edit is timed too (queued, written, recorded, hot reload).
          await checkpointDirect(
            st.timings,
            session,
            {
              kind: "inspector",
              prompt,
              src: result.src,
              component: result.tag,
              summary: `Set ${result.name} on <${result.tag}> in ${result.file}`,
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

  /** Link to screen (#437): `POST /api/link { src, href, route? }`, see core's edit/link.ts. */
  async function handleLinkEdit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: { src: string; href: string };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src is required");
      if (!validLinkHref(raw.href)) throw new BadRequest("href must be a page path like /billing or /__inspa/proto/<screen>");
      route = parseRoute(raw.route);
      body = { src: raw.src.trim(), href: raw.href };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src, href }";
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
          if ((await handEditedFiles(session)).length) await checkpoint(session, { kind: "manual", summary: "Edits made outside Inspa" });
        } catch {
          /* best effort */
        }
      }
      const snap = session ? undefined : await snapshot(opts.root).catch(() => undefined);
      let result;
      try {
        result = await linkElement(opts.root, body);
      } catch (e) {
        if (e instanceof PropEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = `Link <${result.tag}> to ${result.href}`;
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
        href: result.href,
        how: result.how,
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
    if (path === "/api/props" || path === "/api/instance-variants") {
      if (req.method !== "GET") {
        res.writeHead(405, { allow: "GET", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use GET" }));
        return true;
      }
      const src = new URL(req.url ?? "/", "http://x").searchParams.get("src") ?? "";
      if (!src) {
        sendJson(res, 400, { error: "src is required" });
        return true;
      }
      const read: Promise<unknown> = path === "/api/props" ? inspectProps(opts.root, src) : inspectVariants(opts.root, src);
      read.then(
        (info) => sendJson(res, 200, info),
        (e: unknown) =>
          e instanceof PropEditError ? sendJson(res, 422, { error: e.message, reason: e.reason }) : sendJson(res, 400, { error: (e as Error).message }),
      );
      return true;
    }
    if (path === "/api/link") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleLinkEdit(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "link-failed" }));
      });
      return true;
    }
    if (path === "/api/prop-edit") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handlePropEdit(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "prop-edit-failed" }));
      });
      return true;
    }
    return false;
  };
}
