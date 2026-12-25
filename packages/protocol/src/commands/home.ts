/**
 * Commands: the projects to switch to (cli `home-api.ts`). `/api/home/recents` is the launcher's recent projects (its
 * `recents.json`, #1296), read-only, for the project popover's Switch to (SH-9). The launcher records every open; this
 * route never writes.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/**
 * One of the launcher's recent projects as the project daemon serves it (#1296): the folder, its name, what the app is
 * (the launcher's gate: vite, next, html, ...), the last open, and `missing` when the folder is no longer there.
 */
const HomeRecentProjectSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  framework: z.string(),
  lastOpened: z.string(),
  missing: z.boolean(),
});

export const listHomeRecentsCommand = defineCommand({
  name: "project.listHomeRecents",
  group: "project",
  method: "GET",
  path: "/api/home/recents",
  summary:
    "The launcher's recent projects on this computer, newest first, for Switch to. `missing`: the folder is gone. Read-only: the launcher records opens.",
  request: NoRequestSchema,
  response: z.object({ projects: z.array(HomeRecentProjectSchema) }),
});

/** The Home commands, for `COMMANDS`. */
export const homeCommands = [listHomeRecentsCommand];
