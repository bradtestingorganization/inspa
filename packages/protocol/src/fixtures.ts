/**
 * Fixtures (#242, master doc › PANEL-Actions › P0-1 "Run without a local backend"): the app's API responses,
 * recorded through the proxy or imported from a HAR file, kept in the committed design workspace as
 * `inspa/fixtures/<name>.json` (beside `inspa/canvas.json` and `inspa/drafts/`), and replayed when no backend runs.
 *
 * `@inspa/core` (`fixtures.ts`) builds and matches these records; its TypeScript shapes mirror the schemas here.
 * The commands are the contract for the daemon's fixtures routes: `commands/fixtures.ts` gives each its route and puts
 * them in `COMMANDS`; the CLI's `fixtures-api.ts` serves them on the app proxy's fixtures store.
 */

import { z } from "zod";

export const FixtureModeSchema = z.enum(["off", "record", "replay", "fallback"]);
/**
 * `off`: plain proxy. `record`: API responses passing through are written as fixtures. `replay`: a request a
 * fixture matches is answered from it without touching the target. `fallback`: the target first; a fixture
 * answers when the target cannot be reached or answers 5xx.
 */
export type FixtureMode = z.infer<typeof FixtureModeSchema>;

/** A fixtures file name: `inspa/fixtures/<name>.json`. */
export const FixturesNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

export const FixtureSchema = z.object({
  /** Upper case: `GET`, `POST`. */
  method: z.string().regex(/^[A-Z]+$/),
  /**
   * The path plus its query with parameters sorted by name (`/api/invoices?page=2&q=x`). Credential-shaped
   * query values and path segments, and values under secret-named parameters, are redacted; a request is
   * normalised the same way before it is matched exactly.
   */
  urlPattern: z.string().startsWith("/"),
  status: z.number().int().min(100).max(599),
  /** Only `content-type` is ever kept. */
  headers: z.object({ "content-type": z.string().optional() }).strict(),
  /** The parsed JSON for a JSON media type, else the text. Credential-shaped values are redacted. */
  body: z.unknown(),
  /** RFC 3339. */
  recordedAt: z.string(),
  /** The origin it was recorded against, or `har:<file name>` for an import. */
  from: z.string(),
});
export type Fixture = z.infer<typeof FixtureSchema>;

export const FixturesFileSchema = z.object({
  version: z.literal(1),
  name: FixturesNameSchema,
  fixtures: z.array(FixtureSchema),
});
export type FixturesFile = z.infer<typeof FixturesFileSchema>;

const FixturesStateSchema = z.object({ mode: FixtureModeSchema, name: FixturesNameSchema, count: z.number().int().min(0) });

/** The fixtures commands (RPC names; their routes are in `commands/fixtures.ts`). */
export const FIXTURE_COMMANDS = {
  "fixtures.record.start": {
    summary: "Start writing the API responses that pass through the proxy into inspa/fixtures/<name>.json.",
    request: z.object({ name: FixturesNameSchema.default("default") }),
    response: FixturesStateSchema,
  },
  "fixtures.record.stop": {
    summary: "Stop recording; the proxy goes back to the mode it had before.",
    request: z.object({}),
    response: FixturesStateSchema,
  },
  "fixtures.list": {
    summary: "The fixtures of one file, without their bodies.",
    request: z.object({ name: FixturesNameSchema.default("default") }),
    response: z.object({
      name: FixturesNameSchema,
      fixtures: z.array(FixtureSchema.pick({ method: true, urlPattern: true, status: true, recordedAt: true, from: true })),
    }),
  },
  "fixtures.mode": {
    summary: "Set how the proxy uses fixtures: off, record, replay or fallback.",
    request: z.object({ mode: FixtureModeSchema, name: FixturesNameSchema.optional() }),
    response: FixturesStateSchema,
  },
} as const;
export type FixtureCommandName = keyof typeof FIXTURE_COMMANDS;
