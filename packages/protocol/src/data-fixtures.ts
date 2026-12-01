/**
 * The fixture layout of "Data without a backend" (master doc › Architecture 3 › DA-3): plain JSON in the repo that
 * answers the app's data requests with no backend running.
 *
 *   inspa/fixtures/
 *     _manifest.json             `FixtureManifestSchema`: endpoints, shapes, where each fixture came from, hashes
 *     data/ empty/ error/ ...    one folder per frame state; `loading/` is held, never answered
 *       GET api.invoices.json    one file per endpoint, `DataFixtureSchema`; `[id]` is a path parameter
 *       gql.GetCustomers.json    GraphQL, by operation name
 *
 * `@inspa/data` reads, matches and migrates these. The old flat `inspa/fixtures/<name>.json` files (`./fixtures`) stay
 * valid until `inspa fixtures migrate --write` moves them.
 */

import { z } from "zod";

/** The folder of a frame's state: `data`, `empty`, `error`, `loading` or a custom state's id. */
export const FixtureStateFolderSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export type FixtureStateFolder = z.infer<typeof FixtureStateFolderSchema>;

/** The folders the engine itself makes (the frame state kinds that have fixtures). */
export const FIXTURE_STATE_FOLDERS = ["data", "empty", "error", "loading"] as const;
export const FIXTURES_MANIFEST_FILE = "_manifest.json";

/** One fixture file. A file that is not this envelope is the bare answer body, status 200. */
export const DataFixtureSchema = z
  .object({
    status: z.number().int().min(100).max(599).default(200),
    /** Extra response headers (`content-type` defaults to JSON). */
    headers: z.record(z.string(), z.string()).default({}),
    /** Held this many milliseconds before it is answered. */
    delay: z.number().int().min(0).max(120_000).default(0),
    body: z.unknown().optional(),
  })
  .strict();
export type DataFixture = z.output<typeof DataFixtureSchema>;

/** Where a fixture came from: a mock the repo had, the designer's agent, a person, a recorded response, or generated from types. */
export const FixtureOriginSchema = z.enum(["repo-mock", "agent-run", "hand", "recording", "synthetic"]);
export type FixtureOrigin = z.infer<typeof FixtureOriginSchema>;

export const ShapeSourceSchema = z.object({
  kind: z.enum(["openapi", "graphql", "zod", "typescript", "usage"]),
  /** File (and symbol) the shape was read from, repo-relative. */
  ref: z.string().optional(),
});
export type ShapeSource = z.infer<typeof ShapeSourceSchema>;

export const ManifestEndpointSchema = z.object({
  shape: ShapeSourceSchema.optional(),
  /** `shapeHash` of the shape the fixture was checked against: a changed hash marks it out of date. */
  hash: z.string().optional(),
  from: FixtureOriginSchema,
  /** Pinned host for this endpoint (overrides the manifest's). */
  host: z.string().optional(),
  /** Shown on frames as a Sample tag; share links only ever use these. */
  sample: z.boolean().optional(),
  /** `shapeHash` of the data fixture (canonical JSON) as inspa wrote it: a different hash means a person edited it (DA-4). */
  contentHash: z.string().optional(),
});
export type ManifestEndpoint = z.infer<typeof ManifestEndpointSchema>;

export const FixtureManifestSchema = z.object({
  version: z.literal(1),
  /** Answer only requests to this host (`api.ledgerly.com`); absent: any host. */
  host: z.string().optional(),
  /** Keyed by file stem: `GET api.invoices.[id]`, `gql.GetCustomers`. */
  endpoints: z.record(z.string(), ManifestEndpointSchema).default({}),
  /** DA-7: the fake signed-in user. Sign-in calls (`GET /api/me`, `POST /api/login`, ...) answer from it; the `signed-out` state answers `signedOutStatus`. */
  auth: z
    .object({
      user: z.record(z.string(), z.unknown()),
      signedOutStatus: z.number().int().min(400).max(599).default(401),
    })
    .optional(),
});
export type FixtureManifest = z.output<typeof FixtureManifestSchema>;
