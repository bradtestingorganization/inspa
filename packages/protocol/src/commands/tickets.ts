/**
 * Commands: tickets (cli `routes/tickets.ts` over core `tickets.ts` and `tickets-store.ts`). A designer files an issue
 * from any selection through the `gh` connection the handoff uses; Inspa keeps only each issue's number, title and
 * URL with the page and session it belongs to (`.inspa/tickets.json`). The issue itself is the record.
 *
 * Every route answers 404 with no project root. Refusals are {@link ErrorReplySchema} with `ok: false` and a `reason`:
 * 400 `invalid-request` (a malformed draft or body, 413 when too large), 503 `no-gh` (gh missing or signed out;
 * nothing was created), 502 `gh-failed` (gh refused; its message is in `error`).
 *
 * Stricter than the routes on purpose: core cuts a long element, screen or finding field to its limit, drops a blank
 * one and keeps only the first 30 findings; here each is described within its limit. A ticket's title is described
 * already on one line.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** Core `MAX_TICKET_TITLE`, `MAX_TICKET_NOTE`, `MAX_TICKET_FINDINGS`. */
const MAX_TITLE = 200;
const MAX_NOTE = 4_000;
const MAX_FINDINGS = 30;

/** A one-line text field of a draft, at most `max` characters. */
const field = (max = 300) => z.string().trim().min(1).max(max).regex(/^[^\n\r]*$/);

/** A session id as Inspa makes them (`s-abc123`). */
const SessionIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** The page a ticket was filed from: an app path (`/invoices`); the query is dropped when it is kept. */
const TicketRouteSchema = z.string().max(500).startsWith("/");

/** One design check finding on a ticket (core `TicketFinding`). */
export const TicketFindingSchema = z.object({
  /** `color`, `spacing`, `font-size`, `radius`… */
  kind: field(40),
  /** As on the page: `13px`, `#123456`. */
  value: field(120),
  prop: field(60).optional(),
  /** The token to use instead (`space-3`). */
  suggestion: field(120).optional(),
  /** `src/billing/InvoiceTable.tsx:42` of the element it is on. */
  where: field().optional(),
});

/** What a ticket says (core `TicketDraft`). Only `title` is typed by the designer; the rest is filled in. */
export const TicketDraftSchema = z.object({
  title: field(MAX_TITLE),
  note: z.string().max(MAX_NOTE).nullable().optional(),
  /** The selected element. Absent for a screen or session ticket. */
  element: z
    .object({
      component: field().optional(),
      tag: field(40).optional(),
      /** `src/App.tsx:12` or `src/App.tsx:12:5`. */
      src: z.string().trim().max(300).regex(/^[^\s:][^\n]*:\d+(?::\d+)?$/),
    })
    .nullable()
    .optional(),
  /** The screen it is on, as the designer saw it. */
  screen: z
    .object({ route: TicketRouteSchema, viewport: field(80).optional(), theme: field(80).optional(), dataState: field(80).optional() })
    .nullable()
    .optional(),
  /** `[]`: checked and clean; absent: not checked. */
  findings: z.array(TicketFindingSchema).max(MAX_FINDINGS).nullable().optional(),
  /** The session's name. */
  session: z.string().max(200).nullable().optional(),
  /** A screenshot was taken for the draft (`gh issue create` cannot attach one). */
  screenshot: z.boolean().optional(),
});

/** An issue as Inspa remembers it (core `TicketRef`): enough to draw the chip (`#431 Rows too tall`) and open it. */
export const TicketRefSchema = z.object({
  number: z.number().int().positive(),
  /** Empty when the issue's title wasn't known (a session started from a bare number). */
  title: z.string().max(MAX_TITLE),
  /** The issue's address, or empty when it wasn't known. */
  url: z.union([z.literal(""), z.string().regex(/^https?:\/\//)]),
  /** The page it was filed from, no query. */
  route: z.string().startsWith("/").optional(),
  /** The session it was filed in, or the session started from it (`started`). */
  session: z.string().min(1).optional(),
  /** The session was started from this issue: its handoff PR says `Closes #n`. */
  started: z.literal(true).optional(),
});

/** An open issue of the repo (`gh issue list`), for `#` in the omnibar. */
const OpenIssueSchema = TicketRefSchema.pick({ number: true, title: true, url: true });

export const listTicketsCommand = defineCommand({
  name: "handoff.tickets",
  group: "handoff",
  method: "GET",
  path: "/api/tickets",
  summary:
    "The tickets filed from this project (local list; gh is not run). With `gh=1`, also `unavailable`: why issues can't be filed from here (no gh, signed out), or null.",
  request: z.object({ gh: z.literal("1").optional() }),
  response: z.object({ tickets: z.array(TicketRefSchema), unavailable: z.string().nullable().optional() }),
});

export const fileTicketCommand = defineCommand({
  name: "handoff.fileTicket",
  group: "handoff",
  method: "POST",
  path: "/api/tickets",
  summary:
    "File a ticket as a GitHub issue through gh and remember it with its page and session. 503 `no-gh` when gh is missing or signed out (nothing is created), 502 `gh-failed` when gh refuses.",
  request: z.object({
    draft: TicketDraftSchema,
    /** The session it is filed in. */
    session: SessionIdSchema.nullable().optional(),
    /** The page it is filed from (default: the draft's screen); the query is dropped. */
    route: TicketRouteSchema.nullable().optional(),
  }),
  response: z.object({ ok: z.literal(true), ticket: TicketRefSchema, tickets: z.array(TicketRefSchema) }),
});

export const openIssuesCommand = defineCommand({
  name: "handoff.openIssues",
  group: "handoff",
  method: "GET",
  path: "/api/tickets/open",
  summary: "The repo's open issues through gh (newest first), for `#` in the omnibar. 503 `no-gh`, 502 `gh-failed`.",
  request: NoRequestSchema,
  response: z.object({ issues: z.array(OpenIssueSchema) }),
});

export const startFromTicketCommand = defineCommand({
  name: "handoff.startFromTicket",
  group: "handoff",
  method: "POST",
  path: "/api/tickets/start",
  summary: "Record that a session was started from an issue, so its handoff PR says `Closes #n`.",
  request: z.object({
    number: z.number().int().positive(),
    title: z.string().optional(),
    url: z.string().optional(),
    session: SessionIdSchema,
  }),
  response: z.object({ ok: z.literal(true), tickets: z.array(TicketRefSchema) }),
});

/** The ticket commands, for `COMMANDS`. */
export const ticketsCommands = [listTicketsCommand, fileTicketCommand, openIssuesCommand, startFromTicketCommand];
