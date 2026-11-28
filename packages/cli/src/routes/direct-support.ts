import { detectTailwind, directWriteSupport } from "@inspa/core";
import { guardEditRoutes } from "../source-rev.js";
import { isRead, query, reply, type Route, type RouteFactory } from "./types.js";

/**
 * `GET /api/direct-support?src=` (#1493): whether Inspa can write a change to that element
 * itself (direct write, #1373) or only the agent can, asked before the designer types.
 * `{ direct: true, via }`, `{ direct: false, via, reason, why }` (the refusal the direct edit
 * would give, with its sentence) or `{ direct: null, via }` when the element can't be read.
 * `via` is `tailwind` in a Tailwind project, else `css-rule`: the same choice the write makes.
 *
 * `src` is a client's location like any other (#1751): the route runs in an edit-request context
 * (`guardEditRoutes`), so it may come with its selection token (`file:line:col#<rev>.<mark>`), a
 * plugin-free session refuses it without one, and a token from another text of the file is
 * refused: `409 { reason: "stale-source", why }`, as `GET /api/text` answers. That `no-token`
 * refusal is what tells the UI (`withSelection`) to send the selection's token on this path.
 */
export const createDirectSupportRoutes: RouteFactory = (ctx) => {
  const answer = guardEditRoutes([
    (req, res) => {
      const root = ctx.projectRoot;
      if (!root) return reply(res, { error: "no project root" }, 404);
      const src = query(req).get("src") ?? "";
      if (!src) return reply(res, { error: `"src" is required` }, 400);
      directWriteSupport(root, src, { tailwind: !!detectTailwind(root) }).then(
        (support) => reply(res, support),
        // A `StaleSourceError` from the resolver lands here too: the guard answers it 409 stale-source, whatever this says.
        (e: unknown) => reply(res, { error: (e as Error).message }, 400),
      );
      return true;
    },
  ]);
  const route: Route = (req, res, path) => path === "/api/direct-support" && isRead(req) && answer(req, res, path);
  return route;
};
