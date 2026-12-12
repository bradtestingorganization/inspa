/**
 * Commands: the design-system site (#1509, DS-1; master doc › PF-Features › Tokens, Components), built from the repo's
 * tokens, components and house rules (cli `routes/design-system.ts` over core `design-system-site.ts`).
 *
 * `project.designSystem`: whether the site is built locally, and its files.
 * `project.buildDesignSystem`: (re)build it into `.inspa/design-system/`.
 * `project.publishDesignSystem`: "Publish design system": rebuild it and publish it as a snapshot link.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

export const projectDesignSystemCommand = defineCommand({
  name: "project.designSystem",
  group: "project",
  method: "GET",
  path: "/api/design-system",
  summary: "Whether the design-system site is built locally (.inspa/design-system/), and its site-relative files.",
  request: NoRequestSchema,
  response: z.object({ built: z.boolean(), dir: z.string(), files: z.array(z.string()) }),
});

export const projectBuildDesignSystemCommand = defineCommand({
  name: "project.buildDesignSystem",
  group: "project",
  method: "POST",
  path: "/api/design-system",
  summary: "Build the design-system site from the repo's tokens, components and house rules into .inspa/design-system/, replacing it.",
  request: z.looseObject({}),
  response: z.object({ ok: z.literal(true), dir: z.string(), files: z.array(z.string()) }),
});

export const projectPublishDesignSystemCommand = defineCommand({
  name: "project.publishDesignSystem",
  group: "project",
  method: "POST",
  path: "/api/design-system/publish",
  summary:
    "Rebuild the design-system site and publish it as a snapshot link on the Share snapshot path (public notice, Pages lookup, credential scan, inspa-pages); the link stays the same across republishes.",
  request: z.object({ publicAcknowledged: z.boolean().optional() }),
  response: z.looseObject({ ok: z.boolean() }),
});

export const designSystemCommands = [projectDesignSystemCommand, projectBuildDesignSystemCommand, projectPublishDesignSystemCommand] as const;
