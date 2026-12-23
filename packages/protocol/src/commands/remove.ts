/** Commands: deleting a page, a prototype or a component of the project (cli `remove-api.ts`). One step in History each. */

import { z } from "zod";
import { defineCommand } from "./command.js";

const Id = z.string().trim().min(1).max(500);

export const removePagePlanCommand = defineCommand({
  name: "project.removePagePlan",
  group: "project",
  method: "GET",
  path: "/api/remove/page",
  summary: "What deleting a page takes and which pages still link to it. 422 with the reason when it can't be deleted.",
  request: z.object({ route: Id }),
  response: z.object({ file: z.string(), links: z.array(z.string()), menu: z.boolean() }),
});

export const removeCommand = defineCommand({
  name: "project.remove",
  group: "project",
  method: "POST",
  path: "/api/remove",
  summary: "Delete a page (its route), a prototype (its name) or a component (`file#Name`) nothing uses. `name` is what History calls it.",
  request: z
    .object({ page: Id.optional(), prototype: Id.optional(), component: Id.optional(), name: Id.optional() })
    .refine((r) => [r.page, r.prototype, r.component].filter((x) => x !== undefined).length === 1, "Name one thing"),
  response: z.object({ ok: z.literal(true), message: z.string(), files: z.array(z.string()), step: z.number().int().optional() }),
});

export const removeCommands = [removePagePlanCommand, removeCommand] as const;
