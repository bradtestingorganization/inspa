/**
 * Structural edits: `POST /api/insert`, `/api/move`, `/api/structure` and `/api/create-component`.
 *
 * Insert from the Library (#339), no agent:
 *
 *   POST /api/insert { target, where: "before" | "after" | "inside", component: { name, file }, props?, children? }
 *        →  { ok: true, file, src, files, diffs, jsx, imported, message, step }
 *
 * `target` is the element the designer dropped on (its call site when it is a component instance).
 * Writes `<Name …props>children</Name>` there with core's `insertJsxElement`, plus the component's
 * import when the file lacks it, as one `insert` session step (History, undo, handoff). `src` is
 * where the new element starts (its `data-inspa-usage` after hot reload). Refusals answer 422
 * `{ ok: false, reason, error }`: `list`, `inside` and `name-clash` are ones the agent can still do
 * (the UI then asks it), `void`, `not-found` and `invalid` aren't; busy is 409.
 *
 * Drag to reorder (#340), no agent:
 *
 *   POST /api/move { src, target, where: "before" | "after", route? }  →  { ok: true, file, src, from, files, diffs, message, step }
 *
 * `src` is the moved element's call site, `target` the sibling it now sits next to (both
 * `file:line:col`, same file). Core's `moveJsxElement` cuts and pastes exactly that JSX and it
 * is recorded as a `move` session step (History, undo, handoff); the answer's `src` is where the
 * element starts now. Refusals answer 422 `{ ok: false, reason, error }`: `list` (rendered by a
 * `.map`: reorder the data), `expression` / `scope` / `mixed` / `cross-file` (the UI hands those to
 * the agent), `nested`, `not-found`, `unchanged`, `invalid`; busy is 409.
 *
 * Duplicate and delete (#381), no agent:
 *
 *   POST /api/structure { op: "duplicate" | "delete", srcs: ["file:line:col", …], route? }
 *        →  { ok: true, op, files, srcs, diffs, message, step }
 *
 * `srcs` are the selected elements' call sites (a multi-selection is one request). Core's
 * `editJsxStructure` copies each element's JSX right after itself, or removes it, as one
 * `duplicate` / `delete` session step (History, undo, handoff) naming every element. For a
 * duplicate the answer's `srcs` are where the copies start. Refusals answer 422
 * `{ ok: false, reason, error }` and change no file: `root` (the element a component returns),
 * `list` (the item a `.map` returns), `expression`, `nested`, `not-found`, `empty`, `too-many`;
 * busy is 409.
 *
 * Create component from selection (#408), no agent:
 *
 *   POST /api/create-component { src, name, route? }  →  { ok: true, file, componentFile, name, src, from, props, files, diffs, message, step }
 *
 * Core's `extractComponent` moves the element at `src` into `<components folder>/<name>.tsx` and
 * puts `<Name … />` in its place, recorded as one `component` session step (History, undo).
 * Refusals answer 422 `{ ok: false, reason, error }`: `invalid-name`, `exists`, `unsafe`,
 * `not-found`, `invalid`; busy is 409.
 *
 * Split out of edit-api.ts (#957); registered in edit-routes.ts. Busy flag, undo point and
 * chain-editing history are shared with the other edit routes (see shared.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  checkpoint,
  handEditedFiles,
  moveJsxElement,
  MoveEditError,
  extractComponent,
  ExtractComponentError,
  editJsxStructure,
  StructureEditError,
  structureStepPrompt,
  STRUCTURE_OPS,
  type StructureOp,
  type MoveWhere,
  insertJsxElement,
  InsertEditError,
  INSERT_WHERE,
  parseInsertProps,
  type InsertWhere,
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

/** The step's line in History and the handoff: `Inserted <Button> after <PageHeader>`. */
export function insertStepPrompt(tag: string, where: InsertWhere, targetTag: string): string {
  return `Inserted <${tag}> ${where === "inside" ? "inside" : where} <${targetTag}>`;
}

/** The step's line in History and the handoff: `Move <Button> after <Button>`. */
export function moveStepPrompt(tag: string, where: MoveWhere, targetTag: string): string {
  return `Move <${tag}> ${where} <${targetTag}>`;
}

/** The request handler for structural edits: `POST /api/insert`, `/api/move`, `/api/structure` and `/api/create-component`; returns true when it handled the request. */
export function createInsertMoveApi(opts: EditApiOptions) {
  const st = editState(opts);
  const { history } = st;

  /** Insert from the Library (#339): a component's JSX (and its import) next to or inside an element, no agent. */
  async function handleInsert(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: Parameters<typeof insertJsxElement>[1];
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new BadRequest("target is required");
      if (!INSERT_WHERE.includes(raw.where as InsertWhere)) throw new BadRequest("where must be before, after or inside");
      const c = raw.component as Record<string, unknown> | null;
      if (!c || typeof c !== "object" || typeof c.name !== "string" || typeof c.file !== "string" || !c.name || !c.file) {
        throw new BadRequest("component must be { name, file }");
      }
      const props = parseInsertProps(raw.props);
      if (!props) throw new BadRequest("props must map names to strings, numbers or booleans");
      if (raw.children !== undefined && typeof raw.children !== "string") throw new BadRequest("children must be a string");
      route = parseRoute(raw.route);
      body = {
        target: raw.target,
        where: raw.where as InsertWhere,
        component: { name: c.name, file: c.file },
        props,
        ...(typeof raw.children === "string" ? { children: raw.children } : {}),
      };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { target, where, component: { name, file }, props?, children? }";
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
        result = await insertJsxElement(opts.root, body);
      } catch (e) {
        if (e instanceof InsertEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = insertStepPrompt(result.tag, result.where, result.targetTag);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "insert",
            prompt,
            src: result.src,
            component: result.tag,
            summary: `Inserted ${result.jsx}${result.imported ? " and its import" : ""} in ${result.file}`,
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
        files: [result.file],
        diffs,
        jsx: result.jsx,
        imported: result.imported,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  async function handleMove(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: { src: string; target: string; where: MoveWhere };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src is required");
      if (typeof raw.target !== "string" || !raw.target.trim()) throw new BadRequest("target is required");
      if (raw.where !== "before" && raw.where !== "after") throw new BadRequest('where must be "before" or "after"');
      route = parseRoute(raw.route);
      body = { src: raw.src.trim(), target: raw.target.trim(), where: raw.where };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src, target, where }";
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
        result = await moveJsxElement(opts.root, body);
      } catch (e) {
        if (e instanceof MoveEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = moveStepPrompt(result.tag, result.where, result.targetTag);
      const diffs = [result.diff];
      history.add(historyStep({ prompt, src: result.src, component: result.tag, files: [result.file], diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: "move",
            prompt,
            src: result.src,
            component: result.tag,
            summary: `Moved <${result.tag}> ${result.where} <${result.targetTag}> in ${result.file}`,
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
        from: result.from,
        files: [result.file],
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  async function handleStructure(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: { op: StructureOp; srcs: string[] };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (!STRUCTURE_OPS.includes(raw.op as StructureOp)) throw new BadRequest('op must be "duplicate" or "delete"');
      if (!Array.isArray(raw.srcs) || !raw.srcs.length || !raw.srcs.every((s) => typeof s === "string" && s.trim())) {
        throw new BadRequest("srcs must be a non-empty array of source locations");
      }
      if (raw.srcs.length > MAX_SELECTED) throw new BadRequest(`At most ${MAX_SELECTED} elements at a time`);
      route = parseRoute(raw.route);
      body = { op: raw.op as StructureOp, srcs: [...new Set((raw.srcs as string[]).map((s) => s.trim()))] };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { op, srcs }";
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
        result = await editJsxStructure(opts.root, body);
      } catch (e) {
        if (e instanceof StructureEditError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = structureStepPrompt(result.op, result.elements);
      const first = result.elements[0]!;
      const src = result.srcs[0] ?? first.src;
      const diffs = result.diffs;
      history.add(historyStep({ prompt, src, component: first.tag, files: result.files, diffs }));
      let step: number | undefined;
      if (session) {
        try {
          await checkpoint(session, {
            kind: result.op,
            prompt,
            src,
            component: first.tag,
            summary: `${prompt} in ${result.files.join(", ")}`,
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
        op: result.op,
        file: result.files[0],
        src,
        srcs: result.srcs,
        files: result.files,
        diffs,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  /** Create component from selection (#408): extract the element at `src` into a new file, one `component` step. */
  async function handleCreateComponent(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: { src: string; name: string };
    let route: string | undefined;
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!raw || typeof raw !== "object") throw new BadRequest("Body must be a JSON object");
      if (typeof raw.src !== "string" || !raw.src.trim()) throw new BadRequest("src is required");
      if (typeof raw.name !== "string" || !raw.name.trim()) throw new BadRequest("name is required");
      route = parseRoute(raw.route);
      body = { src: raw.src.trim(), name: raw.name.trim() };
    } catch (e) {
      const error = e instanceof BadRequest ? e.message : "Body must be JSON: { src, name }";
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
        result = await extractComponent(opts.root, body);
      } catch (e) {
        if (e instanceof ExtractComponentError) return sendJson(res, 422, { ok: false, error: e.message, reason: e.reason });
        throw e;
      }
      const prompt = `Create component <${result.name}> from <${result.tag}>`;
      const files = [result.file, result.componentFile];
      history.add(historyStep({ prompt, src: result.src, component: result.name, files, diffs: result.diffs }));
      let step: number | undefined;
      if (session) {
        try {
          const summary = `Moved <${result.tag}> from ${result.file} into ${result.componentFile}`;
          await checkpoint(session, { kind: "component", prompt, src: result.src, component: result.name, summary, ...(route ? { route } : {}) });
          step = session.cur;
        } catch {
          /* the files are changed; it just isn't a step */
        }
      } else if (snap) {
        st.lastEdit = await recordEdit(snap).catch(() => undefined);
      }
      return sendJson(res, 200, {
        ok: true,
        ...result,
        files,
        message: prompt,
        ...(step !== undefined ? { step } : {}),
      });
    } finally {
      st.busy = false;
    }
  }


  return function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path === "/api/insert") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleInsert(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "insert-failed" }));
      });
      return true;
    }
    if (path === "/api/structure") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleStructure(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "structure-failed" }));
      });
      return true;
    }
    if (path === "/api/move") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleMove(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "move-failed" }));
      });
      return true;
    }
    if (path === "/api/create-component") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Use POST" }));
        return true;
      }
      handleCreateComponent(req, res).catch((e: unknown) => {
        if (!res.headersSent) sendJson(res, ...failure(e, { ok: false, error: (e as Error).message, reason: "create-component-failed" }));
      });
      return true;
    }
    return false;
  };
}
