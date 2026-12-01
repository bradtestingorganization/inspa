/** Commands: the server's health, the editor's config and first-run setup (cli `routes/meta.ts`, `setup.ts`). */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

export const healthCommand = defineCommand({
  name: "setup.health",
  group: "setup",
  method: "GET",
  path: "/api/health",
  summary: "Is the project server up, and which app it serves.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), appUrl: z.string() }),
});

export const configCommand = defineCommand({
  name: "setup.config",
  group: "setup",
  method: "GET",
  path: "/api/config",
  summary:
    "What the editor needs at start: the app's URL, whether edits are on, the project's name for the breadcrumb, and the app's framework and styling for the Design tab's Project rows (each left out when it can't be told).",
  request: NoRequestSchema,
  response: z.object({
    appUrl: z.string(),
    edit: z.boolean(),
    project: z.string().optional(),
    /** Display label: `Vite + React`, `Next.js + React` (cli `projectFramework`). */
    framework: z.string().optional(),
    /** `Tailwind v4`, `Tailwind v3`, `CSS Modules` or `Plain CSS` (cli `projectStyling`). */
    styling: z.string().optional(),
    /**
     * With `inspa --url https://…` (a deployed preview plus the repo clone, #851): edits are written to the clone, and
     * the frame shows them after the preview is deployed again (`redeploy`), or the clone could run its own dev server
     * (`local`, its `command`). `message` is one sentence for the designer, with no git words. Left out for a dev server.
     */
    frameUpdates: z
      .discriminatedUnion("via", [
        z.object({ via: z.literal("redeploy"), preview: z.string(), message: z.string() }),
        z.object({
          via: z.literal("local"),
          preview: z.string(),
          command: z.string(),
          message: z.string(),
          /** The clone's dev server, once started (`POST /api/frame-updates/local`): edits show there at once. */
          local: z.object({ url: z.string() }).optional(),
        }),
      ])
      .optional(),
  }),
});

/** Where the screenshot browser stands (core `BrowserStatus`). */
export const BrowserStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unknown") }),
  z.object({ state: z.literal("checking") }),
  z.object({ state: z.literal("downloading"), message: z.string() }),
  z.object({ state: z.literal("ready"), browser: z.string() }),
  z.object({ state: z.literal("unavailable"), reason: z.string() }),
]);
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;

/** `GET /api/setup` (cli `SetupInfo`). */
export const SetupInfoSchema = z.object({
  agent: z.string(),
  /** Null when the agent needs no sign-in (the fake agent). */
  signIn: z.object({ signedIn: z.boolean(), message: z.string(), fix: z.string().optional() }).nullable(),
  browser: BrowserStatusSchema,
});
export type SetupInfo = z.infer<typeof SetupInfoSchema>;

export const setupCommand = defineCommand({
  name: "setup.status",
  group: "setup",
  method: "GET",
  path: "/api/setup",
  summary: "First-run setup: is the agent signed in, is there a screenshot browser. 404 when the CLI gave the server none.",
  request: NoRequestSchema,
  response: SetupInfoSchema,
});

export const setupCommands = [healthCommand, configCommand, setupCommand] as const;
