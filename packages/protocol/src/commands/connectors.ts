/**
 * Commands: connectors found in the code (FR-12, master doc › E05 Connectors and flows), for the editor's arrows
 * between frames (cli `routes/connectors.ts` over core `connectors.ts`).
 *
 * `project.connectors`: every link (`<Link>`, `href`, `to`, a form `action`, a `{ href, label }` nav item) and
 * redirect (`navigate`, `router.push`, `redirect`, `<Navigate>`) in the app's source, each with its source file and
 * line and the route it lands on. Recomputed on every call: positions and routes are not stored. Connectors of kind
 * `opens` (into a pinned state) and `seen` (observed in Interact mode) are not in this answer.
 *
 * Schemas only: `@inspa/core` exports the same shapes as TypeScript types (`CodeConnector`).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** One connector found in the code. */
export const CodeConnectorSchema = z.object({
  /** `<file>:<kind>:<href>#<n>` (n counts that kind and href in the file): survives edits elsewhere in the file. */
  id: z.string().min(1),
  /** `link`: drawn solid; `redirect`: a navigation in a handler, drawn dashed. */
  kind: z.enum(["link", "redirect"]),
  /** Routes whose screen is declared in the connector's file; empty for a file every screen can render (a nav). */
  from: z.array(z.string()),
  /** The route it lands on: a discovered route's path (`/invoices/:id`) when one matches, else `href`. */
  to: z.string().min(1),
  /** The target as written, query and hash dropped; template holes are `:param`. */
  href: z.string().min(1),
  /** The navigating element's text ("Globex row"), or "after Create" for a redirect in a handler. */
  text: z.string().min(1).optional(),
  /** Root-relative POSIX file and 1-based line, for Go to source. */
  source: z.object({ file: z.string().min(1), line: z.number().int().positive() }),
  found: z.literal("code"),
});

export const projectConnectorsCommand = defineCommand({
  name: "project.connectors",
  group: "project",
  method: "GET",
  path: "/api/connectors",
  summary:
    "Links and redirects found in the app's code (FR-12), each with its source file and line and the route it lands on. Empty with no project root or for an HTML/CSS project.",
  request: NoRequestSchema,
  response: z.object({ connectors: z.array(CodeConnectorSchema) }),
});

export const connectorsCommands = [projectConnectorsCommand] as const;
