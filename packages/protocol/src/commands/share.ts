/**
 * Commands: share-link snapshots (#445, P0-10; master doc › Canvas screens › E15 › FR-17 Share link), cli
 * `share-snapshot-api.ts` over core's `pages/` (build, scan, push to the repo's `inspa-pages` branch).
 *
 * - `GET /api/share/snapshot`: can this project publish a snapshot, and has the designer accepted the one-time
 *   notice that a Pages snapshot is public. Asks GitHub about the repo and its Pages settings; what can't work comes
 *   back as `support: { ok: false, reason, message, steps?, fallbacks }` (Live and Private links instead).
 * - `POST /api/share/snapshot`: build, scan and push a snapshot of the chosen frames and states. A publish that is
 *   blocked (the notice not accepted, Pages can't serve it, the scan found a key or a built env value) is a 200 with
 *   `ok: false` and what the Share popover shows. Refusals are {@link ErrorReplySchema}: 400 a body the schema
 *   refuses, 409 while another snapshot publishes, 413 too large, 422 a build or push that failed.
 *
 * Schemas only, no exported types.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** One frame and state of the snapshot (core `SnapshotFrame`). */
export const SnapshotFrameSchema = z.object({
  /** What the viewer labels it: `Invoices · Empty`. */
  name: z.string().trim().min(1).max(200),
  /** The app route, root-absolute: `/invoices`. */
  route: z
    .string()
    .max(2000)
    .regex(/^\/(?!\/)/, "starts with one /"),
  /** The state's query: `?state=empty`. */
  search: z.string().max(2000).regex(/^\?/, "starts with ?").optional(),
  width: z.number().int().min(1).max(10_000).optional(),
  height: z.number().int().min(1).max(10_000).optional(),
});

/** A note the designer pinned to an element of a draft (DX-3): its marker number, its text and where its pin sits. */
export const SnapshotNoteSchema = z.object({
  n: z.number().int().min(1).max(100_000),
  text: z.string().trim().min(1).max(2000),
  /** The element's top-left in the draft, in px from the draft's top-left. */
  x: z.number().min(0).max(10_000),
  y: z.number().min(0).max(10_000),
});

/**
 * A draft frame of the snapshot (DX-3, #1197; master doc › PF-Explore 03 Crit): a screen draft or an explore draft,
 * which has no route in the built app, so the host shoots its harness page and the snapshot shows the picture at a
 * lo-fi look, side by side with the rest of its set. The route is only ever a harness page on the app's own origin.
 */
export const SnapshotDraftSchema = z.object({
  /** The picture's file name, `drafts/<id>.png`: `explore-dense-a`, `draft-invoices`. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, "letters, digits, - and _"),
  name: z.string().trim().min(1).max(200),
  /** The draft's harness page: `/__inspa/proto/<slug>` or `/__inspa/component?...`. */
  route: z
    .string()
    .max(2000)
    .regex(/^\/__inspa\/(proto\/|component\?)/, "a draft's harness page")
    .refine((r) => !r.includes("//") && !r.includes("\\") && !/\/\.\.?(\/|$|\?)/.test(r), "a draft's harness page"),
  width: z.number().int().min(1).max(10_000).optional(),
  height: z.number().int().min(1).max(10_000).optional(),
  /**
   * The designer's own notes pinned to this draft's elements, sent only with Include my notes (DX-3): drawn on the
   * snapshot as read-only numbered pins at the element's top-left, in the draft's own px. Guests can't comment on a
   * free link (Decisions › Sharing); these are the designer's, shown as they are.
   */
  notes: z.array(SnapshotNoteSchema).max(50).optional(),
});

/** Why a snapshot can't be published here (core `PagesSupport`, plus what the daemon finds before asking GitHub). */
export const SnapshotSupportSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), siteUrl: z.string() }),
  z.object({
    ok: z.literal(false),
    /** core's `not-github` | `private-free` | `pages-off` | `other-source`, or `no-remote` | `lookup-failed`. */
    reason: z.string(),
    message: z.string(),
    steps: z.array(z.string()).optional(),
    /**
     * `pages-off` only: publishing still works (the first snapshot creates the `inspa-pages` branch an admin then
     * selects) and the link goes live once Pages is on. The Share popover keeps Publish enabled when this is true.
     */
    canPublish: z.boolean().optional(),
    /** `pages-off` only: the site's address once Pages is on. */
    siteUrl: z.string().optional(),
    fallbacks: z.array(z.enum(["live", "private"])),
  }),
]);

/** A finding of the publish scan (core `ScanFinding`): never the value itself, only its first four characters. */
export const SnapshotScanFindingSchema = z.object({
  file: z.string(),
  line: z.number().int(),
  column: z.number().int(),
  what: z.string(),
  masked: z.string(),
});

export const shareSnapshotSupportCommand = defineCommand({
  name: "share.snapshot.support",
  group: "share",
  method: "GET",
  path: "/api/share/snapshot",
  summary: "Can this project publish a snapshot link to GitHub Pages, and was the one-time public notice accepted.",
  request: NoRequestSchema,
  response: z.object({
    support: SnapshotSupportSchema,
    publicAcknowledged: z.boolean(),
    /** What the Share popover asks once per project before the first snapshot. */
    publicNotice: z.string(),
    /** The repo on GitHub, when the remote is there. */
    repo: z.object({ owner: z.string(), repo: z.string() }).nullable(),
    githubSignedIn: z.boolean(),
  }),
});

export const shareSnapshotPublishCommand = defineCommand({
  name: "share.snapshot.publish",
  group: "share",
  method: "POST",
  path: "/api/share/snapshot",
  summary: "Build, scan and push a static snapshot of the chosen frames and states to the repo's inspa-pages branch.",
  request: z
    .object({
      title: z.string().trim().min(1).max(200),
      /** Routed frames; may be empty when `drafts` has some (a crit link of an explore set alone). */
      frames: z.array(SnapshotFrameSchema).max(40),
      /** Draft frames (DX-3), shown as lo-fi pictures side by side, in this order. */
      drafts: z.array(SnapshotDraftSchema).max(12).optional(),
      /** The designer accepted the public notice now; remembered for the project. Omitted: what was accepted before. */
      publicAcknowledged: z.boolean().optional(),
      /**
       * Options (#633, C06): include a picture of each option of the open option set (the option shot endpoint's PNG).
       * Omitted: included whenever a set is open; `false` leaves them out.
       */
      options: z.boolean().optional(),
    })
    .refine((r) => r.frames.length > 0 || (r.drafts?.length ?? 0) > 0, {
      message: "pick at least one frame",
      path: ["frames"],
    }),
  response: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      id: z.string(),
      /** The snapshot's address on Pages; null when the Pages site's address isn't known (Pages off). */
      url: z.string().nullable(),
      files: z.number().int(),
      bytes: z.number().int(),
      ms: z.number(),
      commit: z.string(),
      branch: z.string(),
      /** Older snapshots removed from the site to make room (they stay in git history). */
      pruned: z.array(z.string()),
      siteBytes: z.number().int(),
      /** Recorded fixtures left out: snapshots answer the app's requests from synthetic ones only. */
      fixturesLeftOut: z.number().int(),
      /** The snapshot ships sample data (DA-8): fixture files shipped, per state folder. The Share popover says "Includes sample data". */
      sampleData: z
        .object({
          fixtures: z.number().int(),
          states: z.record(z.string(), z.number().int()),
        })
        .optional(),
      /** Options of the open set shown as pictures (#633). */
      options: z.number().int().optional(),
      /** Options whose picture couldn't be taken, left out (the publish still goes ahead). */
      optionsLeftOut: z.number().int().optional(),
      /** Draft frames shown as lo-fi pictures (DX-3). */
      drafts: z.number().int().optional(),
      /** Draft frames whose picture couldn't be taken, left out (the publish still goes ahead). */
      draftsLeftOut: z.number().int().optional(),
      /**
       * Pages was off: the snapshot is on `inspa-pages`. `url` (the snapshot's address, top-level `url` stays null)
       * works once a repo admin follows `steps`.
       */
      pagesSetup: z
        .object({
          message: z.string(),
          steps: z.array(z.string()),
          url: z.string().nullable(),
        })
        .optional(),
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(["public-unacknowledged", "unsupported", "scan"]),
      message: z.string(),
      support: SnapshotSupportSchema.optional(),
      findings: z.array(SnapshotScanFindingSchema).optional(),
    }),
  ]),
});

/** The share commands, for `COMMANDS`. */
export const shareCommands = [shareSnapshotSupportCommand, shareSnapshotPublishCommand];
