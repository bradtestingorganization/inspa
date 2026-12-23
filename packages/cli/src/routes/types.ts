import type { IncomingMessage, ServerResponse } from "node:http";
import type { EditRoute } from "../edit-routes.js";
import type { EventBus } from "../event-bus.js";
import type { FrameUpdates } from "../attach/frame-updates.js";
import { sendJson } from "../http.js";
import type { AgentAccounts } from "../agent-sign-in.js";

/** A route handler, same shape as `EditRoute`: returns true when it handled (answered) the request. */
export type Route = EditRoute;

/** What the server hands every read-only route group when it starts (#962). */
export interface RouteContext {
  appUrl: string;
  /** Project root for project-reading endpoints; undefined when the server has none. */
  projectRoot?: string;
  /** Whether the app is opened through the local proxy (#1424), which answers every `/__inspa/` URL itself (#1887). */
  appProxied?: boolean;
  /** Whether the edit API (`/api/edit`, …) is enabled. */
  editEnabled: boolean;
  /** First-run setup status for `GET /api/setup` (#184). */
  setup?: () => unknown;
  /** Runs the agent's own login for `POST /api/agents/:agent/sign-in` (#1442). */
  accounts?: AgentAccounts;
  /** The daemon's event bus (#12), for routes that publish on the event socket (presence.*). */
  events?: EventBus;
  /** After an edit, how the frame comes to show it when the app is a deployed preview (#851, ../attach/frame-updates.ts). */
  frameUpdates?: () => FrameUpdates | undefined;
}

/** Builds one group of routes from the server's context. */
export type RouteFactory = (ctx: RouteContext) => Route;

export type { IncomingMessage, ServerResponse };

/** True for GET and HEAD, the methods every read-only route answers. */
export function isRead(req: IncomingMessage): boolean {
  return req.method === "GET" || req.method === "HEAD";
}

/** The request's query string parameters. */
export function query(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? "/", "http://x").searchParams;
}

/** Send a JSON reply and return true, so a route can `return reply(res, body)`. */
export function reply(res: ServerResponse, body: unknown, status = 200): true {
  sendJson(res, status, body);
  return true;
}

/** Run a read against the project and reply with its result, or 500 with the error message. */
export function replyWith(res: ServerResponse, read: () => unknown): true {
  let body: unknown;
  try {
    body = read();
  } catch (e) {
    return reply(res, { error: (e as Error).message }, 500);
  }
  return reply(res, body);
}
