/**
 * Commands: the desktop launcher, the server that runs with no project chosen (cli `launcher/routes/`).
 * Refusals answer `{ error }` with the route's status (400 malformed, 422 a folder that can't be opened).
 *
 * This file has health, open, apps and recents. The set-up steps (install, env, git, GitHub sign-in) are in
 * `launcher-steps.ts`; the dev server, new projects, cloning and pull requests in `launcher-projects.ts`. Both are
 * re-exported here, and {@link launcherCommands} lists all three files' commands.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { launcherProjectCommands } from "./launcher-projects.js";
import { launcherStepCommands } from "./launcher-steps.js";

export * from "./launcher-steps.js";
export * from "./launcher-projects.js";

/** A full path from the root of the disk. */
const FolderSchema = z.string().trim().min(1);

export const launcherHealthCommand = defineCommand({
  name: "launcher.health",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/health",
  summary: "Is the launcher up, which version, what it runs on, and which projects it has open.",
  request: NoRequestSchema,
  response: z.object({
    ok: z.literal(true),
    name: z.literal("inspa-launcher"),
    version: z.string(),
    pid: z.number(),
    /** `bundled`: that Node is the desktop app's own. */
    runtime: z.object({ node: z.string(), npm: z.string().nullable(), bundled: z.boolean() }),
    projects: z.array(z.object({ path: z.string(), editorUrl: z.string() })),
  }),
});

/** One app of a monorepo workspace. */
export const WorkspaceAppSchema = z.object({ name: z.string(), path: z.string(), dir: z.string(), framework: z.string() });
export type WorkspaceApp = z.infer<typeof WorkspaceAppSchema>;

/** The "Choose an app" question for a workspace with several apps. */
export const AppChoiceSchema = z.object({
  workspace: z.string(),
  apps: z.array(WorkspaceAppSchema),
  /** The `path` of the app chosen last, or null. */
  remembered: z.string().nullable(),
});
export type AppChoice = z.infer<typeof AppChoiceSchema>;

export const openProjectCommand = defineCommand({
  name: "launcher.open",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/open",
  summary:
    "Open a project folder (one session per project, reused when open; restarted when sent another `url` or `ca`). A workspace with several apps answers 300 `{ error, chooseApp }`; send again with `app`.",
  request: z.object({
    path: FolderSchema,
    /** Attach to a dev server already running instead of starting one. */
    url: z.url({ protocol: /^https?$/ }).optional(),
    /** With an https `url` signed by a company CA (#851): the full path of that CA's certificate file (PEM or DER). */
    ca: z.string().trim().min(1).optional(),
    /** A name or a `path` from `chooseApp.apps`. */
    app: z.string().trim().min(1).optional(),
  }),
  response: z.object({
    editorUrl: z.string(),
    /** The folder the session runs in, when it is not the one sent. */
    root: z.string().optional(),
  }),
});

export const lookAtAppsCommand = defineCommand({
  name: "launcher.lookAtApps",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/apps",
  summary: "What opening a folder would do, without doing it: ask which app (`chooseApp`) or start in another folder (`root`).",
  request: z.object({ path: FolderSchema }),
  response: z.object({ chooseApp: AppChoiceSchema.nullable(), root: z.string().nullable() }),
});

export const rememberedAppsCommand = defineCommand({
  name: "launcher.rememberedApps",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/apps",
  summary: "The workspaces whose remembered app is on the recent projects list, for the home's Change app.",
  request: NoRequestSchema,
  response: z.object({
    workspaces: z.array(
      z.object({
        workspace: z.string(),
        /** The workspace folder's own name. */
        name: z.string(),
        app: WorkspaceAppSchema.omit({ framework: true }),
      }),
    ),
  }),
});

/** One recent project, newest first. `missing`: the folder is no longer there (it stays listed until removed). */
export const RecentProjectSchema = z.object({
  path: z.string(),
  name: z.string(),
  /** `owner/name` of the `origin` remote. */
  repo: z.string().optional(),
  /** ISO time of the last open. */
  lastOpened: z.string(),
  framework: z.string(),
  missing: z.boolean(),
});
export type RecentProject = z.infer<typeof RecentProjectSchema>;

const RecentsReplySchema = z.object({ projects: z.array(RecentProjectSchema) });

export const listRecentsCommand = defineCommand({
  name: "launcher.recents",
  group: "launcher",
  method: "GET",
  path: "/api/launcher/recents",
  summary: "The recent projects, newest first.",
  request: NoRequestSchema,
  response: RecentsReplySchema,
});

export const recordRecentCommand = defineCommand({
  name: "launcher.recordRecent",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/recents",
  summary: "Record that a project is being opened; `replaces` is a missing entry this folder was located for. Answers the new list.",
  request: z.object({ path: FolderSchema, replaces: FolderSchema.optional(), lastOpened: z.string().optional() }),
  response: RecentsReplySchema,
});

export const removeRecentCommand = defineCommand({
  name: "launcher.removeRecent",
  group: "launcher",
  method: "POST",
  path: "/api/launcher/recents/remove",
  summary: "Take one project off the recent list; nothing on disk is touched. Answers the new list and what was taken off.",
  request: z.object({ path: FolderSchema }),
  response: RecentsReplySchema.extend({ removed: RecentProjectSchema.nullable() }),
});

export const launcherCommands = [
  launcherHealthCommand,
  openProjectCommand,
  lookAtAppsCommand,
  rememberedAppsCommand,
  listRecentsCommand,
  recordRecentCommand,
  removeRecentCommand,
  ...launcherStepCommands,
  ...launcherProjectCommands,
] as const;
