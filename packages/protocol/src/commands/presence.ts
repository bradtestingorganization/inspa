/**
 * Commands: who else is here and what is selected (cli `routes/presence.ts` over `presence-relay.ts`,
 * `selection-api.ts`, `routes/cloud.ts` over `cloud-auth.ts` `cloudStatus`).
 *
 * - `GET /api/presence` is a `text/event-stream`, not one JSON answer: the CLI relays Inspa Cloud's editor-presence
 *   room for this project with the computer's sign-in, and keeps Cloud's member token to itself. Its `response` here is
 *   one event of that stream ({@link PresenceStreamEventSchema}: `{ event, data }`, `data` being the JSON on the
 *   `data:` line). `off` is the last event; the stream then ends and the UI tries again later.
 * - `POST /api/presence` says where you are in the room (`relay` from `hello`). 410 when the relay is gone (reconnect),
 *   502 when Cloud can't be reached, Cloud's own status otherwise, each as {@link ErrorReplySchema}.
 * - `/api/selection` is the element the designer selected, shared so a coding agent's MCP `get_selection` knows what
 *   "this" is. GET answers it only while each of its locations still names the element in its file; otherwise
 *   `selection: null` and why (`stale`). Bad bodies answer 400 `{ ok: false, error }`, too large 413.
 * - `GET /api/cloud` is the Inspa Cloud sign-in on this computer (`inspa login`), for Share and the "you" avatar, and
 *   whether the account is on a paid plan (`plan`, #1062). Never the token.
 * - `/api/cloud/bundle` (#1062; master doc › E15 SY-8 "UI surface" and "Cloud bundle"): the signed UI bundle Cloud
 *   serves a paid account, passed on unverified (the editor checks the signature against the key built into the app),
 *   and the last verified bundle cached on disk in the per-user config dir. Cloud unreachable: 502 within seconds.
 *
 * Deliberately stricter than the routes (as in `shapes.ts`): a presence update's `cursor`, `view` and `focus` are
 * described well-formed, where Cloud silently ignores a malformed one; only `PUT /api/selection` is described, though
 * the route takes `POST` as an alias (the UI sends PUT); `?fresh=1` is the only `fresh` value described, where the
 * route matches the text `fresh=1` anywhere in the query string.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { PointerCursorSchema } from "../overlay/presence.js";
import { defineCommand, NoRequestSchema } from "./command.js";

// ── presence ──

/** Where a member is: the screen's route on the frame (none on the canvas) and its scroll. */
const PresenceViewSchema = z.object({
  url: z
    .string()
    .max(2000)
    .regex(/^\/(?!\/)/),
  scrollX: z.number().min(0),
  scrollY: z.number().min(0),
});

/** The element a member has selected: its `data-inspa-src` and a short label (`<Card>`). */
const PresenceFocusSchema = z.object({ src: z.string().min(1).max(300), label: z.string().max(120) });

/** What everyone in the room sees of a member (Cloud `PresenceMember`). Never its token. */
export const PresenceMemberSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** A `#rrggbb` colour readable under white text. */
  color: z.string(),
  cursor: PointerCursorSchema.nullable(),
  view: PresenceViewSchema.nullable(),
  focus: PresenceFocusSchema.nullable().optional(),
});

/** Why the stream stopped: signed out of Cloud (or the sign-in expired), an account with no workspace, or anything else. */
const PresenceOffReasonSchema = z.enum(["signed-out", "no-workspace", "error"]);

/** One event of `GET /api/presence`: the SSE `event:` name, and its `data:` line parsed. */
export const PresenceStreamEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("hello"),
    data: z.object({
      /** What `POST /api/presence` names this connection by; dropped when the stream ends. */
      relay: z.string().min(1),
      you: PresenceMemberSchema,
      /** Everyone else already in the room, oldest first. */
      members: z.array(PresenceMemberSchema),
      /** Post at least this often to stay in the room. */
      heartbeatMs: z.number().int().positive(),
      /** A pointer still for this long is drawn as idle. */
      idleMs: z.number().int().positive(),
      /** The room: the Cloud workspace's slug (`INSPA_CLOUD_WORKSPACE`, else the account's first) and the project key. */
      workspace: z.string().min(1),
      /** The checkout's `origin` as `owner/repo` (lower case), else the folder's name. */
      project: z.string().min(1),
    }),
  }),
  z.object({ event: z.literal("join"), data: z.object({ member: PresenceMemberSchema }) }),
  z.object({ event: z.literal("update"), data: z.object({ member: PresenceMemberSchema }) }),
  z.object({ event: z.literal("leave"), data: z.object({ id: z.string(), reason: z.enum(["closed", "timeout"]) }) }),
  z.object({ event: z.literal("off"), data: z.object({ reason: PresenceOffReasonSchema, message: z.string() }) }),
]);

export const presenceStreamCommand = defineCommand({
  name: "presence.stream",
  group: "presence",
  method: "GET",
  path: "/api/presence",
  summary:
    "Join this project's editor-presence room in Inspa Cloud as a `text/event-stream`: `hello` (you, the others, the relay id), then `join` / `update` / `leave`; `off` and the end of the stream when signed out, without a workspace, or Cloud is unreachable.",
  request: NoRequestSchema,
  response: PresenceStreamEventSchema,
});

export const presenceUpdateCommand = defineCommand({
  name: "presence.update",
  group: "presence",
  method: "POST",
  path: "/api/presence",
  summary:
    "Tell the room where you are: your pointer on the page, the screen you are on, the element you selected (each `null` clears it, a missing one is kept). Any post is a heartbeat. 410 when the relay is gone: reconnect.",
  request: z.object({
    relay: z.string().min(1),
    cursor: PointerCursorSchema.nullable().optional(),
    /** Cloud fills a missing scroll with 0. */
    view: PresenceViewSchema.partial({ scrollX: true, scrollY: true }).nullable().optional(),
    focus: PresenceFocusSchema.nullable().optional(),
  }),
  response: z.object({ ok: z.literal(true) }),
});

// ── selection ──

/** A `data-inspa-src` value (`src/App.tsx:12:5`, or `file:line`), maybe with its selection token (`#<rev>.<mark>`). */
const SelectionLocationSchema = z
  .string()
  .refine((v) => /^.+:\d+(?::\d+)?$/.test(v.trim().replace(/#[0-9a-f]{16}\.[0-9a-f]{16}$/, "")), "a data-inspa-src value like src/App.tsx:12:5");

/** An optional name or route of the selection: blank or null is the same as left out; at most 2048 characters. */
const SelectionTextSchema = z.string().max(2048).nullable().optional();

/** The page's `revs`: file → `hashSource` of the text its stamps are true of. */
const SelectionRevsSchema = z
  .record(z.string().max(2048), z.string().regex(/^[0-9a-f]{16}$/))
  .refine((revs) => Object.keys(revs).length <= 102, "at most 102 files");

/** The selection as the server keeps it (cli `SharedSelection`): each location without its token. */
const SharedSelectionShape = {
  /** `data-inspa-src`: `file:line[:column]`. */
  src: z.string().min(1),
  component: z.string().optional(),
  /** The call site of a composite, if any. */
  usage: z.string().optional(),
  /** The other `src`s of a multi-selection (oldest first, at most 50), empty for a single one. */
  also: z.array(z.string()),
  /** The app page the element is on. */
  page: z.string().optional(),
  /** When the UI shared it (ISO). */
  updatedAt: z.iso.datetime(),
};

/** Why GET has no selection although one was shared (the edit routes' `stale-source` refusal, #1422). */
const StaleSelectionSchema = z.object({
  reason: z.literal("stale-source"),
  /** core `StaleWhy`: `rev`, `mark` and `changed` mean the preview is behind the file. */
  why: z.enum(["location", "outside", "no-token", "rev", "mark", "changed"]),
  /** The location that no longer names the selected element. */
  at: z.string(),
  file: z.string().optional(),
  error: z.string(),
});

export const getSelectionCommand = defineCommand({
  name: "presence.selection",
  group: "presence",
  method: "GET",
  path: "/api/selection",
  summary:
    "The element the designer has selected in Inspa (null when none), with each location's selection token for its file as it is; `selection: null` and `stale` once a location no longer names that element.",
  request: NoRequestSchema,
  response: z
    .object({
      selection: z
        .object({
          ...SharedSelectionShape,
          /** Location → its selection token for the file as it is now (with a project root only). */
          tokens: z.record(z.string(), z.string()).optional(),
        })
        .nullable(),
      stale: StaleSelectionSchema.optional(),
    })
    .refine((r) => !r.stale || r.selection === null, "a stale selection is answered as null"),
});

export const putSelectionCommand = defineCommand({
  name: "presence.select",
  group: "presence",
  method: "PUT",
  path: "/api/selection",
  summary:
    "Share the selected element (null clears it): its location, component, call site, the rest of a multi-selection, the page, and `revs`, the text of each file the page's stamps are true of.",
  request: z
    .object({
      src: SelectionLocationSchema,
      component: SelectionTextSchema,
      usage: SelectionTextSchema,
      /** More than 50 are cut to the first 50. */
      also: z.array(SelectionLocationSchema).nullable().optional(),
      page: SelectionTextSchema,
      revs: SelectionRevsSchema.nullable().optional(),
    })
    .nullable(),
  response: z.object({ ok: z.literal(true), selection: z.object(SharedSelectionShape).nullable() }),
});

// ── Inspa Cloud sign-in ──

export const cloudStatusCommand = defineCommand({
  name: "presence.cloud",
  group: "presence",
  method: "GET",
  path: "/api/cloud",
  summary:
    "Whether this computer is signed in to Inspa Cloud, as whom, and the account's workspaces (cached a minute; `fresh=1` asks again). `error` when the account couldn't be read: the sign-in still shows.",
  request: z.object({ fresh: z.literal("1").optional() }),
  response: z.discriminatedUnion("signedIn", [
    /** `signIn`: the editor's own Sign in fixes it (`POST /api/cloud/sign-in`, #1789). */
    z.object({ signedIn: z.literal(false), signIn: z.literal(true).optional() }),
    z.object({
      signedIn: z.literal(true),
      /** The Cloud's base URL. */
      cloud: z.string().min(1),
      user: z.object({ name: z.string().nullable(), email: z.string().nullable() }),
      workspaces: z.array(z.object({ slug: z.string(), name: z.string(), role: z.string() })).optional(),
      /** The account's plan as Cloud says it (#1062): only "paid" mounts the Cloud bundle. Absent when Cloud didn't answer. */
      plan: z.enum(["free", "paid"]).optional(),
      error: z.string().optional(),
      /** The token was revoked or expired: signing in again (`POST /api/cloud/sign-in`) fixes it (#1789). */
      signIn: z.literal(true).optional(),
    }),
  ]),
});

/**
 * Where a sign-in from the editor got to (#1789; master doc › E15 FR-17): `signed-out`, `pending` (waiting for Allow in
 * the browser), `signed-in` (with the account), `expired` (the link ran out) or `error` (cancelled, Cloud refused). Plain
 * words in `message`; never the token.
 */
export const CloudSignInStateSchema = z.enum(["signed-out", "pending", "signed-in", "expired", "error"]);
export type CloudSignInState = z.infer<typeof CloudSignInStateSchema>;

export const CloudSignInStatusSchema = z.object({
  state: CloudSignInStateSchema,
  account: z.object({ cloud: z.string().min(1), name: z.string().nullable(), email: z.string().nullable() }).optional(),
  message: z.string().optional(),
});
export type CloudSignInStatus = z.infer<typeof CloudSignInStatusSchema>;

export const CloudSignInStartedSchema = z.object({
  /** The page where the person clicks Allow: the editor opens it (the daemon opens nothing). */
  url: z.string().min(1),
  /** The code that page shows, for the editor to show beside it. */
  code: z.string().min(1),
  /** When the link stops working (ISO 8601). */
  expiresAt: z.string().min(1),
});
export type CloudSignInStarted = z.infer<typeof CloudSignInStartedSchema>;

export const startCloudSignInCommand = defineCommand({
  name: "presence.startCloudSignIn",
  group: "presence",
  method: "POST",
  path: "/api/cloud/sign-in",
  summary:
    "Start signing this computer in to inspa Cloud (the device flow `inspa login` uses): returns the link for the editor to open; the server then waits for Allow and saves the sign-in where `inspa login` does. 502 when Cloud can't be reached or refuses.",
  request: NoRequestSchema,
  response: CloudSignInStartedSchema,
});

export const cloudSignInStatusCommand = defineCommand({
  name: "presence.cloudSignIn",
  group: "presence",
  method: "GET",
  path: "/api/cloud/sign-in",
  summary: "Where signing in to inspa Cloud got to: signed-out, pending, signed-in (with the account), expired or error, with a plain-words message.",
  request: NoRequestSchema,
  response: CloudSignInStatusSchema,
});

export const cloudSignOutCommand = defineCommand({
  name: "presence.cloudSignOut",
  group: "presence",
  method: "POST",
  path: "/api/cloud/sign-out",
  summary:
    "Sign this computer out of inspa Cloud: revoke the token on Cloud and delete it here (as `inspa logout`). `message` when Cloud couldn't be told; the sign-in is gone here either way.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), message: z.string().optional() }),
});

/** At most this many bytes of bundle JSON are taken from Cloud or kept on disk (cli `cloud-bundle.ts`). */
export const CLOUD_BUNDLE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The signed Cloud UI bundle (@inspa/editor `SignedBundle`): the slot API version it targets, its own version, its code,
 * and `signature`, base64 raw r||s ECDSA P-256 / SHA-256 over @inspa/editor `signedBytes()`. Never verified here.
 */
export const CloudBundleSchema = z.object({
  apiVersion: z.number().int().nonnegative(),
  version: z.string().min(1),
  code: z.string(),
  signature: z.string().optional(),
});

export const cloudBundleCommand = defineCommand({
  name: "presence.cloudBundle",
  group: "presence",
  method: "GET",
  path: "/api/cloud/bundle",
  summary:
    "The signed Cloud UI bundle for the signed-in account, as Cloud served it, unverified. 401 when not signed in or the token was revoked, Cloud's 402 or 403 when the account isn't paid, 502 within seconds when Cloud can't be reached or answers something that isn't a bundle.",
  request: NoRequestSchema,
  response: CloudBundleSchema,
});

export const cloudBundleCacheCommand = defineCommand({
  name: "presence.cloudBundleCache",
  group: "presence",
  method: "GET",
  path: "/api/cloud/bundle/cache",
  summary: "The last verified Cloud bundle kept on this computer (the per-user config dir), or `bundle: null`.",
  request: NoRequestSchema,
  response: z.object({ bundle: CloudBundleSchema.nullable() }),
});

export const saveCloudBundleCacheCommand = defineCommand({
  name: "presence.saveCloudBundleCache",
  group: "presence",
  method: "POST",
  path: "/api/cloud/bundle/cache",
  summary:
    "Keep a verified Cloud bundle on this computer for the next start (the editor only sends one it verified). 400 when the body isn't a bundle, 413 when it is over 8 MB.",
  request: CloudBundleSchema,
  response: z.object({ ok: z.literal(true) }),
});

/** The presence area's commands, for `COMMANDS`. */
export const presenceCommands = [
  presenceStreamCommand,
  presenceUpdateCommand,
  getSelectionCommand,
  putSelectionCommand,
  cloudStatusCommand,
  startCloudSignInCommand,
  cloudSignInStatusCommand,
  cloudSignOutCommand,
  cloudBundleCommand,
  cloudBundleCacheCommand,
  saveCloudBundleCacheCommand,
];
