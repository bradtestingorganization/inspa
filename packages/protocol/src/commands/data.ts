/**
 * Commands: sample data for the fixtures (master doc › Architecture 3 › DA-4 "Where fixtures come from"), served by
 * the CLI's `data-api.ts` (the contract is written at the top of that file). Group `fixtures`.
 */

import { z } from "zod";
import { defineCommand } from "./command.js";

const FixtureStateSchema = z.object({ data: z.boolean(), empty: z.boolean(), error: z.boolean() });

export const DataEndpointStatusSchema = z.object({
  /** The manifest key: `GET api.invoices`, `gql.GetCustomers`. */
  key: z.string(),
  /** Which state folders hold a file for it. */
  fixtures: FixtureStateSchema,
  from: z.enum(["repo-mock", "agent-run", "hand", "recording", "synthetic"]).nullable(),
  sample: z.boolean(),
  /** Its shape changed since the fixture was checked against it. */
  outOfDate: z.boolean(),
  /** A person changed the file (or it came from `hand`): regenerating asks first. */
  handEdited: z.boolean(),
});
export type DataEndpointStatus = z.infer<typeof DataEndpointStatusSchema>;

export const DataRunSchema = z.object({
  runId: z.string(),
  state: z.enum(["running", "done", "failed"]),
  /** The keys written (and checked) by this run. */
  written: z.array(z.string()),
  /** What still failed its shape after the one retry (never written): `key (state): errors`. */
  failed: z.array(z.object({ key: z.string(), state: z.string(), errors: z.array(z.string()) })),
  /** Mocks the repo has that could not be read statically. */
  skipped: z.array(z.string()),
  error: z.string().optional(),
  /** The run's words on its card and in History: "Generated sample data (3 fixtures)", "Updated 2 out-of-date fixtures". */
  label: z.string().optional(),
  /** The agent that ran (the adapter name). */
  agent: z.string().optional(),
  /** The History step the written fixtures landed as (absent when nothing was written or there is no session). */
  step: z.number().int().optional(),
  usage: z
    .object({
      provider: z.string(),
      model: z.string().optional(),
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      costUsd: z.number().optional(),
    })
    .optional(),
});
export type DataRun = z.infer<typeof DataRunSchema>;

export const dataStatusCommand = defineCommand({
  name: "fixtures.data.status",
  group: "fixtures",
  method: "GET",
  path: "/api/data/status",
  summary: "Every endpoint the app calls: its fixtures, where they came from, the Sample label and which are out of date.",
  request: z.object({}),
  response: z.object({
    /** `inspa/fixtures/` uses the data layout. */
    layout: z.boolean(),
    endpoints: z.array(DataEndpointStatusSchema),
    outOfDate: z.number().int(),
    /** No agent is configured: nothing can be generated (mocks can still be imported). */
    missingAgent: z.boolean(),
    /** The latest generate run of this daemon, if any. */
    run: DataRunSchema.nullable(),
  }),
});

export const dataGenerateCommand = defineCommand({
  name: "fixtures.data.generate",
  group: "fixtures",
  method: "POST",
  path: "/api/data/generate",
  summary: "Generate sample data: reuse the repo's mocks, then one run of the designer's agent (`error: no-agent` without one).",
  request: z.object({ endpoints: z.array(z.string()).max(500).optional(), mode: z.enum(["auto", "mocks", "agent"]).optional() }),
  response: z.object({
    runId: z.string(),
    imported: z.array(z.string()),
    needsConfirm: z.array(z.object({ key: z.string(), reason: z.string(), current: z.unknown() })).optional(),
  }),
  // refusal: 409 { error: "no-agent" } (nothing invented is written; mocks that matched were imported and are listed in `imported`)
});

export const dataRegenerateCommand = defineCommand({
  name: "fixtures.data.regenerate",
  group: "fixtures",
  method: "POST",
  path: "/api/data/regenerate",
  summary: "Regenerate these fixtures; a hand-edited one is only overwritten with `confirm: true`.",
  request: z.object({ keys: z.array(z.string()).min(1).max(500), confirm: z.boolean().optional() }),
  response: z.object({
    runId: z.string().optional(),
    /** Hand-edited fixtures that were not touched: `current` is the file as it is now. Send `confirm: true` to overwrite. */
    needsConfirm: z.array(z.object({ key: z.string(), reason: z.string(), current: z.unknown() })),
  }),
});

export const dataCommands = [dataStatusCommand, dataGenerateCommand, dataRegenerateCommand];
