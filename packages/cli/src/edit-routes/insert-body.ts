/**
 * Insert from the Library's body rules (`POST /api/insert`, `edit.insert`), shared by the route (insert-move.ts
 * `handleInsert`) and the router's command check (command-check.ts, through {@link INSERT_REFUSALS}) so the two can't
 * drift apart (#12). No imports from the daemon's routes, so the check can load it without edit-api.ts (which imports
 * the check).
 *
 * Every refusal is one of the route's fixed sentences, so none quotes a sent key or value back (#1572): `props` is a
 * record keyed by the prop names sent, and a bad one is "props must map names to strings, numbers or booleans".
 */
import { INSERT_WHERE, parseInsertProps, type insertJsxElement, type InsertWhere } from "@inspa/core";
import { insertElementCommand } from "@inspa/protocol";
import { parseRoute } from "./request.js";
import { BadRequest } from "./shared.js";

/** The route's refusal of a body that is not a JSON object (a JSON `null`, number or string). */
export const INSERT_BODY_NOT_OBJECT = "Body must be a JSON object";
export const INSERT_TARGET_REQUIRED = "target is required";
export const INSERT_BAD_WHERE = "where must be before, after or inside";
export const INSERT_BAD_COMPONENT = "component must be { name, file }";
export const INSERT_BAD_PROPS = "props must map names to strings, numbers or booleans";
export const INSERT_BAD_CHILDREN = "children must be a string";
export const INSERT_BAD_PART = "part must be the id of a component";

/** An insert as the route runs it: core's request, and the page it was made on (a bad `route` is dropped). */
export type InsertBody = { body: Parameters<typeof insertJsxElement>[1]; route: string | undefined };

/**
 * Read an insert body the way the route does, in its order: the object, `target`, `where`, `component`, `props`,
 * `children`, then `route` (dropped when it is no same-origin path). Throws {@link BadRequest} with the route's
 * sentence.
 */
export function parseInsertBody(value: unknown): InsertBody {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") throw new BadRequest(INSERT_BODY_NOT_OBJECT);
  if (typeof raw.target !== "string" || !raw.target.trim()) throw new BadRequest(INSERT_TARGET_REQUIRED);
  if (!INSERT_WHERE.includes(raw.where as InsertWhere)) throw new BadRequest(INSERT_BAD_WHERE);
  const c = raw.component as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || typeof c.name !== "string" || typeof c.file !== "string" || !c.name || !c.file) {
    throw new BadRequest(INSERT_BAD_COMPONENT);
  }
  const props = parseInsertProps(raw.props);
  if (!props) throw new BadRequest(INSERT_BAD_PROPS);
  if (raw.children !== undefined && typeof raw.children !== "string") throw new BadRequest(INSERT_BAD_CHILDREN);
  if (raw.part !== undefined && typeof raw.part !== "string") throw new BadRequest(INSERT_BAD_PART);
  return {
    body: {
      target: raw.target,
      where: raw.where as InsertWhere,
      component: { name: c.name, file: c.file },
      props,
      ...(typeof raw.children === "string" ? { children: raw.children } : {}),
      ...(typeof raw.part === "string" ? { part: raw.part } : {}),
    },
    route: parseRoute(raw.route),
  };
}

/**
 * The router's command check refuses an insert body in the route's words (#12): a body {@link parseInsertBody}
 * refuses gets the route's 400 `{ ok: false, error: <its sentence>, reason: "invalid-request" }`. A body the schema
 * refuses but the route takes (a `route` that is no same-origin path, which the route drops) is handed on, so the
 * route answers it as it always has.
 */
export const INSERT_REFUSALS: ReadonlyMap<
  string,
  (body: unknown) => { status: 400; body: { ok: false; error: string; reason: "invalid-request" } } | undefined
> = new Map([
  [
    insertElementCommand.name,
    (body: unknown) => {
      try {
        parseInsertBody(body);
        return undefined;
      } catch (e) {
        if (!(e instanceof BadRequest)) throw e;
        return { status: 400 as const, body: { ok: false as const, error: e.message, reason: "invalid-request" as const } };
      }
    },
  ],
]);
