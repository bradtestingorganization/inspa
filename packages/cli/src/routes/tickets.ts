import type { IncomingMessage } from "node:http";
import { ghIssues, parseTicketDraft, readTickets, recordTicket, ticketBody, TicketError, type IssueTracker, type TicketRef } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, query, reply, type RouteFactory } from "./types.js";

/**
 * Tickets (#1359, ui-revamp §11.5): an issue from any selection, through the `gh` connection the
 * handoff uses. Inspa keeps only each issue's number, title and URL with the page and session
 * it belongs to (`.inspa/tickets.json`); the issue itself is the record.
 *
 *   GET  /api/tickets         → { tickets: TicketRef[] }   the local list; `gh` is not run
 *   GET  /api/tickets?gh=1    → { tickets, unavailable: string | null }
 *        `unavailable` says why issues can't be filed from here (no gh, not signed in); the UI
 *        then offers Copy as Markdown only. Asked when a draft opens, not on every page load.
 *   POST /api/tickets { draft, session?, route? }
 *        → { ticket, tickets }   the issue was created and remembered
 *        400 { reason: "invalid-request" }  malformed draft (no title, a field of the wrong type)
 *        503 { reason: "no-gh" }             gh is missing or signed out; nothing was created
 *        502 { reason: "gh-failed" }         gh refused (its message is in `error`)
 *   GET  /api/tickets/open    → { issues: [{ number, title, url }] }   the repo's open issues (`#` in the omnibar)
 *        503 { reason: "no-gh" } / 502 { reason: "gh-failed" }
 *   POST /api/tickets/start { number, title?, url?, session }
 *        → { tickets }   the session was started from that issue: its handoff PR says `Closes #n`
 *        400 { reason: "invalid-request" }
 *
 * `tracker` is injectable so tests use a mocked `gh`; nothing here ever runs the real one in a test.
 */
type Answer = [status: number, body: unknown];

const bad = (error: string): Answer => [400, { ok: false, reason: "invalid-request", error }];

async function body(req: IncomingMessage): Promise<Record<string, unknown> | Answer> {
  try {
    const v = await readJsonBody(req, { maxBytes: 200_000, empty: {} });
    if (!v || typeof v !== "object" || Array.isArray(v)) return bad("Body must be a JSON object");
    return v as Record<string, unknown>;
  } catch (e) {
    return [bodyErrorStatus(e), { ok: false, reason: "invalid-request", error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
}

/** A session id as Inspa makes them, or undefined; anything else is the caller's mistake. */
function sessionId(v: unknown): string | undefined | Answer {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(v)) return bad(`"session" must be a session id.`);
  return v;
}

function routeOf(v: unknown): string | undefined | Answer {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.startsWith("/") || v.length > 500) return bad(`"route" must be an app path like /invoices.`);
  try {
    return new URL(v, "http://x").pathname;
  } catch {
    return bad(`"route" must be an app path like /invoices.`);
  }
}

function ghFailure(e: unknown, unavailable: string | null): Answer {
  if (unavailable) return [503, { ok: false, reason: "no-gh", error: unavailable }];
  return [e instanceof TicketError ? 502 : 500, { ok: false, reason: "gh-failed", error: e instanceof Error ? e.message : String(e) }];
}

async function create(req: IncomingMessage, root: string, tracker: IssueTracker): Promise<Answer> {
  const b = await body(req);
  if (Array.isArray(b)) return b;
  const draft = parseTicketDraft(b.draft);
  if ("error" in draft) return bad(draft.error);
  const session = sessionId(b.session);
  if (Array.isArray(session)) return session;
  const route = routeOf(b.route ?? draft.screen?.route);
  if (Array.isArray(route)) return route;
  const unavailable = await tracker.unavailable(root);
  if (unavailable) return ghFailure(null, unavailable);
  let issue: { number: number; url: string };
  try {
    issue = await tracker.create(root, { title: draft.title, body: ticketBody(draft) });
  } catch (e) {
    return ghFailure(e, null);
  }
  const ticket: TicketRef = { ...issue, title: draft.title, ...(route ? { route } : {}), ...(session ? { session } : {}) };
  // The issue exists whatever happens to the local list: a failed write only costs the chip.
  const tickets = await recordTicket(root, ticket).catch(() => readTickets(root));
  return [200, { ok: true, ticket, tickets }];
}

async function start(req: IncomingMessage, root: string): Promise<Answer> {
  const b = await body(req);
  if (Array.isArray(b)) return b;
  if (typeof b.number !== "number" || !Number.isInteger(b.number) || b.number < 1) return bad(`"number" must be the issue's number.`);
  const session = sessionId(b.session);
  if (Array.isArray(session)) return session;
  if (!session) return bad(`"session" is required: the id of the session started from the issue.`);
  if (b.title !== undefined && typeof b.title !== "string") return bad(`"title" must be text.`);
  if (b.url !== undefined && typeof b.url !== "string") return bad(`"url" must be the issue's address.`);
  const tickets = await recordTicket(root, { number: b.number, title: b.title ?? "", url: b.url ?? "", session, started: true });
  return [200, { ok: true, tickets }];
}

/** The ticket routes on a given tracker (default: GitHub through `gh`). */
export function ticketsRoutes(tracker: IssueTracker = ghIssues()): RouteFactory {
  return (ctx) => (req, res, path) => {
    if (path !== "/api/tickets" && path !== "/api/tickets/open" && path !== "/api/tickets/start") return false;
    const root = ctx.projectRoot;
    if (!root) return reply(res, { ok: false, error: "no project root" }, 404);
    const answer = (work: Promise<Answer>) => {
      void work.then(
        ([status, out]) => reply(res, out, status),
        (e: unknown) => reply(res, { ok: false, error: e instanceof Error ? e.message : String(e) }, 500),
      );
      return true as const;
    };
    if (path === "/api/tickets/open") {
      if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
      return answer(
        tracker.open(root).then(
          (issues): Answer => [200, { issues }],
          async (e: unknown) => ghFailure(e, await tracker.unavailable(root)),
        ),
      );
    }
    if (path === "/api/tickets/start") {
      if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
      return answer(start(req, root));
    }
    if (isRead(req)) {
      const probe = query(req).get("gh") === "1";
      return answer(Promise.all([readTickets(root), probe ? tracker.unavailable(root) : undefined]).then(([tickets, unavailable]): Answer => [200, { tickets, ...(probe ? { unavailable } : {}) }]));
    }
    if (req.method === "POST") return answer(create(req, root, tracker));
    return reply(res, { error: "method not allowed" }, 405);
  };
}

export const createTicketsRoutes: RouteFactory = ticketsRoutes();
