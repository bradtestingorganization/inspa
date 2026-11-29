import { readJsonBody } from "../http.js";
import { createPresenceRelay, type PresenceRelayDeps } from "../presence-relay.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/presence` (an event stream) and `POST /api/presence` (Ink v8, ui-revamp §12.14): who else is in this
 * project's editor, relayed from Inspa Cloud with this computer's sign-in (presence-relay.ts). The room's members are
 * also published on the event bus as `presence.*` (#12, presence-events.ts).
 */
export const createPresenceRoutes =
  (deps: PresenceRelayDeps = {}): RouteFactory =>
  (ctx) => {
    const relay = createPresenceRelay({
      ...(ctx.projectRoot ? { projectRoot: ctx.projectRoot } : {}),
      ...(ctx.events ? { events: ctx.events } : {}),
      ...deps,
    });
    return (req, res, path) => {
      if (path !== "/api/presence") return false;
      if (isRead(req)) {
        void relay.stream(req, res);
        return true;
      }
      if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
      void readJsonBody(req, { maxBytes: 20_000, empty: {} })
        .then((body) => relay.post(body))
        .then((r) => reply(res, r.body, r.status))
        .catch(() => reply(res, { error: "bad request" }, 400));
      return true;
    };
  };
