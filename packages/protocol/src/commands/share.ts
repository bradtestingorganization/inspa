/**
 * Commands: Share, a link anyone can open in a browser (cli `routes/share.ts` over `share.ts` and Inspa Cloud). Refusals
 * are `{ error }`, a sentence for the person: 401 not signed in, 409 the app can't be shared as it is, 502 Inspa Cloud.
 */
import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

const Id = z.string().regex(/^[a-z2-7]{8,40}$/);

export const SharedLinkSchema = z.object({
  id: Id,
  url: z.string().url(),
  title: z.string(),
  /** Whether it asks for a password. The password itself is never sent back. */
  password: z.boolean(),
  /** Whether people who open it can leave comments. */
  comments: z.boolean(),
  expiresAt: z.number().nullable(),
  off: z.boolean(),
  /** Whether people can look back at earlier versions and compare them. */
  history: z.boolean(),
  /** The version people see. */
  version: z.number().int(),
  updatedAt: z.number(),
  views: z.number().int(),
  /** Comments not marked done. */
  openComments: z.number().int(),
  /** How many people say this version looks good, and how many want changes. */
  good: z.number().int(),
  changes: z.number().int(),
});
export type SharedLink = z.infer<typeof SharedLinkSchema>;

export const LinkCommentSchema = z.object({
  id: z.string().min(1),
  version: z.number().int(),
  /** The comment it answers, or null. */
  parent: z.string().nullable(),
  author: z.string(),
  body: z.string(),
  /** The route it was left on. */
  page: z.string(),
  /** What it is pinned to: the element's own words. */
  place: z.object({ what: z.string() }).nullable(),
  resolved: z.boolean(),
  at: z.number(),
});
export type LinkComment = z.infer<typeof LinkCommentSchema>;

export const SharedLinkDetailSchema = SharedLinkSchema.extend({
  thread: z.array(LinkCommentSchema),
  /** The newest first. */
  versions: z.array(z.object({ number: z.number().int(), note: z.string().nullable(), at: z.number() })),
  verdicts: z.array(z.object({ name: z.string(), good: z.boolean(), version: z.number().int(), at: z.number() })),
});
export type SharedLinkDetail = z.infer<typeof SharedLinkDetailSchema>;

export const ShareStateSchema = z.object({
  /** What a new link is called: the project's folder. */
  project: z.string().min(1),
  /** Its pages are made while the app is built, with whatever data they load then: that is in the link too. */
  buildsWithData: z.boolean(),
  /** Who is signed in to Inspa Cloud on this computer. */
  account: z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
  /** A sign-in that waits for the person to allow it on this page. */
  waiting: z.object({ url: z.string().url() }).nullable(),
  /** Why the last sign-in ended, or why the links can't be shown. */
  problem: z.string().nullable(),
  /** This project's links, the newest first. */
  links: z.array(SharedLinkSchema),
});
export type ShareState = z.infer<typeof ShareStateSchema>;

export const SharePageSchema = z.object({
  name: z.string().min(1).max(200),
  /** `/invoices?state=empty` */
  route: z.string().startsWith("/").max(2000),
  width: z.number().positive().max(8000),
  height: z.number().positive().max(8000),
});
export type SharePage = z.infer<typeof SharePageSchema>;

/** Inspa Cloud takes no shorter one. */
export const LINK_PASSWORD_MIN = 6;
const Password = z.string().min(LINK_PASSWORD_MIN).max(200);

export const shareStateCommand = defineCommand({
  name: "share.state",
  group: "share",
  method: "GET",
  path: "/api/share",
  summary: "Who is signed in to Inspa Cloud, a sign-in that is waiting, and this project's links.",
  request: NoRequestSchema,
  response: ShareStateSchema,
});

export const shareSignInCommand = defineCommand({
  name: "share.signIn",
  group: "share",
  method: "POST",
  path: "/api/share/sign-in",
  summary: "Start signing in to Inspa Cloud (the reply's `waiting.url` is where to allow it), cancel that, or sign out.",
  request: z.object({ action: z.enum(["start", "cancel", "sign-out"]) }),
  response: ShareStateSchema,
});

export const createLinkCommand = defineCommand({
  name: "share.create",
  group: "share",
  method: "POST",
  path: "/api/share/links",
  summary: "Build the app with sample data, check it for keys, and put it at a new link, or at `link` as its next version.",
  request: z.object({
    pages: z.array(SharePageSchema).min(1).max(200),
    link: Id.optional(),
    title: z.string().min(1).max(100).optional(),
    password: Password.optional(),
    comments: z.boolean().optional(),
    /** What changed, for the people who open it. */
    note: z.string().max(300).optional(),
  }),
  response: z.object({
    link: SharedLinkDetailSchema,
    /** Pages only the app's own server can draw, which a link can't show. */
    leftOut: z.array(z.string()),
  }),
});

export const readLinkCommand = defineCommand({
  name: "share.read",
  group: "share",
  method: "GET",
  path: "/api/share/links/:id",
  summary: "One link with its comments.",
  request: NoRequestSchema,
  response: SharedLinkDetailSchema,
});

export const changeLinkCommand = defineCommand({
  name: "share.change",
  group: "share",
  method: "PATCH",
  path: "/api/share/links/:id",
  summary: "Change a link: its name, on or off, password, comments, earlier versions, its last day, or which version people see.",
  request: z
    .object({
      title: z.string().min(1).max(100),
      off: z.boolean(),
      password: Password.nullable(),
      comments: z.boolean(),
      history: z.boolean(),
      expiresAt: z.number().int().nullable(),
      version: z.number().int().positive(),
    })
    .partial(),
  response: SharedLinkDetailSchema,
});

export const deleteLinkCommand = defineCommand({
  name: "share.delete",
  group: "share",
  method: "DELETE",
  path: "/api/share/links/:id",
  summary: "Delete a link, its versions and its comments.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true) }),
});

export const answerCommentCommand = defineCommand({
  name: "share.answer",
  group: "share",
  method: "POST",
  path: "/api/share/links/:id/comments",
  summary: "Answer a comment on a link.",
  request: z.object({ parent: z.string().min(1).max(40), body: z.string().trim().min(1).max(2000) }),
  response: SharedLinkDetailSchema,
});

export const resolveCommentCommand = defineCommand({
  name: "share.resolve",
  group: "share",
  method: "PATCH",
  path: "/api/share/links/:id/comments/:comment",
  summary: "Mark a comment done, or open it again.",
  request: z.object({ resolved: z.boolean() }),
  response: SharedLinkDetailSchema,
});

export const shareCommands = [
  shareStateCommand,
  shareSignInCommand,
  createLinkCommand,
  readLinkCommand,
  changeLinkCommand,
  deleteLinkCommand,
  answerCommentCommand,
  resolveCommentCommand,
] as const;
