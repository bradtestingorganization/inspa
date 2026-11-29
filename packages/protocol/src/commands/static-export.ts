/**
 * Commands: Export for an HTML/CSS project (#381), cli `routes/static-export.ts` over core's `html-export/`.
 *
 * - `GET /api/static/export`: whether this project is HTML/CSS, and the export targets the daemon serves (core's
 *   `EXPORT_TARGETS`; empty when it isn't HTML/CSS), so the Export menu lists only what works.
 * - `POST /api/static/export`: the download. The 200 body is the zip itself (`application/zip`, an attachment named
 *   after the folder), not JSON; warnings ride in `X-Inspa-Export-Warnings`, a URI-encoded JSON array of strings.
 *   Refusals are {@link ErrorReplySchema}: 400 an unknown target or a body that is not JSON, 409 not an HTML/CSS
 *   project, 500 a folder that can't be read.
 *
 * Schemas only, no exported types.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** The zip's bytes, not JSON. */
const ZipBytes = z.instanceof(Uint8Array);

export const staticExportTargetsCommand = defineCommand({
  name: "share.staticExportTargets",
  group: "share",
  method: "GET",
  path: "/api/static/export",
  summary: "Whether this is an HTML/CSS project, and the export targets served for it (none when it isn't).",
  request: NoRequestSchema,
  response: z.object({
    static: z.boolean(),
    /** Core's `EXPORT_TARGETS` (`zip`, `web-components`, ...); empty when `static` is false. */
    targets: z.array(z.string().min(1)),
  }),
});

export const staticExportCommand = defineCommand({
  name: "share.staticExport",
  group: "share",
  method: "POST",
  path: "/api/static/export",
  summary: "Export the HTML/CSS project as a zip download (`target` defaults to `zip`; one of the GET's targets).",
  request: z.object({
    target: z.string().min(1).optional(),
  }),
  response: ZipBytes,
});

export const staticExportCommands = [staticExportTargetsCommand, staticExportCommand] as const;
